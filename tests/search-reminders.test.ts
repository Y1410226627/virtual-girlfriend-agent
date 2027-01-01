import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'gf-history-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
const {dbRun, dbGet, getDb, tx} = await import('../src/lib/db.ts');
const {withCompanion} = await import('../src/lib/companion-context.ts');
const {POST:search} = await import('../src/app/api/search/route.ts');
const {GET:messages} = await import('../src/app/api/messages/route.ts');
const {GET:memories} = await import('../src/app/api/memories/route.ts');
const {POST:save, DELETE:cancel} = await import('../src/app/api/reminders/route.ts');
const {searchHistory} = await import('../src/lib/history-search.ts');
const {listReminders, saveReminder, tickReminders} = await import('../src/lib/reminders.ts');

after(() => {
  getDb().close();
  fs.rmSync(tmp,{recursive:true,force:true});
});

const stamp = new Date().toISOString();
const req = (body:unknown) => new Request('http://localhost/', {method:'POST',body:JSON.stringify(body)});
const future = (minutes:number) => new Date(Date.now()+minutes*60000).toISOString();

test('搜索仅在本角色生效，按字面匹配，分页中插入新消息也不重复', async () => {
  tx(()=>{
    for(let i=0;i<23;i++)
      dbRun("INSERT INTO messages(user_id,role,content,created_at) VALUES(1,'assistant',?,?)",'乌龙茶 Tea%_'+i,stamp);
    dbRun("INSERT INTO messages(user_id,companion_id,role,content,created_at) VALUES(1,2,'assistant',?,?)",'乌龙茶 Tea%_其他',stamp);
  });
  const r=await search(req({scope:'messages',query:'tEa%_'}));
  assert.match(r.headers.get('cache-control') || '', /no-store/);
  const {items, next}=await r.json();
  assert.equal(items.length,20);
  assert.equal(items[0].content,'乌龙茶 Tea%_22');
  tx(()=>dbRun("INSERT INTO messages(user_id,role,content,created_at) VALUES(1,'user',?,?)",'乌龙茶',stamp));
  const second=searchHistory('messages','乌龙茶',next);
  assert.equal(second.items.length,3);
  assert.equal(second.next,null);
  assert.equal(withCompanion(2,()=>searchHistory('messages','乌龙茶')).items.length,1);
  assert.equal(searchHistory('messages','%_%').items.length,0);
});

test('非法范围、超长查询和异常游标返回 400',async()=>{
  for(const body of [{scope:'settings',query:'x'},{scope:'messages',query:' '},{scope:'diaries',query:'x'.repeat(81)},
    {scope:'memories',query:'x',before:-1},{scope:'messages',query:'x',before:'1'}])
    assert.equal((await search(req(body))).status,400);
});

test('未读只传数量，超过九条封顶，忽略用户自己的消息',async()=>{
  const count = async (after:number) => (await messages(new Request('http://localhost/?unreadAfter='+after))).json();
  assert.deepEqual(await count(0), {unread:10});
  const cursor=dbGet<{id:number}>("SELECT max(id) id FROM messages WHERE role='assistant' AND companion_id=1")!.id;
  assert.deepEqual(await count(cursor-1),{unread:1});
  assert.deepEqual(await count(cursor),{unread:0});
});

test('记忆搜索略过已纠正的旧事实，保留归档内容，日记按角色隔离',()=>{
  tx(()=>{
    for(const status of ['active','archived','superseded'])
      dbRun("INSERT INTO memories(user_id,type,content,created_at,status) VALUES(1,'semantic',?,?,?)",'咖啡'+status,stamp,status);
    dbRun("INSERT INTO agent_diaries(user_id,date,content,created_at,updated_at) VALUES(1,?,?,?,?)",stamp.slice(0,10),'散步喝咖啡',stamp,stamp);
  });
  assert.deepEqual(searchHistory('memories','咖啡').items.map(x=>x.label),['archived','active']);
  assert.equal(searchHistory('diaries','咖啡').items[0]?.content,'散步喝咖啡');
  assert.equal(withCompanion(2,()=>searchHistory('diaries','咖啡')).items.length,0);
});

test('同一时间写入的旧记忆可稳定翻页，包含第 101 条',async()=>{
  tx(()=>{
    for(let i=0;i<101;i++) dbRun("INSERT INTO memories(user_id,type,content,created_at) VALUES(1,'episodic',?,?)",'经历'+i,stamp);
  });
  const page = async (n:number)=>(await memories(new Request('http://localhost/?type=episodic&offset='+n))).json();
  const a=await page(0), b=await page(100);
  assert.equal(a.memories.length,100);
  assert.equal(a.hasMore,true);
  assert.equal(b.memories.length,1);
  assert.equal(b.memories[0].content,'经历0');
  assert.equal(b.hasMore,false);
});

test('手动提醒可新增、修改和取消，不能跨角色修改，不能恢复已取消项',async()=>{
  const item={content:' 喝水 ',dueAt:future(10)};
  const {id}=await (await save(req(item))).json();
  assert.ok(id);
  assert.equal(listReminders()[0]?.content,'喝水');
  assert.equal(withCompanion(2,()=>saveReminder({...item,id})),null);
  assert.equal((await save(req({...item,id,content:'泡茶'}))).status,200);
  assert.equal(listReminders()[0]?.content,'泡茶');
  assert.equal((await cancel(new Request('http://localhost/?id='+id))).status,200);
  assert.equal((await save(req({...item,id}))).status,409);
  assert.equal(listReminders().length,0);
});

test('无效时间、无效编号、空内容都不能创建提醒',async()=>{
  const item={content:'喝水',dueAt:future(10)};
  for (const body of [null,{...item,id:0},{...item,content:' '},{...item,content:'茶'.repeat(81)},
    {...item,dueAt:'invalid'},{...item,dueAt:future(-1)},{...item,dueAt:future(31*1440)}])
    assert.equal((await save(req(body))).status,400);
  assert.equal(listReminders().length,0);
});

test('模型生成期间修改到期时间，旧消息不能落库或提前触达',async()=>{
  const id=saveReminder({content:'喝水',dueAt:future(-1)},Date.now()-120000);
  const count=()=>dbGet<{n:number}>('SELECT count(*) n FROM messages')!.n;
  const previous=count();
  const dueAt=future(30);
  const sent=await tickReminders(async()=>{
    assert.equal(saveReminder({id,content:'喝水',dueAt}),id);
    return '到点啦，去喝杯水吧。';
  });
  assert.equal(sent,0);
  assert.equal(count(),previous);
  assert.equal(listReminders()[0]?.due_at,dueAt);
});
