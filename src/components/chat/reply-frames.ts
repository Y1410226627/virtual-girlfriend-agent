/* 把完整文本切成 2~3 段（换行 / 句末标点为界；表情包 token 不切断；含代码块不切） */
const splitIntoSegments = (text: string): string[] => {
  const t = text;
  if (t.includes('```')) return [t];
  if (t.trim().length < 30) return [t];
  if ((t.match(/[。！？…]/g) || []).length < 2) return [t];
  const pieces: string[] = [];
  let cur = '';
  for (const ch of t) {
    cur += ch;
    if (ch === '\n' || '。！？…'.includes(ch)) {
      pieces.push(cur);
      cur = '';
    }
  }
  if (cur) pieces.push(cur);
  if (pieces.length <= 1) return [t];
  const groups = pieces.length >= 4 ? 3 : 2;
  const per = Math.ceil(pieces.length / groups);
  const out: string[] = [];
  for (let i = 0; i < pieces.length; i += per) out.push(pieces.slice(i, i + per).join(''));
  return out.length > 1 ? out : [t];
};

/** 从流式预览过渡到落库正文。每帧独立，可安全地由 React 合并或延后提交。 */
export function replyFrames(previous: string, final: string, reduceMotion = false): string[] {
  if (reduceMotion) return [final];
  const prefix = final.startsWith(previous) ? previous : '';
  let visible = prefix;
  return splitIntoSegments(final.slice(prefix.length)).map(piece => {
    visible += piece;
    return visible;
  });
}
