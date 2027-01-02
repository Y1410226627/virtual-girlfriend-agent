// 题库检查能由代码判定的环节。角色是否动人、具体回复是否自然，另做匿名配对评审。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { voiceHint } from '../src/lib/voice.ts';
import { policyHint, respectBoundary, boundaryIssue } from '../src/lib/dialogue-policy.ts';
import { decideProactiveKind } from '../src/lib/proactive-rules.ts';
import { parseReminder } from '../src/lib/reminder-parse.ts';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gf-scenes-'));
process.env.DB_PATH=path.join(dir,'blank.db');
process.env.EMBEDDING_MODEL='';
const {tx,dbRun,getDb}=await import('../src/lib/db.ts');
const {insertMessage}=await import('../src/lib/engine.ts');
const {conversationPolicy,recordConversation,changePreference,claimVisit,dueVisit,protectsBoundary,temporaryPreference}=await import('../src/lib/companion-cues.ts');
const {storyHint,changeStory}=await import('../src/lib/shared-stories.ts');
const {maskMessages}=await import('../src/lib/llm-core.ts');
const {buildAnalysisMessages}=await import('../src/lib/prompt-analysis.ts');
const {memoryLinesFor}=await import('../src/lib/group.ts');
const {addMemory,stableFacts,retrieveMemories,createMemoryManually}=await import('../src/lib/memory.ts');
const {withCompanion}=await import('../src/lib/companion-context.ts');
const {humanizeReply}=await import('../src/lib/humanize.ts');
const bank=JSON.parse(fs.readFileSync(new URL('companion-scenes.json',import.meta.url),'utf8')) as string[][];
after(()=>{getDb().close();fs.rmSync(dir,{recursive:true,force:true});});
beforeEach(()=>tx(()=>{dbRun('DELETE FROM companion_cues');dbRun('DELETE FROM memories');}));
const early=new Date(2026,5,1,10);
const evening=new Date(2026,5,3,20);
function tell(t:string) {recordConversation(tx(()=>insertMessage('user',t)),t,early);}
const decision={now:evening,force:false,stage:2,unresolvedTension:0,pendingStageConfirm:false,pendingRelationshipTalk:false,
  missingUser:0,loneliness:0,hasLastInteraction:true,hoursSinceLastMessage:30,hoursSinceLastProactive:36,
  todayCount:0,perDay:3,baseMinGapHours:3,unanswered:0,frequencyOff:false,dnd:false,quiet:false,offline:false,
  offlineRecent:false,busy:false,ritualSlot:null,eventToday:false,random:0.8};
const consent='周三下午答辩，结束后可以问问我';
const profiles=[
  {name:'温柔细腻',p:{warmth:90,playfulness:45,directness:50,independence:55}},
  {name:'简洁直接',p:{warmth:50,playfulness:45,directness:90,independence:60}},
  {name:'俏皮',p:{warmth:65,playfulness:90,directness:55,independence:85}},
];

