import { withRequestCompanion } from '@/lib/companion';
import { historyScopes, searchHistory } from '@/lib/history-search';

export const runtime = 'nodejs';

// 搜索词只放在请求体，避免把私人关键词写入 URL。
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const scope = historyScopes.find(key => key === body?.scope);
  if (!scope || typeof body?.query !== 'string') return Response.json({error:'无效搜索'}, {status:400});
  return withRequestCompanion(req, () => {
    try {
      return Response.json(searchHistory(scope, body.query, body.before), {headers:{'Cache-Control':'private, no-store'}});
    } catch (e) {
      if (e instanceof RangeError) return Response.json({error:e.message}, {status:400});
      throw e;
    }
  });
}
