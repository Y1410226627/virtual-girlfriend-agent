import { cAll, cGet, cRun, dbRun, tx } from './db';
import { cId } from './companion-context';
import { dialoguePolicy, stopAdvice, stopAsking, styleRequest, wantsAdvice, type ChatStyle, type ConversationLimits } from './dialogue-policy';
import { parseReminder } from './reminder-parse';

interface Cue {
  id: number;
  slot: string;
  value: string;
  due_ms: number | null;
  until_ms: number | null;
  sent_id: number | null;
}

export const labelPattern = /^[\p{L}\p{N}·_-]{1,12}$/u;
export const styles = ['natural','plain','story'] as const;
const topics = /答辩|面试|考试|比赛|演讲|汇报|搬家|旅行/;
const cancel = /取消|不去(?:了|啦)|不办了|不考了|不用跟进|不想聊|不想提|别提|别再提|别跟进/;
const finished = /刚答完|考完了|面完了|比完了|结束了|已经结束|发挥不错|出结果了|结果出来了|录用了|通过了|没过|搬完了|回来了/;
const move = /改到|改期|推迟|延期|提前到|改成|改在/;
const permit = /(?:到时|结束后|之后|可以|记得|欢迎|麻烦你|请你).{0,7}(?:问问我|问我|来问|找我聊|关心一下我)/;
const resetAsk = /(?:现在|接下来)?(?:可以|尽管|随便)(?:继续|再)?问/;
const pause = /(?:不要|别|不用|暂停|停止)(?:再|来|主动|主动来|给我|主动给我){0,3}(?:找我|发消息|联系我|主动消息|打扰我)|我想安静(?:一|两|三|[1-7])天/;

function latest(now: Date): Cue[] {
  // 先取每项最后的决定，再看期限。过期不能使旧的许可复活。
  return cAll<Cue>(`SELECT id,slot,value,due_ms,until_ms,sent_id FROM companion_cues
    WHERE id IN (SELECT MAX(id) FROM companion_cues WHERE companion_id=? AND slot NOT LIKE 'story:%' GROUP BY slot)
      AND value<>'' AND (until_ms IS NULL OR until_ms>?) ORDER BY id`, now.getTime());
}

function add(slot:string,value:string,source:number|null,now:Date,until:number|null=null,due:number|null=null) {
  cRun('INSERT INTO companion_cues(companion_id,source_id,slot,value,until_ms,due_ms,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING',
    source,slot,value,until,due,now.toISOString());
}
function endOfDay(now:Date) {
  const d=new Date(now);
  return d.setHours(24,0,0,0);
}

function requests(text:string) {
  const line=text.trim();
  const avoid=line.match(/(?:^|[，。！,\s])(?:请|你|以后|今天|这次|先|暂时|今后|都|就)*(?:不要|别|不许)(?:再)?叫我[「“"]?([\p{L}\p{N}·_-]{1,12}?)[」”"]?(?:了|吧)?(?=$|[，。！,\s])/u)?.[1];
  const name=line.match(/(?:^|[，。！,\s])(?:请|你|以后|今天|这次|先|暂时|今后|都|就|改|可以|还是)*叫我[「“"]?([\p{L}\p{N}·_-]{1,12}?)[」”"]?(?:就好|就行|吧)[。！,\s，]*$/u)?.[1]
    ?? line.match(/(?:^|[，。！,\s])(?:请|你|以后|今天|这次|先|暂时|今后|都|就|改|可以|还是)*叫我[「“"]?([\p{L}\p{N}·_-]{1,12})[」”"]?(?=$|[，。！,\s])/u)?.[1];
  return {avoid,name:name&&!/起床|起来|吃饭|醒来|做什么|干嘛|什么|一声|一下|帮忙|去|别|不要/.test(name)?name:undefined};
}

export function protectsBoundary(text:string) {
  const {avoid,name}=requests(text);
  return !!(avoid||name||pause.test(text)||stopAdvice.test(text)||stopAsking.test(text)||styleRequest(text)||
    /是我姐|是我妹|你记反|记错了|回复出错|系统出错|又断了|别再提|不想聊|这条有误/.test(text)||
    ['repair','farewell','quiet','safety'].includes(dialoguePolicy(text).need));
}

