'use client';
import { LocalText } from '@/components/Locale';

import { Card } from '@/components/ui';

export function AboutCard() {
  return (
    <Card title="关于她怎么运转（简单说）">
      <ul className="space-y-2 text-xs leading-relaxed ink-2">
        <li>• <b>关系阶段</b>：初识 → 试探 → 加深 → 融合 → 承诺。阶段越高，她能表达的亲密越多；越级会被拦住。</li>
        <li>• <b><LocalText value="性格" /></b>：6 个维度从 50 开始。每轮对话只收集"信号"，同方向信号在不同情境下累积够 5 次才 ±1；连续 15 次同向确认后进入半固化（每 30 轮才允许再动 1 点）。</li>
        <li>• <b><LocalText value="依恋" /></b>：焦虑/回避两轴决定她怎么应对亲密和冲突，每 10 轮评估一次，累积 3 次同向信号才真正偏移。</li>
        <li>• <b>情感银行</b>：关心是存款，敷衍是取款。余额影响她有多主动、多甜。</li>
        <li>• <b>冲突-修复</b>：张力升高她会闹、会冷、会要求谈谈；修复成功会提升修复信用和情感余额，成为"共同回忆"。</li>
        <li>• <b><LocalText value="记忆" /></b>：每轮后台抽取，向量检索 + 重要度 + 新鲜度 + 阶段相关度打分；重要事实不衰减，低价值 30 天自动归档。</li>
      </ul>
    </Card>
  );
}