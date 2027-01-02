import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {humanizeReply} from '../src/lib/humanize.ts';
import {validateReply, RETRY_SCORE_THRESHOLD} from '../src/lib/reply-validator.ts';

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'gf-company-'));
process.env.DB_PATH=path.join(tmp,'blank.db');
process.env.EMBEDDING_MODEL='';
const db=await import('../src/lib/db.ts');
const engine=await import('../src/lib/engine.ts');
const mem=await import('../src/lib/memory.ts');
const life=await import('../src/lib/life-events.ts');
const pro=await import('../src/lib/proactive.ts');
after(()=>{db.getDb().close();fs.rmSync(tmp,{recursive:true,force:true});});
const ctx={userName:'小林',agentName:'小夏',stage:2,personality:{},attachmentStyle:'secure',scene:'online' as const};
test('自然聊天不强塞动作，明确的字数与动作限制在最终回复生效',()=>{
  for(const [userMessage,reply] of [
 [
  "只回我一个好字，别加动作。",
  "好"
 ],
 [
  "先别说教，陪我待会儿。",
  "我在，慢慢来。"
 ],
 [
  "别再追问了。",
  "那今天就聊到这里。"
 ],
 [
  "晚安，我马上睡。",
  "晚安。"
 ],
 [
  "这次只发纯文字，不要任何括号。",
  "我会记住你的偏好。"
 ],
 [
  "今天就用微信聊天的感觉吧",
  "刚泡了杯茶，烫到舌头了。"
 ],
 [
  "不用安慰，帮我列两个选项",
  "坐地铁，或者打车。"
 ],
 [
  "那就明天见。",
  "明天见。"
 ]
] as const) {
    const result=humanizeReply(reply,{...ctx,userMessage});
    assert.equal(result.addedAction,false);
  }
  assert.equal(humanizeReply('（笑着点头）好呀！',{...ctx,userMessage:'只回我一个好字，别加动作。'}).text,'好');
});
for(const [userMessage,reply,retry] of [
 [
  "我今天真的没力气再解释了，你能先别问为什么吗？",
  "好，我陪你待会儿。",
  false
 ],
 [
  "能先别安慰，直接告诉我该不该拒绝这次加班吗？",
  "拒绝吧。",
  false
 ],
 [
  "你能不能别问了，我只是想安静一会。",
  "好。",
  false
 ],
 [
  "你还记得我那只猫叫什么吗？",
  "当然，今天我吃了碗牛肉面。",
  true
 ],
 [
  "刚被领导当众数落，我现在只想吐槽，千万别给我建议。",
  "嗯，你应该先列清单，再写一份检讨给领导。",
  true
 ],
 [
  "别问我为什么，陪我待一会就好。",
  "嗯，为什么会这样呢？你能说说吗？",
  true
 ],
 [
  "今天终于通过答辩了！",
  "这有什么好高兴的，别得意。",
  true
 ],
 [
  "我想周末去海边散步，帮我想想要带什么？",
  "当然，周末去海边散步，帮我想想要带什么？",
  true
 ],
 [
  "你还记得我第一次去哪里旅行吗？",
  "上次你说的是杭州。",
  false
 ],
 [
  "我家猫咪刚刚走了，别给建议，陪我一会儿好吗？",
  "好，我在。",
  false
 ]
] as const) {
  test('候选判断 · '+userMessage,()=>{
    const r=validateReply({userMessage,reply});
    assert.equal(r.hardFail || r.score<RETRY_SCORE_THRESHOLD,retry);
  });
}

test('无关往事不拼入模型请求，准备回复不能偷偷刷回忆次数',async()=>{
  for(const importance of [4,9]){
    const fact='我上周三在紫藤花园丢了橘色围巾'+importance;
    const id=db.tx(()=>mem.createMemoryManually('episodic',fact,importance));
    const turn=await engine.prepareTurn('番茄炒蛋怎么做？');
    assert.ok(!JSON.stringify(turn.messages).includes(fact));
    assert.equal(db.dbGet<{n:number}>('select access_count n from memories where id=?',id)?.n,0);
  }
});

test('关闭主动或开启免打扰后，事件静默结算且不调用模型',async()=>{
  const original=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error('禁止联网');};
  try {
    db.tx(()=>{
      db.setSetting('dnd','true');
      db.setSetting('proactive_frequency','off');
      db.dbRun("UPDATE messages SET created_at=? WHERE companion_id=1",new Date(Date.now()-7200000).toISOString());
      life.registerOngoingEvent('洗澡');
      db.dbRun('UPDATE ongoing_events SET expected_end_at=? WHERE companion_id=1',new Date(Date.now()-60000).toISOString());
    });
    assert.equal(life.getExpiredEvent()?.event_type,'shower');
    const result=await pro.tickProactive(false);
    assert.equal(result.sent,false);
    assert.ok(!life.getExpiredEvent());
    assert.equal(calls,0);
  } finally {globalThis.fetch=original;}
});
