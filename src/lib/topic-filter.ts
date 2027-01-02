import { cAll } from './db';

export function hiddenTopics(): string[] {
  return cAll<{value:string}>("SELECT DISTINCT value FROM companion_cues WHERE companion_id=? AND slot LIKE 'hide:%' ORDER BY length(value) DESC").map(r=>r.value);
}
export function maskTopics(text:string, words=hiddenTopics()) {
  for(const word of words) text=text.replaceAll(word,'〔已隐藏〕');
  return text;
}
