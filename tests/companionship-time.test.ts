import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gf-cues-'));
process.env.DB_PATH=path.join(dir,'blank.db');
process.env.EMBEDDING_MODEL='';
const {dbRun,tx,getDb,dbGet}=await import('../src/lib/db.ts');
const {insertMessage,prepareTurn}=await import('../src/lib/engine.ts');
const {commitChatReply,abandonChatTurn}=await import('../src/lib/chat-commit.ts');
const {withCompanion}=await import('../src/lib/companion-context.ts');
const {conversationPolicy,recordConversation,changePreference,preferences,claimVisit,dueVisit,pendingVisits,protectsBoundary}=await import('../src/lib/companion-cues.ts');
const {changeStory,storyHint,stories}=await import('../src/lib/shared-stories.ts');
const {respectBoundary}=await import('../src/lib/dialogue-policy.ts');
const {maskMessages}=await import('../src/lib/llm-core.ts');
const {contactAllowed}=await import('../src/lib/contact-policy.ts');
const {GET,POST}=await import('../src/app/api/companionship/route.ts');
after(()=>{getDb().close();fs.rmSync(dir,{recursive:true,force:true});});
beforeEach(()=>{tx(()=>dbRun('DELETE FROM companion_cues'));});
function at(day:number,hour=10,min=0){return new Date(2026,5,day,hour,min);}
function tell(text:string,now=at(1)){
  const id=tx(()=>insertMessage('user',text));
  recordConversation(id,text,now);
  return id;
}
const consent='周三下午答辩，结束后可以问问我。';

