import { withRequestCompanion } from '@/lib/companion';
import { cId } from '@/lib/companion-context';
import { changePreference, preferences } from '@/lib/companion-cues';
import { changeStory, stories } from '@/lib/shared-stories';
import { getActiveArc, lifeArcDay } from '@/lib/life-arc';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const invalid=()=>Response.json({error:'请重新选择角色，或检查输入和当前记录。'},{status:400});
function matches(req:Request) {
  return Number(new URL(req.url).searchParams.get('companionId'))===cId();
}

export async function GET(req:Request) {
  return withRequestCompanion(req,()=>{
    if(!matches(req))return invalid();
    if(new URL(req.url).searchParams.has('stories')){
      const arc=getActiveArc();
      return Response.json({stories:stories(),arc:arc?{title:arc.title,day:lifeArcDay(arc),description:arc.description}:null});
    }
    return Response.json(preferences());
  });
}

export async function POST(req:Request) {
  return withRequestCompanion(req,async()=>{
    const body=await req.json().catch(()=>null);
    if(!matches(req)||!body||typeof body.action!=='string')return invalid();
    const ok=['chapter','finish','deleteStory'].includes(body.action)
      ?changeStory(body.action,String(body.title||'').trim(),String(body.value||'').trim())
      :changePreference(body);
    return ok?Response.json({ok:true}):invalid();
  });
}
