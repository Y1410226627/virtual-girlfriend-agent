import { paused } from './companion-cues';
import { getSetting } from './db';

function parseHm(hm: string): number {
  const [h, m] = String(hm || '0:0').split(':').map((x) => Number(x) || 0);
  return h! * 60 + m!;
}

export function inQuietHours(now: Date = new Date()): boolean {
  const start = parseHm(getSetting('quiet_start') || '23:00');
  const end = parseHm(getSetting('quiet_end') || '08:00');
  const cur = now.getHours() * 60 + now.getMinutes();
  if (start === end) return false;
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

// 显式提醒是用户主动设置的任务，和普通问候分开。投递前再取一次当前设置。
export function contactAllowed(now = new Date()): boolean {
  return getSetting('dnd') !== 'true' && getSetting('proactive_frequency') !== 'off' && !inQuietHours(now) && !paused(now);
}