function limits(rows:Cue[],text:string):ConversationLimits {
  const val=(k:string)=>rows.find(r=>r.slot===k)?.value;
  const {avoid,name}=requests(text);
  const avoidName=avoid||val('today-avoid')||val('avoid');
  const chosen=name||val('today-name')||val('name');
  return {
    hidden:rows.filter(r=>r.slot.startsWith('hide:')).map(r=>r.value),
    avoidName:avoidName===name?undefined:avoidName,
    preferredName:chosen===avoidName&&!name?undefined:chosen,
    noAsk:!resetAsk.test(text)&&!!(val('ask')||val('ask-short')),
    noAdvice:!!(val('advice')||val('advice-short')),
    style:(val('today-style')||val('style')||'natural') as ChatStyle,
  };
}
export function conversationPolicy(text='',now=new Date()) {
  return dialoguePolicy(text,limits(latest(now),text));
}

export function remindersAllowed(now=new Date()) {
  return !latest(now).some(r=>r.slot==='hold-reminders');
}
export function paused(now=new Date()) {
  return !!latest(now).find(r=>r.slot==='pause');
}
export function pendingVisits(now=new Date()) {
  return latest(now).filter(r=>r.slot.startsWith('visit:')&&!r.sent_id&&r.due_ms!==null);
}
export function dueVisit(now=new Date()) {
  return pendingVisits(now).find(r=>r.due_ms!<=now.getTime());
}
export function claimVisit(id:number,mid:number,now=new Date()) {
  return tx(()=>dueVisit(now)?.id===id && dbRun('UPDATE companion_cues SET sent_id=? WHERE companion_id=? AND id=? AND sent_id IS NULL',mid,cId(),id).changes===1);
}

function processVisits(text:string,source:number,now:Date) {
  const open=pendingVisits(now);
  const topic=text.match(topics)?.[0];
  const denies=stopAsking.test(text)||cancel.test(text)||/(?:不可以|不能|不必|别|不要|不准|不用|不许).{0,6}(?:来问|问问我|问我|打听)/.test(text);
  const moved=move.test(text);
  const closed=finished.test(text);
  const existing=open.filter(r=>topic?r.value===topic:denies||open.length===1||
    (r.value==='答辩'&&/答完/.test(text))||(r.value==='考试'&&/考完/.test(text)));
  if(denies||closed||moved) {
    for(const r of existing) {
      // 取消也撤销旧许可，删除这条纠正消息后仍不可恢复过时的推送。
      cRun("DELETE FROM companion_cues WHERE companion_id=? AND id=? AND sent_id IS NULL",r.id);
    }
  }
  const target=topic||(moved&&existing.length===1?existing[0]!.value:'');
  if(!target||denies||closed||(!permit.test(text)&&!(moved&&existing.length))||
     /不确定|待定|还没定|可能|或许|还没确认|尚未确认|还不知道|未定|他要|朋友|室友|同事|我姐|我妹|晚上|夜里/.test(text))return;
  const day=text.match(/今天|明天|后天|(?:下|本|这)?(?:周|星期)[一二三四五六日天]/)?.[0];
  if(!day||!/(?:上午|下午|中午|早上|早晨)/.test(text))return;
  const due=parseReminder('提醒我'+day+'19点 问候',now)?.due.getTime();
  if(!due)return;
  if(!moved)cRun("DELETE FROM companion_cues WHERE companion_id=? AND slot=? AND sent_id IS NULL",'visit:'+target);
  add('visit:'+target,target,source,now,due+5*3600000,due);
}