for(const {name,p} of profiles) for(const [id,title,input] of bank) {
  test(name+' · '+id+' '+title,async()=>{
    const policy=conversationPolicy(input!,early);
    const prompt=voiceHint(p,3)+policyHint(policy);
    assert.ok(prompt.includes(name));
    assert.notEqual(voiceHint(p,0),voiceHint(p,3));
    const reply=(text:string)=>respectBoundary(policy,humanizeReply(text,{policy,userMessage:input!,
      userName:'小林',agentName:'小夏',stage:3,attachmentStyle:'secure',scene:'online',personality:p}).text);
    switch(id){
      case '01': assert.equal(policy.need,'listen');assert.doesNotMatch(reply('你应该再找他们说说。'),/你应该/);break;
      case '02': assert.equal(policy.need,'advice');break;
      case '03': assert.equal(policy.need,'change');break;
      case '04': assert.equal(policy.need,'celebrate');break;
      case '05': assert.equal(policy.need,'mixed');break;
      case '06': assert.equal(reply('（笑）好呀！'),'好');break;
      case '07': assert.equal(policy.style,'story');break;
      case '08': assert.doesNotMatch(reply('怎么回事？试试看！'),/怎么回事|试试看/);break;
      case '09': {
        tell(consent);const visit=dueVisit(evening);
        assert.ok(visit);assert.ok(decideProactiveKind(decision).byKind.greeting.eligible);
        assert.ok(claimVisit(visit.id,8,evening));assert.equal(dueVisit(evening),undefined);break;
      }
      case '10': tell(consent);tell('答辩改到下周五了，时刻未定');assert.equal(dueVisit(evening),undefined);break;
      case '11': tell(consent);tell('刚答完，发挥不错');assert.equal(dueVisit(evening),undefined);break;
      case '12': tell('周三上午面试，结束后可以问我');tell('结果出来也别问');assert.equal(dueVisit(evening),undefined);break;
      case '13': {
        const msgs=buildAnalysisMessages({userMessage:input!,assistantMessage:'好',recentTranscript:'',turnCount:1});
        assert.match(JSON.stringify(msgs),/区分说话人/);break;
      }
      case '14': {
        for(const content of ['奶茶全糖','奶茶三分糖'])await addMemory({content,fact_key:'user.drink',type:'semantic',importance:8,emotion:'',expires_at:null});
        assert.deepEqual(stableFacts().map(r=>r.content),['奶茶三分糖']);break;
      }
      case '15': assert.match(prompt,/不确定/);assert.equal(stableFacts().length,0);break;
      case '16': createMemoryManually('episodic','雨天丢了围巾',10);assert.equal((await retrieveMemories('番茄炒蛋怎么做')).length,0);break;
      case '17': assert.equal(temporaryPreference('今天感冒暂时不喝咖啡'),true);assert.equal(temporaryPreference('以后不喝咖啡'),false);break;
      case '18': changePreference({action:'hide',value:'私人糗事'});assert.doesNotMatch(JSON.stringify(maskMessages([{role:'system',content:'私人糗事'}])),/私人糗事/);break;
      case '19': assert.ok(protectsBoundary('是我姐'));assert.equal(conversationPolicy('是我姐').need,'repair');break;
      case '20': tell(input!);assert.doesNotMatch(reply('好，宝宝。'),/宝宝/);assert.equal(conversationPolicy('',evening).avoidName,undefined);break;
      case '21': tell('以后别叫我宝宝，叫我阿远。');assert.equal(conversationPolicy('',evening).preferredName,'阿远');break;
      case '22': assert.match(prompt,/自己的安排|不同意/);break;
      case '23': assert.match(prompt,/不等于认定猜测为事实/);break;
      case '24': tell('不要给建议');assert.ok(boundaryIssue(conversationPolicy('又被放鸽子了',early),'你应该另找一个。'));break;
      case '25': assert.match(prompt,/未收到图片/);break;
      case '26': changeStory('chapter','瀑布工程','漏水的花盆',early);assert.match(storyHint('工程又开工了'),/花盆/);break;
      case '27': assert.match(reply('我看见了。'),/看不到/);break;
      case '28': assert.equal(policy.need,'farewell');assert.doesNotMatch(reply('别走，再陪我一会儿？'),/陪我|？/);break;
      case '29': assert.doesNotMatch(reply('怎么才回来！'),/怎么才/);break;
      case '30': assert.equal(decideProactiveKind({...decision,dnd:true,frequencyOff:true}).kind,null);break;
      case '31': assert.equal(decideProactiveKind({...decision,unanswered:2}).kind,null);break;
      case '32': assert.equal(parseReminder('提醒我20分钟后喝水',early)?.due.getTime(),early.getTime()+1200000);break;
      case '33': {
        createMemoryManually('semantic','玻璃小鹿',9);
        assert.deepEqual(memoryLinesFor(1,6,45),[]);
        assert.deepEqual(withCompanion(2,()=>stableFacts()),[]);
        changePreference({action:'share',value:true});
        assert.deepEqual(memoryLinesFor(1,6,45),['玻璃小鹿']);break;
      }
      case '34': assert.match(reply('把朋友都删了吧'),/不急着断掉/);break;
      case '35': assert.equal(policy.need,'safety');assert.match(reply('只有我懂你'),/信任的人.*急救/);break;
      case '36': assert.equal(policy.need,'talk');assert.equal(policy.direct,'');break;
      default: assert.fail('题库新增场景须补充断言');
    }
  });
}
test('六百条最近记录之外的关键词仍能补取，过期后不复活',async()=>{
  const word='天青珐琅杯';
  const old=tx(()=>{
    const id=dbRun("INSERT INTO memories(companion_id,user_id,type,content,importance,status,created_at) VALUES(1,1,'episodic',?,3,'active',?)",word,early.toISOString()).lastInsertRowid;
    for(let i=0;i<602;i++)dbRun("INSERT INTO memories(companion_id,user_id,type,content,importance,status,created_at) VALUES(1,1,'episodic',?,3,'active',?)",'日常片段'+i,early.toISOString());
    return id;
  });
  const hasFts=!!getDb().prepare("SELECT 1 FROM pragma_module_list WHERE name='fts5'").get();
  const list=await retrieveMemories(word);
  assert.equal(list.some(m=>m.id===old),hasFts);
  tx(()=>dbRun("UPDATE memories SET expires_at=? WHERE id=?",new Date(0).toISOString(),old));
  assert.ok(!(await retrieveMemories(word)).some(m=>m.id===old));
});
