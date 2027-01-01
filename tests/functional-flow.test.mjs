// 真实业务模块 + 进程内模型。只使用空白临时库，不读取个人环境文件。
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

test('连续对话行为回归', async t => {
  const root = process.cwd();
  const originalFetch = globalThis.fetch;
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'gf-review-'));

  process.env.TZ='Asia/Shanghai';
  const model='http://localhost:1/v1';
  Object.assign(process.env,{DB_PATH:path.join(scratch,'0.db'),UPLOADS_DIR:path.join(scratch,'images'),LLM_BASE_URL:model,LLM_MODEL:'offline-fixture',EMBEDDING_MODEL:'',NEXT_TELEMETRY_DISABLED:'1'});
  for(const k of Object.keys(process.env)) if (/^(QQ_|ANALYSIS_|EMBEDDING_|LLM_API_KEY|LLM_ANALYSIS_MODEL)/.test(k)) delete process.env[k];
  let answer=()=>({}),calls=0,unexpected=0;
  globalThis.fetch=async (url,options)=>{
    if(String(url)!==model+'/chat/completions') { unexpected++; throw Error('拒绝非模拟请求'); }
    calls++;
    const body=JSON.parse(options.body);
    if(body.stream){
      const text=['（点点头）好呀，我想先听你说说。','（弯起眼睛）上午的事顺利吗？','（轻轻挥手）慢慢说，我在听。'][calls%3];
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
    }
    const value=body.response_format?await answer(body):'（笑了笑）先说说你今天过得怎么样？';
    return Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
  };
  const lib=n=>import(pathToFileURL(path.join(root,'src','lib',n+'.ts')).href);
  const results=[];
  function check(id,title,want,actual){
    results.push({id,title,want,actual});
  }
  let serial=0;
  function close(){
    if(globalThis.__gfDb){globalThis.__gfDb.close(); globalThis.__gfDb=undefined}
  }
  try {
    const db=await lib('db'), engine=await lib('engine'), chat=await lib('chat-commit'), mem=await lib('memory');
    const {withCompanion}=await lib('companion-context'), {createCompanion}=await lib('companion');
    const {getRelationshipState:rel}=await lib('relationship'), {enqueueAnalysis}=await lib('analysisQueue');
    const {deleteMessageById}=await lib('messageActions'), life=await lib('life'), turn=await lib('turn');
    const {parseReminder}=await lib('reminder-parse'), rem=await lib('reminders'), pro=await lib('proactive');
    const knowledge=await lib('knowledge'), embeddings=await lib('memory-embedding');
    const fresh=()=>{
      close();
      process.env.DB_PATH=path.join(scratch,++serial+'.db');
      embeddings.clearMemoryVectorCache();
      db.getDb();
      assert.equal(db.dbGet('SELECT count(*) AS n FROM messages').n,0);
      answer=()=>({});
    };
    const wait=async p=>{
      let timer;
      try{return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('步骤超时，请检查分析任务')),5000)})]);}
      finally{clearTimeout(timer)}
    };
    const make=async(user='我们一起去看花展吧',reply='好呀，周末一起去吧。')=>{
      const prep=await engine.prepareTurn(user);
      const saved=chat.commitChatReply(prep,reply,null);
      const job={turnId:saved.turnId,generationId:saved.generationId,userMessageId:prep.userMessageId,assistantMessageId:saved.assistantId};
      return {prep,saved,job};
    };
    const analyze=async (t,fixture)=>{
      answer=()=>fixture;
      const out=await wait(enqueueAnalysis(t.job).promise);
      assert.ok(out.ok,out.error);
    };
    const active=()=>mem.listMemories().map(m=>m.content);
    const fact=(content,key='user.drink')=>({type:'semantic',content,importance:8,fact_key:key});
    const plans=()=>life.getSharedWorld().plans.map(p=>p.content);
    const replace=t=>chat.commitChatReply(t.prep,'我想换一天再决定。',t.saved.assistantId);
    const old='他喜欢喝茉莉花茶',updated='他现在只喝热可可';
    const payload={memory_updates:[fact(old)],relationship_delta:{trust:2},shared_world_update:{new_plan:'周末看花展'}};
    fresh();
    const initial=rel().trust;
    const first=await make();
    await analyze(first,payload);
    check('A01','正常后台任务写入事实、关系与共同计划',[true,true,true],[active().includes(old),rel().trust>initial,plans().includes('周末看花展')]);
    replace(first);
    check('A02','分析完成后再重答能撤销原影响',[false,initial,[]],[active().includes(old),rel().trust,plans()]);
    check('A03','重答不重复计算轮数',1,db.getCounter('turn_count'));
    fresh();
    const before=rel().trust, racing=await make();
    let resolveStarted, release;
    const started=new Promise(r=>resolveStarted=r), gate=new Promise(r=>release=r);
    answer=async()=>{resolveStarted(); await gate;return payload;};
    const job=enqueueAnalysis(racing.job);
    await wait(started);
    const newer=replace(racing);
    assert.ok(turn.isGenerationCurrent(newer.generationId)&&!turn.isGenerationCurrent(racing.saved.generationId));
    release();
    await wait(job.promise);
    check('A04','重答后旧分析迟到，不应写入旧事实',[],active());
    check('A05','重答后旧分析迟到，不应改变信任值',before,rel().trust);
    check('A06','重答后旧分析迟到，不应写入旧计划',[],plans());
    check('A07','失效分析任务按取消结束','cancelled',db.dbGet('SELECT status FROM analysis_jobs WHERE id=?',job.jobId).status);
    fresh();
    const skipped=await make();
    const queued=enqueueAnalysis(skipped.job);
    replace(skipped);
    await wait(queued.promise);
    check('A08','尚未开始的旧分析会被取消','cancelled',db.dbGet('SELECT status FROM analysis_jobs WHERE id=?',queued.jobId).status);
    fresh();
    db.tx(()=>db.setSetting('custom_mode','true'));
    const fixed=rel().trust, custom=await make();
    await analyze(custom,payload);
    check('A09','数值直控保留记忆并冻结信任',[true,fixed],[active().includes(old),rel().trust]);
    fresh();
    await mem.addMemory(fact(old));
    const revised=await make('我已经改喝热可可了');
    await analyze(revised,{memory_updates:[fact(updated)]});
    check('M01','同一事实更新后仅新记录有效',[updated],active());
    replace(revised);
    check('M02','撤销替换事实的分析后恢复前一有效值',[old],active());
    fresh();
    const created=await make();
    await analyze(created,{memory_updates:[fact(old)]});
    const m=mem.listMemories()[0];
    assert.ok(m);
    db.tx(()=>mem.updateMemory(m.id,{content:updated}));
    await embeddings.refreshMemoryEmbedding(m.id);
    check('M03','用户编辑后记录生效',[updated],active());
    replace(created);
    check('M04','重答时保留用户亲手改过的记忆',[updated],active());
    fresh();
    const plan1=await make('这周去看花展');
    await analyze(plan1,{shared_world_update:{new_plan:'周末看花展'}});
    const plan2=await make('下月要去爬山','好呀！');
    await analyze(plan2,{shared_world_update:{new_plan:'下月登山'}});
    check('W01','两轮计划可以共存',['周末看花展','下月登山'],plans());
    deleteMessageById(plan1.saved.assistantId,true);
    check('W02','仅撤销第一轮时应保留第二轮计划',['下月登山'],plans());
    fresh();
    const second=createCompanion({name:'测试乙',age:24}).companion;
    assert.ok(second);
    const marker='小满是阳台的薄荷',key='TEST730';
    const mid=await mem.addMemory(fact(old));
    await knowledge.addKbDoc('植物笔记','manual',marker+'，识别代号 '+key);
    life.ensureLife();life.addSharedPlan('明天去植物园');life.addSharedPlan(' 明天去植物园 ');
    check('W03','相同计划去重',['明天去植物园'],plans());
    const prompt=await engine.prepareTurn('TEST730 是什么');
    check('K01','知识库命中进入实际模型上下文',true,JSON.stringify(prompt.messages).includes(marker));
    check('K02','角色甲的事实进入回复上下文',true,JSON.stringify(prompt.messages).includes(old));
    chat.abandonChatTurn(prompt);
    const vector=()=>!!db.dbGet('SELECT 1 FROM memory_embeddings WHERE memory_id=?',mid);
    assert.ok(vector());
    await withCompanion(second.id,async()=>{
      const other=await engine.prepareTurn('TEST730 是什么');
      const content=JSON.stringify(other.messages);
      check('K03','角色乙上下文不混入甲的资料、事实和计划',[],[marker,old,'明天去植物园'].filter(x=>content.includes(x)));
      chat.abandonChatTurn(other);
      check('K04','角色不匹配的记忆删除被拒绝',false,mem.deleteMemory(mid));
    });
    check('K05','未命中的删除不改变甲的正文和索引',[true,true],[active().includes(old),vector()]);
    fresh();
    const at=new Date(2026,4,4,10,0,0,0);
    const minutes=s=>{const r=parseReminder(s,at);return r?(r.due-at)/60000:null;};
    const cases=[
      ['提醒我20分钟后喝水',20],['明天早上8点提醒我交报告',1320],['今晚9点半提醒我关灯',690],
      ['今天早上8点提醒我早读',null],['别提醒我20分钟后喝水了',null],['不用提醒我明天早上8点交报告',null],
      ['提醒我1小时30分钟后关烤箱',90],['提醒我1000分钟后再看',1000],['明晚12点提醒我关灯',2280],
      ['明天中午1点提醒我去取件',1620],['明天晚上提醒我散步','evening'],['下周一早上8点提醒我买花',9960],
      ['提醒我下午3点半寄快递',330],['提醒我25:70写报告',null],['不需要提醒我明晚9点了',null],
      ['明天下午三点提醒我带书',1740],['提醒我半小时后休息',30],['提醒我2小时后喝水',120],
    ];
    for(const [i,[s,w]] of cases.entries()){
      const n=minutes(s);
      check('R'+String(i+1).padStart(2,'0'),s,w,w==='evening'&&n>=1920&&n<2280?'evening':n);
    }
    const uid=db.tx(()=>engine.insertMessage('user','提醒我20分钟后喝水'));
    const rid=db.tx(()=>rem.createReminderFromMessage(uid,'提醒我20分钟后喝水',at));
    assert.ok(rid);
    db.tx(()=>rem.createReminderFromMessage(uid,'提醒我20分钟后喝水',at));
    check('R19','同一消息重复登记只有一条',1,rem.listReminders().length);
    db.tx(()=>rem.cancelReminder(rid));
    check('R20','取消后不再到期',0,rem.listDueReminders(new Date(2026,4,5).toISOString()).length);
    const state={stage:2,hasLastInteraction:true,random:0.8,unanswered:0,ritualSlot:null,unresolvedTension:0,
      hoursSinceLastProactive:30,hoursSinceLastMessage:10,perDay:2,todayCount:0,baseMinGapHours:6,missingUser:0,loneliness:0};
    const picks=[[{},'greeting'],[{dnd:true},null],[{quiet:true},null],[{frequencyOff:true},null],[{unanswered:2},null],[{stage:0},null],
      [{pendingStageConfirm:true},'stage_confirm'],[{eventToday:true},'event'],[{todayCount:2},null],[{busy:true},null],
      [{offline:true,offlineRecent:true},null],[{random:0.1},'memory'],[{unresolvedTension:60},'relationship_talk'],[{missingUser:88},'miss']];
    for(const [i,[patch,w]] of picks.entries())check('P'+String(i+1).padStart(2,'0'),'主动消息 '+JSON.stringify(patch),w,pro.decideProactiveKind({...state,...patch}).kind);
    // 长期信号。给相同方向的信号、固定强度、三种情境，隔离模型随机性。
    const person=await lib('personality'),att=await lib('attachment');
    const signal=i=>({personality_signals:[{dimension:'warmth',direction:'+',strength:0.8,context:['学习','生活','出行'][i%3]}],
      attachment_signals:{anxiety_delta:1,avoidance_delta:0}});
    const warmth=()=>person.personalityMap().warmth,anxiety=()=>att.getAttachmentState().anxiety;
    fresh();
    const w0=warmth(),a0=anxiety();
    for(let i=1;i<=20;i++){
      const t=await make('第'+i+'次讨论安排','我们明天再聊吧。');
      await analyze(t,signal(i));
      if(i===2)check('L01','两次同向依恋信号维持原值',a0,anxiety());
      if(i===3)check('L02','第三次同向依恋信号微调',a0+1,anxiety());
      if(i===19)check('L03','初识第十九轮仍在性格冷却期',w0,warmth());
    }
    check('L04','二十轮同向反馈且跨三种情境后温柔维度微调',w0+1,warmth());
    fresh();
    const chatApi=await import(pathToFileURL(path.join(root,'src/app/api/chat/route.ts')).href);
    const post=async (body,waitForJob=true)=>{
      const r=await chatApi.POST(new Request('http://localhost/api/chat',{method:'POST',body:JSON.stringify(body)}));
      assert.equal(r.status,200);
      const frames=(await r.text()).split('\n').filter(x=>x.startsWith('data:')).map(x=>JSON.parse(x.slice(5)));
      assert.ok(!frames.some(x=>x.type==='error'),JSON.stringify(frames));
      const done=frames.find(x=>x.type==='done');
      assert.ok(done?.analysisJobId);
      if(!waitForJob)return done;
      for(let i=0;i<250;i++){
        const row=db.dbGet('SELECT status FROM analysis_jobs WHERE id=?',done.analysisJobId);
        if(row?.status==='done')return done;
        await new Promise(resolve=>setTimeout(resolve,8));
      }
      throw Error('聊天路由分析超时');
    };
    const settingsApi=await import(pathToFileURL(path.join(root,'src/app/api/settings/route.ts')).href);
    const memoriesApi=await import(pathToFileURL(path.join(root,'src/app/api/memories/route.ts')).href);
    answer=()=>({relationship_delta:{trust:1},memory_updates:[fact(old)]});
    await post({content:'我喜欢茉莉花茶'});
    const item=mem.listMemories()[0];
    assert.ok(item);
    const patch=await memoriesApi.PATCH(new Request('http://localhost/api/memories',{method:'PATCH',body:JSON.stringify({id:item.id,content:updated})}));
    assert.equal((await patch.json()).ok,true);
    assert.deepEqual(active(),[updated]);
    db.tx(()=>db.setSetting('custom_mode','true'));
    const response=await settingsApi.POST(new Request('http://localhost/api/settings',{method:'POST',body:JSON.stringify({action:'custom_values',values:{trust:63}})}));
    assert.equal(response.status,200);
    assert.equal(rel().trust,63);
    answer=()=>({});
    await post({regenerate:true});
    check('L05','设置页开启直控并保存信任值后重答保留手设值',63,rel().trust);
    check('M05','实际记忆编辑和聊天路由重答后保留手改内容',[updated],active());
    fresh();
    let unblock, announced;
    const holding=new Promise(r=>unblock=r), pending=new Promise(r=>announced=r);
    const baseTrust=rel().trust;
    let requestCount=0;
    answer=async()=>{
      if(++requestCount>1)return {};
      announced();await holding;return payload;
    };
    const stale=await post({content:'明天去哪儿呢？'},false);
    await wait(pending);
    const current=await post({regenerate:true},false);
    assert.notEqual(stale.generationId,current.generationId);
    unblock();
    const status=id=>db.dbGet('SELECT status FROM analysis_jobs WHERE id=?',id).status;
    for(let i=0;i<250&&status(current.analysisJobId)!=='done';i++)await new Promise(r=>setTimeout(r,8));
    assert.equal(status(current.analysisJobId),'done');
    check('A10','实际聊天路由重答后等两次分析收尾，旧影响应为空',[baseTrust,[],[]],[rel().trust,active(),plans()]);
    fresh();
    const signals=()=>['personality','attachment'].map(kind=>db.dbGet('SELECT count(*) n FROM '+kind+'_signals').n);
    answer=()=>signal(1);
    const startAxis=anxiety();
    const firstPost=await post({content:'想和你聊聊今天的安排'});
    check('L06','通过聊天路由记录两类信号',[1,1],signals());
    const nextPost=await post({regenerate:true});
    check('L07','真实路由重答只切换版本',[true,true,1],[firstPost.turnId===nextPost.turnId,firstPost.generationId!==nextPost.generationId,db.getCounter('turn_count')]);
    check('L08','重答后仅当前版本的两类信号有效',[1,1],signals());
    await post({regenerate:true});
    check('L09','同一轮重答两次不能当作三轮累计依恋',startAxis,anxiety());
    fresh();
    answer=()=>({});
    await post({content:'不用提醒我明天早上8点交报告'});
    check('R21','否定句经真实聊天流程后无待提醒',0,rem.listReminders().length);
    fresh();
    answer=()=>({});
    await post({content:'提醒我20分钟后喝水'});
    await post({regenerate:true});
    check('R22','通过真实路由重答不重复登记提醒',1,rem.listReminders().length);
    fresh();
    const previous=await make();
    await analyze(previous,{shared_world_update:{new_plan:'周末爬山'}});
    db.tx(()=>life.setCast([{name:'阿枫',role:'同学',note:'爱看书'}]));
    assert.equal(life.getCast()[0]?.name,'阿枫');
    replace(previous);
    check('W04','重答撤销共同计划时保留后来手改的人物',['阿枫'],life.getCast().map(x=>x.name));
    fresh();
    const t1=await make();
    await analyze(t1,{relationship_delta:{emotional_balance_delta:3,trust:2}});
    const t2=await make();
    await analyze(t2,{relationship_delta:{emotional_balance_delta:2,trust:1}});
    const b=rel();
    deleteMessageById(t1.saved.assistantId,true);
    check('L10','撤销早期轮次保留后来增加的信任和余额',[b.trust-2,b.emotional_balance-3],[rel().trust,rel().emotional_balance]);
    const afterFirst = rel().trust;
    deleteMessageById(t1.job.userMessageId,true);
    check('L13','再删同轮另一条消息也不能重复扣减',afterFirst,rel().trust);
    fresh();
    const c=await make();
    await analyze(c,{conflict_detected:true,conflict_type:'minor',relationship_delta:{unresolved_tension_delta:6}});
    const tension=rel().unresolved_tension;
    check('L11','轻微冲突触发单次张力增加',6,tension);
    const repaired=await make('我愿意认真解释清楚','我在听。');
    await analyze(repaired,{repair_attempt:true,repair_quality:'sincere'});
    check('L12','真诚修复令张力降低',true,rel().unresolved_tension<tension);
    assert.equal(unexpected,0);
    for (const {id,title,want,actual} of results) {
      await t.test(id+' '+title,()=>assert.deepEqual(actual,want));
    }
  } finally{
    close();
    globalThis.fetch = originalFetch;
    for(let i=0;i<=serial;i++)for(const ext of ['','.wal','-wal','-shm','-journal']){
      const f=path.join(scratch,i+'.db'+ext);
      if(fs.existsSync(f))fs.unlinkSync(f);
    }
    fs.rmdirSync(scratch);
  }

});
