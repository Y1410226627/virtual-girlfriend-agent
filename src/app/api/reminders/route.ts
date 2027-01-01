import { cancelReminder, listReminders, saveReminder } from '@/lib/reminders';
import { withRequestCompanion } from '@/lib/companion';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return withRequestCompanion(req, () => Response.json({ ok: true, reminders: listReminders(-1) }));
}

export async function POST(req: Request) {
  const input = await req.json().catch(() => null);
  return withRequestCompanion(req, () => {
    try {
      const id = saveReminder(input);
      if (!id) return Response.json({error: '提醒已变更，请刷新后再试'}, {status: 409});
      return Response.json({ok: true, id});
    } catch (error) {
      if (error instanceof RangeError) return Response.json({error: error.message}, {status: 400});
      throw error;
    }
  });
}

export async function DELETE(req: Request) {
  return withRequestCompanion(req, () => {
    const url = new URL(req.url);
    const id = Number(url.searchParams.get('id') || 0);
    if (!id) return Response.json({ ok: false, error: '缺少 id' }, { status: 400 });
    if (!cancelReminder(id)) {
      return Response.json({ ok: false, error: '提醒不存在或已发送' }, { status: 404 });
    }
    return Response.json({ ok: true });
  });
}