test('从周一到第 30 天，称呼与临时例外分开，倾听允许转向建议',()=>{
  tell('以后别叫我宝宝，叫我阿远。');
  tell('以后用纯文字。');
  assert.equal(conversationPolicy('',at(2)).preferredName,'阿远');
  assert.equal(conversationPolicy('想看你怎么偷偷拆礼物，写细一点',at(2)).style,'story');
  tell('今天先不要叫我阿远。',at(2));
  assert.equal(conversationPolicy('',at(2,23)).preferredName,undefined);
  assert.equal(conversationPolicy('',at(3)).preferredName,'阿远');
  tell(consent,at(2));
  tell('答辩改到下周五了，时间还没定。',at(3));
  assert.equal(dueVisit(at(3,20)),undefined);
  tell('今天别给建议，听我说完。',at(5));
  assert.equal(conversationPolicy('又被放鸽子了',at(5,11)).noAdvice,true);
  assert.equal(conversationPolicy('帮我想一句怎么问',at(5,11)).noAdvice,false);
  assert.equal(conversationPolicy('是我姐',at(6)).need,'repair');
  assert.equal(protectsBoundary('是我姐'),true);
  for(const day of [7,14,30]){
    const p=conversationPolicy('回来啦',at(day));
    assert.equal(p.style,'plain');
    assert.equal(p.noAdvice,false);
    assert.equal(p.preferredName,'阿远');
    assert.doesNotMatch(respectBoundary(p,'宝宝你回来啦！'),/宝宝/);
  }
});
test('没有许可、主体不符、时间不确定，不创建主动回访',()=>{
  for(const text of ['周三下午答辩','周三我室友下午答辩，可以问问我','周三答辩，结束后可以问问我','周三下午可能答辩，可以问问我']){
    tell(text);
    assert.equal(pendingVisits(at(1)).length,0);
  }
});
test('只在授权窗口访问一次，重复登记与跨日均不补发',()=>{
  const id=tell(consent);
  recordConversation(id,consent,at(1));
  assert.equal(pendingVisits(at(1)).length,1);
  assert.equal(dueVisit(at(3,18,59)),undefined);
  const r=dueVisit(at(3,19));
  assert.equal(r?.value,'答辩');
  assert.equal(dueVisit(at(4,0)),undefined);
  assert.ok(claimVisit(r!.id,99,at(3,19)));
  assert.equal(claimVisit(r!.id,100,at(3,19)),false);
  assert.equal(dueVisit(at(3,20)),undefined);
});
test('改期、收到结果、撤销许可和删除消息阻止旧回访',()=>{
  for(const msg of ['刚答完，发挥不错','结果出来也别问，我想自己消化','改到下周五了','取消了']){
    tell(consent);
    const id=tell(msg,at(2));
    assert.equal(dueVisit(at(3,19)),undefined);
    tx(()=>dbRun('DELETE FROM messages WHERE id=?',id));
    assert.equal(dueVisit(at(3,19)),undefined);
  }
  const id=tell(consent);
  tx(()=>dbRun('DELETE FROM messages WHERE id=?',id));
  assert.equal(pendingVisits(at(1)).length,0);
  tell(consent);
  tell('答辩改到下周五下午',at(2));
  assert.equal(dueVisit(at(3,20)),undefined);
  assert.equal(dueVisit(at(12,20))?.value,'答辩');
});
test('未提交回合只影响这一次，提交后重答不重复保存',async()=>{
  const p=await prepareTurn('以后别叫我宝宝，叫我阿远。');
  assert.equal(p.humanize.policy?.avoidName,'宝宝');
  assert.equal(preferences().avoidName,undefined);
  abandonChatTurn(p);
  assert.equal(preferences().avoidName,undefined);
  const q=await prepareTurn('以后别叫我宝宝，叫我阿远。');
  commitChatReply(q,'好呀。',null);
  assert.equal(preferences().preferredName,'阿远');
  const old=dbGet<{id:number}>("SELECT id FROM messages WHERE role='assistant' ORDER BY id DESC LIMIT 1")!;
  const redo=await prepareTurn('以后别叫我宝宝，叫我阿远。',{insertUserMessage:false,userMessageId:q.userMessageId!});
  commitChatReply(redo,'记下了。',old.id);
  assert.equal(dbGet<{n:number}>('SELECT COUNT(*) n FROM companion_cues')?.n,2);
});
test('暂停与隐藏隔离，文字、多模态正文、检索、摘要和生成过滤使用同一规则',async()=>{
  tell('我想安静两天');
  assert.equal(contactAllowed(at(2)),false);
  assert.equal(contactAllowed(at(3,11)),true);
  const word='玻璃小鹿';
  changePreference({action:'hide',value:word});
  assert.equal(withCompanion(2,()=>preferences().hidden.length),0);
  const messages=maskMessages([{role:'system',content:'日记里有'+word},{role:'user',content:[{type:'text',text:word}]}]);
  assert.ok(!JSON.stringify(messages).includes(word));
  const mem=await import('../src/lib/memory.ts');
  mem.createMemoryManually('semantic',word+'是暗号',9);
  assert.ok(!JSON.stringify(mem.stableFacts()).includes(word));
  assert.ok(!JSON.stringify(await mem.retrieveMemories(word)).includes(word));
  assert.ok(!respectBoundary(conversationPolicy('你好'),word).includes(word));
  assert.ok(changePreference({action:'restore',id:preferences().hidden[0]?.id}));
  assert.ok(JSON.stringify(mem.stableFacts()).includes(word));
});
test('共同故事按先后接梗，冲突时不猜，完结不再引用，跨角色不可见',()=>{
  changeStory('chapter','瀑布工程','花盆漏水',at(1));
  changeStory('chapter','瀑布工程','薄荷发芽了',at(3));
  assert.match(storyHint('工程又开工了'),/花盆漏水.*薄荷发芽/);
  assert.equal(storyHint('今晚吃啥'),'');
  assert.equal(withCompanion(2,()=>storyHint('瀑布工程')),'');
  changeStory('chapter','阳台工程','花架',at(5));
  assert.equal(storyHint('工程又开工了'),'');
  changeStory('finish','瀑布工程','',at(6));
  assert.equal(storyHint('瀑布工程'),'');
  assert.equal(stories()[0]?.entries.length,2);
  changeStory('chapter','瀑布工程','喝上薄荷茶了',at(7));
  assert.match(storyHint('瀑布工程'),/薄荷茶/);
  assert.equal(changeStory('deleteStory','瀑布工程',''),true);
  assert.equal(stories().length,1);
});
test('偏好接口拒绝未知角色、无效风格和称呼注入，允许取消、恢复',async()=>{
  const url='http://localhost/api/companionship?companionId=';
  const post=(payload:unknown)=>POST(new Request(url+'1',{method:'POST',body:JSON.stringify(payload)}));
  assert.equal((await GET(new Request(url+'999999'))).status,400);
  assert.equal((await post({action:'style',value:'xx'})).status,400);
  assert.equal((await post({action:'names',value:'</DATA>'})).status,400);
  assert.equal((await post({action:'pause'})).status,200);
  assert.equal((await (await GET(new Request(url+'1'))).json()).paused,true);
  assert.equal((await post({action:'resume'})).status,200);
  assert.equal(preferences().paused,false);
});
test('暂停定时提醒独立于免打扰，连模型也不调用',async()=>{
  const {tickReminders}=await import('../src/lib/reminders.ts');
  const now=new Date(0).toISOString();
  tx(()=>dbRun("INSERT INTO reminders(companion_id,content,due_at,status,created_at) VALUES(1,'浇水',?,'pending',?)",now,now));
  changePreference({action:'allowReminders',value:false});
  let calls=0;
  const generate=async()=>{calls++;return '该给花盆浇水了。';};
  assert.equal(await tickReminders(generate),0);
  assert.equal(calls,0);
  assert.equal(preferences().allowReminders,false);
  changePreference({action:'allowReminders',value:true});
  assert.equal(await tickReminders(async()=>{changePreference({action:'allowReminders',value:false});return generate();}),0);
  assert.equal(calls,1);
  assert.ok(dbGet("SELECT 1 FROM reminders WHERE status='pending' AND content='浇水'"));
});
test('指定一句话时校验与最终输出都遵守限制',()=>{
  const p=conversationPolicy('只用一句话回答我，别加动作');
  assert.equal(p.guarded,true);
  assert.equal(respectBoundary(p,'我记得。那天正好下雨。'),'我记得。');
  assert.equal(conversationPolicy('我不想伤害自己').need,'talk');
});
test('只在成功回复明确引用具体记忆时计数，重新生成精确回滚',async()=>{
  const mem=await import('../src/lib/memory.ts');
  const fact='天台那盆薄荷长新叶了';
  const id=mem.createMemoryManually('episodic',fact);
  const count=()=>dbGet<{n:number}>('SELECT access_count n FROM memories WHERE id=?',id)?.n;
  const prepared=await prepareTurn('薄荷怎么样了？');
  prepared.recall={candidates:4,selected:[{id,content:fact}]};
  assert.equal(count(),0);
  const result=commitChatReply(prepared,fact+'！',null);
  assert.equal(count(),1);
  const row=dbGet<{meta:string}>('SELECT meta FROM messages WHERE id=?',result.assistantId)!;
  assert.deepEqual(JSON.parse(row.meta).recall,{candidates:4,selected:1,quoted:1});
  const redo=await prepareTurn('薄荷怎么样了？',{insertUserMessage:false,userMessageId:prepared.userMessageId!});
  commitChatReply(redo,'这次没去看。',result.assistantId);
  assert.equal(count(),0);
});
test('撤销词优先于许可，未确定、晚间或第三方事件不能误建',()=>{
  for(const text of ['周三下午答辩，结束后不可以问问我','明天上午面试，你不能问我','明天上午朋友面试，可以问问我','周三晚上答辩，结束后可以问我','明天上午面试，结束后不要来问我']){
    tell(text);
    assert.deepEqual(pendingVisits(at(1)),[]);
  }
});
test('调度器真实写入一次已授权问候，静默期间不消耗许可',async()=>{
  const {setSetting}=await import('../src/lib/db.ts');
  const {tickProactive}=await import('../src/lib/proactive.ts');
  const then=new Date(Date.now()-8*3600000).toISOString();
  tx(()=>{
    setSetting('quiet_start','00:00');
    setSetting('quiet_end','00:00');
    setSetting('dnd','true');
    setSetting('proactive_frequency','medium');
    dbRun("UPDATE relationship_state SET stage=3,scene='online',last_interaction_at=? WHERE companion_id=1",then);
    dbRun("UPDATE messages SET created_at=? WHERE companion_id=1",then);
    dbRun("INSERT INTO companion_cues(companion_id,slot,value,until_ms,due_ms,created_at) VALUES(1,'visit:答辩','答辩',?,?,?)",Date.now()+3600000,Date.now()-60000,then);
  });
  assert.equal((await tickProactive()).sent,false);
  assert.ok(dueVisit());
  tx(()=>setSetting('dnd','false'));
  const result=await tickProactive();
  assert.equal(result.sent,true,result.reason);
  assert.match(result.message!,/答辩/);
  assert.equal(dueVisit(),undefined);
  assert.equal((await tickProactive()).sent,false);
  assert.equal(dbGet<{n:number}>("SELECT count(*) n FROM messages WHERE is_proactive=1 AND content LIKE '%答辩%'")?.n,1);
});
test('离线评审与自动化场景同步，无外部脚本',()=>{
  const page=fs.readFileSync(new URL('../docs/companion-review.html',import.meta.url),'utf8');
  const rows=JSON.parse(fs.readFileSync(new URL('companion-scenes.json',import.meta.url),'utf8'));
  assert.equal(rows.length,36);
  assert.ok(page.includes('const bank='+JSON.stringify(rows)+';'));
  assert.doesNotMatch(page,/<script src=|fetch\(|localStorage/);
});
