import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {describeProgress} from '../src/components/chat/analysis-progress.ts';

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'gf-progress-'));
process.env.DB_PATH = path.join(temp,'test.db');
const {getDb,dbGet,dbRun,tx} = await import('../src/lib/db.ts');
const {withCompanion} = await import('../src/lib/companion-context.ts');
const {enqueueAnalysis,analysisQueueStatus} = await import('../src/lib/analysisQueue.ts');
const {GET,POST} = await import('../src/app/api/analyze/route.ts');

after(()=>{
  getDb().close();
  fs.rmSync(temp,{recursive:true,force:true});
});

const status = (job:number) => GET(new Request('http://localhost/?jobId='+job));
const trigger = (userMessageId:number,assistantMessageId:number) => POST(new Request('http://localhost/',{
  method:'POST', body:JSON.stringify({userMessageId,assistantMessageId})
}));

test('别的角色刚完成任务，不覆盖当前角色上次的进度，也不暴露原始错误',async()=>{
  const first=enqueueAnalysis({assistantMessageId:9001});
  await first.promise;
  const mine=analysisQueueStatus();
  assert.equal(mine.last?.ok,false);
  assert.equal(Object.hasOwn(mine.last!, 'error'),false);
  assert.equal(withCompanion(2,()=>analysisQueueStatus()).last,null);
  const other=withCompanion(2,()=>enqueueAnalysis({assistantMessageId:9002}));
  await other.promise;
  assert.deepEqual(analysisQueueStatus(),mine);
  const invisible=await (await status(other.jobId)).json();
  assert.equal(invisible.jobStatus,'missing');
  assert.equal(invisible.last,null);
  assert.equal(invisible.updated,undefined);
  assert.equal((await (await status(first.jobId)).json()).jobStatus,'cancelled');
  assert.equal((await status(-2)).status,400);
});

test('仅查一个任务时不受其他待重试任务阻塞，重启后仍可查询持久状态',async()=>{
  const add=(state:string)=>tx(()=>dbRun(
    'INSERT INTO analysis_jobs(user_id,status,created_at,next_retry_at) VALUES (1,?,?,?)',
    state,new Date().toISOString(),state==='pending'?Date.now()+60000:null
  ).lastInsertRowid);
  const done=add('done');
  const pending=add('pending');
  assert.equal(analysisQueueStatus().busy,true);
  const finished=await (await status(done)).json();
  assert.equal(finished.jobStatus,'done');
  assert.equal(finished.busy,false);
  assert.equal(finished.last,null);
  assert.equal(describeProgress(finished),'');
  const delayed=await (await status(pending)).json();
  assert.match(describeProgress(delayed),/后台重试/);
  assert.equal(delayed.updated,undefined);
});

test('重复触发分析返回已有任务，不消耗第二次模型调用',async()=>{
  const job=tx(()=>dbRun(
    "INSERT INTO analysis_jobs(user_id,user_message_id,assistant_message_id,status,created_at) VALUES (1,21,22,'done',?)",
    new Date().toISOString()
  ).lastInsertRowid);
  const count=()=>dbGet<{n:number}>('SELECT count(*) n FROM analysis_jobs')!.n;
  const n=count();
  for(let i=0;i<2;i++) assert.equal((await (await trigger(21,22)).json()).jobId,job);
  assert.equal((await trigger(23,22)).status,400);
  assert.equal(count(),n);
});

test('记住几条的提示只来自成功的对应任务',()=>{
  const last={ok:true,applied:{memories:2}};
  assert.match(describeProgress({jobStatus:'done',last}),/记住 2 条/);
  for (const jobStatus of ['missing','running','cancelled'] as const)
    assert.equal(describeProgress({jobStatus,last}),'');
});