// 只在用户回合已成功时登记，重答复用来源，不延长短期限制。
export function recordConversation(source:number,text:string,now=new Date()) {
  if(!text||dialoguePolicy(text).direct)return;
  tx(()=>{
    if(!cGet('SELECT 1 FROM messages WHERE companion_id=? AND id=? AND role=?',source,'user'))return;
    if(cGet('SELECT 1 FROM companion_cues WHERE companion_id=? AND source_id=?',source))return;
    const once=/这一次|这一句|这次|这回|本轮/.test(text);
    const today=/今天|今晚|暂时/.test(text);
    const lasting=/以后|今后|从今往后|一直|永远/.test(text);
    const until=today?endOfDay(now):null;
    if(!once) {
      const prefix=today?'today-':'';
      const {name,avoid}=requests(text);
      if(name)add(prefix+'name',name,source,now,until);
      if(avoid||(name&&name===limits(latest(now),'').avoidName))add(prefix+'avoid',avoid||'',source,now,until);
      const style=styleRequest(text);
      if(style&&(lasting||today))add(prefix+'style',style,source,now,until);
      for(const [key,stop,resume] of [
        ['ask',stopAsking.test(text),resetAsk.test(text)],
        ['advice',stopAdvice.test(text),/可以(?:给|提)(?:我)?建议/.test(text)]
      ] as const) {
        if(stop)add(key+(lasting?'':'-short'),'1',source,now,lasting?null:until??now.getTime()+15*60000);
        else if(resume||wantsAdvice.test(text)) {
          if(resume)add(key,'',source,now);
          if(resume||latest(now).some(r=>r.slot===key+'-short'))add(key+'-short','',source,now);
        }
      }
    }
    if(pause.test(text)) {
      const span=text.match(/([一两三1-7])天/)?.[1]||'1';
      const days=Number(span)||' 一两三'.indexOf(span);
      add('pause','1',source,now,lasting?null:until??now.getTime()+days*86400000);
    } else if(/恢复主动|可以主动(?:来)?找我/.test(text))add('pause','',source,now);
    processVisits(text,source,now);
  });
}

export function preferences(now=new Date()) {
  const rows=latest(now);
  return {...limits(rows,''),allowReminders:!rows.some(r=>r.slot==='hold-reminders'),shareWithGroups:rows.some(r=>r.slot==='share-groups'),paused:paused(now),pauseEnd:rows.find(r=>r.slot==='pause')?.until_ms,
    visits:pendingVisits(now).map(r=>({id:r.id,topic:r.value,due:r.due_ms})),
    hidden:rows.filter(r=>r.slot.startsWith('hide:')).map(r=>({id:r.id,word:r.value}))};
}
export function changePreference(body:Record<string,unknown>,now=new Date()) {
  return tx(()=>{
    const v=String(body.value??'').trim();
    switch(body.action) {
      case 'style':
        if(!styles.includes(v as ChatStyle))return false;
        add('today-style','',null,now);
        add('style',v,null,now);
        break;
      case 'names': {
        const avoid=String(body.avoid??'').trim();
        if((v&&!labelPattern.test(v))||(avoid&&!labelPattern.test(avoid))||(avoid&&v.includes(avoid)))return false;
        for(const k of ['today-name','today-avoid'])add(k,'',null,now);
        add('name',v,null,now);
        add('avoid',avoid,null,now);
        break;
      }
      case 'allowReminders':
        if(typeof body.value!=='boolean')return false;
        add('hold-reminders',body.value?'':'1',null,now);
        break;
      case 'share':
        if(typeof body.value!=='boolean')return false;
        add('share-groups',body.value?'1':'',null,now);
        break;
      case 'pause': add('pause','1',null,now,now.getTime()+86400000); break;
      case 'resume': add('pause','',null,now); break;
      case 'reset': for(const k of ['ask','ask-short','advice','advice-short'])add(k,'',null,now); break;
      case 'cancel':
        if(!pendingVisits(now).some(r=>r.id===body.id))return false;
        cRun("DELETE FROM companion_cues WHERE companion_id=? AND id=? AND slot LIKE 'visit:%'",body.id);
        break;
      case 'hide':
        if(v.length<2||v.length>40||/[<>\r\n]/.test(v)||preferences(now).hidden.length>=30)return false;
        add('hide:'+v,v,null,now);
        break;
      case 'restore': {
        const row=preferences(now).hidden.find(r=>r.id===body.id);
        if(!row)return false;
        cRun('DELETE FROM companion_cues WHERE companion_id=? AND slot=?','hide:'+row.word);
        break;
      }
      default:return false;
    }
    return true;
  });
}

export function temporaryPreference(text:string) {
  return /暂时|今天(?:先|暂|不|感冒)|这两天|就这次|仅限今天|只限今天|这次先/.test(text);
}
