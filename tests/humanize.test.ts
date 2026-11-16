// 人味层核心行为回归（核心路径：她的话在落库前一定会经过 humanizeReply）
// 覆盖历史修复过的高风险行为：睡着后不开口、AI 腔过滤、JSON 残留、替用户发言、超长截断等
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanizeReply } from '../src/lib/humanize.ts';

/** 统一的测试上下文（确定性输入，不依赖真实网络与数据库） */
const ctx = {
  userName: '测试猫',
  agentName: '小雅',
  stage: 3,
  personality: { warmth: 50, playfulness: 50, romance: 50, directness: 50, independence: 50, emotional_intensity: 50 },
  attachmentStyle: 'secure',
  mood: '平静',
  recentActions: [] as string[],
  recentReplies: [] as string[],
  userMessage: '晚安',
  scene: 'online' as const,
};

test('睡着后不再说话：只剩"睡过去"的动作时不补台词', () => {
  const r = humanizeReply('（把脸埋进枕头，彻底陷入梦乡）', ctx);
  assert.ok(!r.text.includes('我在呢'), `不该补台词，实际：${r.text}`);
  assert.ok(
    r.notes.some((n) => n.includes('不补台词')),
    `notes 应记录不补台词：${JSON.stringify(r.notes)}`
  );
});

test('睡着后不再说话：动作之后的台词被删掉', () => {
  const r = humanizeReply('（沉沉睡去）晚安，明天见。', ctx);
  assert.ok(!r.text.includes('晚安，明天见'), `睡着后的台词应被删除，实际：${r.text}`);
  assert.ok(
    r.notes.some((n) => n.includes('删掉后面的台词')),
    `notes 应记录删台词：${JSON.stringify(r.notes)}`
  );
});

test('正常回复保留内容', () => {
  const r = humanizeReply('（睫毛垂下去）今天真的好累呀。', ctx);
  assert.ok(r.text.includes('今天真的好累呀'), `内容应保留，实际：${r.text}`);
});

test('AI 腔整句删除、其余保留', () => {
  const r = humanizeReply('我是一个AI助手，很高兴见到你。\n（眼睛亮了一下）今天过得怎么样呀？', ctx);
  assert.ok(!/AI/.test(r.text), `AI 腔应被删除，实际：${r.text}`);
  assert.ok(r.text.includes('今天过得怎么样呀'), `正常内容应保留，实际：${r.text}`);
});

test('JSON 残留被删、表情包 token 不误删', () => {
  const r1 = humanizeReply('{"memory_updates": [], "reasoning": "x"}\n（歪头）你在说什么？', ctx);
  assert.ok(!r1.text.includes('memory_updates'), `JSON 残留应删除，实际：${r1.text}`);
  const r2 = humanizeReply('（眼睛亮了一下）好呀！\n[[sticker:hug]]', ctx);
  assert.ok(r2.text.includes('[[sticker:hug]]'), `表情包 token 应保留，实际：${r2.text}`);
});

test('D13：重答是 JSON / 纯动作垃圾 → 标记 fallback，绝不替换首答', () => {
  const h1 = humanizeReply('（抬头看你一眼）我在呢，今天累不累？', ctx);
  assert.equal(h1.fallback, false, '正常首答不应是兜底');

  // 模型重答返回 JSON 垃圾：清洗后为空 → 人味层换成兜底台词并置 fallback
  const h2 = humanizeReply('{"ok":true}', ctx);
  assert.equal(h2.fallback, true, 'JSON 垃圾应被识别为兜底台词');

  // 与 chat 路由一致的采用条件：兜底台词永不替换首答（即使校验分更高）
  const shouldReplace = !h2.fallback && 1.0 > 0;
  assert.equal(shouldReplace, false, '兜底台词不得替换掉真实回复');
});

test('替用户说话被截断', () => {
  const r = humanizeReply('（叹气）唉。\n测试猫：我今天不想说话', ctx);
  assert.ok(!r.text.includes('测试猫：'), `替用户发言应被截掉，实际：${r.text}`);
});

test('半角括号动作统一为全角', () => {
  const r = humanizeReply('(眨了眨眼) 好呀。', ctx);
  assert.ok(r.text.includes('（眨了眨眼）'), `应统一为全角括号，实际：${r.text}`);
});

test('超长文本在完整句末截断', () => {
  const long = '（托着下巴）' + '今天发生了一件小事呀。'.repeat(100);
  const r = humanizeReply(long, ctx);
  assert.ok(r.text.length < long.length, `应被截断：${r.text.length}/${long.length}`);
  assert.ok(r.text.endsWith('。'), `应在句末截断，结尾：${r.text.slice(-8)}`);
  assert.ok(
    r.notes.some((n) => n.includes('长度整形')),
    `notes 应记录长度整形：${JSON.stringify(r.notes)}`
  );
});

test('完全空输出走兜底台词', () => {
  const r = humanizeReply('   ', ctx);
  assert.ok(r.text.trim().length > 0, '兜底台词不应为空');
  assert.equal(r.fallback, true, '应标记为兜底');
});

test('机械动作被删除，而不是换成无关的通用动作', () => {
  const r = humanizeReply('（伸了个懒腰）今天就早点睡吧。\n（把脸埋进枕头）晚安。', ctx);
  assert.ok(!r.text.includes('伸了个懒腰'), `机械动作应被删除，实际：${r.text}`);
  assert.ok(r.text.includes('把脸埋进枕头'), `有效动作应保留，实际：${r.text}`);
  assert.equal(r.addedAction, false, '已有动作时不应再补动作');
  assert.ok(
    r.notes.some((n) => n.includes('去掉机械动作')),
    `notes 应记录去掉机械动作：${JSON.stringify(r.notes)}`
  );
});

test('只删"完全相同"的复读动作；同前缀不同细节的动作保留', () => {
  const c = { ...ctx, recentActions: ['把脸埋进枕头'] };
  const r = humanizeReply('（把脸埋进枕头）晚安。\n（把脸埋进抱枕里，闷闷地应了一声）明天见。', c);
  assert.ok(!r.text.includes('（把脸埋进枕头）'), `完全重复的动作应删除，实际：${r.text}`);
  assert.ok(r.text.includes('把脸埋进抱枕里'), `细节不同的动作应保留，实际：${r.text}`);
  assert.ok(
    r.notes.some((n) => n.includes('去掉复读动作')),
    `notes 应记录去掉复读动作：${JSON.stringify(r.notes)}`
  );
});