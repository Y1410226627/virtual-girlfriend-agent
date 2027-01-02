import { cAll, cRun, tx } from './db';
import { labelPattern } from './companion-cues';
import { hiddenTopics } from './topic-filter';

type Entry={ id:number;slot:string;value:string;created_at:string };
type Chapter={ id:number;text:string;date:string };
type Story={title:string;closed:boolean;entries:Chapter[]};

export function stories():Story[] {
  const rows=cAll<Entry>("SELECT id,slot,value,created_at FROM companion_cues WHERE companion_id=? AND slot LIKE 'story:%' ORDER BY id DESC");
  const list=new Map<string,Story>();
  for(const r of rows) {
    const title=r.slot.slice(6);
    let story=list.get(title);
    if(!story) {
      story={title,closed:!r.value,entries:[]};
      list.set(title,story);
    }
    if(r.value)story.entries.push({id:r.id,text:r.value,date:r.created_at});
  }
  return [...list.values()];
}

export function changeStory(action:string,title:string,text:string,now=new Date()) {
  if(!labelPattern.test(title)||title.length<2||/[<>]/.test(text)||text.length>180)return false;
  return tx(()=>{
    const all=stories();
    const current=all.find(r=>r.title===title);
    const slot='story:'+title;
    if(action==='deleteStory'&&current)return !!cRun('DELETE FROM companion_cues WHERE companion_id=? AND slot=?',slot).changes;
    if(action==='finish' && current && !current.closed)text='';
    else if(action!=='chapter'||!text||(!current&&all.length>=24)||(current&&current.entries.length>=60)||
      current?.entries[0]?.text===text)return false;
    cRun('INSERT INTO companion_cues(companion_id,slot,value,created_at) VALUES(?,?,?,?)',slot,text,now.toISOString());
    return true;
  });
}

// 聊天只读。只有用户主动写进故事页的片段才是可重提的依据。
export function storyHint(text:string) {
  if(text.length<2)return '';
  const words=hiddenTopics();
  const matches=stories().filter(s=>!s.closed&&!words.some(w=>s.title.includes(w))&&
    (text.includes(s.title)||(s.title.length>=4&&text.includes(s.title.slice(-2))&&/又|再|上次|后来|还记得/.test(text))));
  const found=matches.find(s=>text.includes(s.title))??(matches.length===1?matches[0]:undefined);
  const notes=found?.entries.slice(0,3).filter(e=>!words.some(w=>e.text.includes(w))).reverse();
  if(!found||!notes?.length)return '';
  return '【一起写下的故事】仅在符合本轮意思时接梗，按先后顺序理解，不要杜撰后续。<DATA>'+
    found.title+' · '+notes.map(e=>e.text).join(' → ')+'</DATA>';
}
