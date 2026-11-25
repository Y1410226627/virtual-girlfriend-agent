# 0006 · QQ 渠道接入：适配层 + 内部桥接 + 投递 Outbox

- 状态：已采纳（2026-11-25）
- 关联：v19 迁移、`src/lib/qq/*`、`integrations/qqbot/`、`src/app/api/internal/qq/*`

## 背景

用户希望把 QQ 私聊作为「她」的第二个聊天入口，但：

- 平台侧只有 QQ 官方 Bot API（WebSocket + OpenAPI v2），且个人主体能私聊的前提是把本人 QQ 加为「开发体验用户」；
- 主动推送权限不一定开放，不能把"必达"写进验收；
- 现有 Agent（记忆/关系/性格/回合账本）都在 Node.js 侧，且与 SQLite 强绑定；
- 网页端已有 ACCESS_PIN 门禁，机器调用不能依赖网页口令。

## 决策

1. **只加适配层，不改 Agent 核心**：QQ 消息进入 `/api/internal/qq/inbound`，在进程内复用 `/api/chat` 的同一套生成链路（prepareTurn → memory → LLM → humanize → validate → save → commitTurn → analysis）。
2. **同一份 messages**：不建 QQ 专属聊天/记忆/关系表；消息 meta 增加 `channel` 与平台消息 id 作为来源标记。
3. **Python 侧独立进程**：`integrations/qqbot/` 使用 `qqbot-agent-sdk`（腾讯 `tencent-connect` 官方组织）负责 WebSocket 与发送；**绝不直接打开 SQLite**，只通过本机内部 HTTP 访问 Node。
4. **持久化去重**：v19 新增 `channel_inbound_events`，`UNIQUE(channel, external_message_id)`；completed 直接回放上次回复，processing 超时（10 分钟）允许重跑。
5. **Transactional Outbox**：v19 新增 `channel_outbox`，主动消息（普通主动/事件结束/提醒）与本地消息在同一事务里入队；`delivery_key` 幂等；领取有租约、失败退避、平台无权限标 `blocked`。
6. **鉴权边界**：`QQ_BRIDGE_TOKEN` 只存 `.env.local`；middleware 只对 `/api/internal/qq/*` 放行，真正的校验在路由内用 `timingSafeEqual`；网页端 ACCESS_PIN 不变。
7. **调度常驻**：调度器由首个 Node 请求启动——网页 `/api/state`，或 QQ 桥接的入站/队列轮询（两者都调用幂等的 `ensureScheduler()`）。这样只开 QQ、不开网页也会推进生活/主动消息/提醒。
   说明：没有使用 `instrumentation.ts`，因为 Next 15 会把它同时编译进 edge bundle（middleware 存在时），其中的 `node:sqlite`/`node:fs` 会直接导致构建失败；改用"路由内启动"是等价且可构建的方案。

## 理由

- 复用现有聊天生命周期，QQ 消息自动获得记忆检索、关系变化、性格演化、冲突修复与后台分析；
- 会话锁按 companionId 分键，网页与 QQ 共用同一把锁，天然串行；
- Outbox 把"生成"与"投递"解耦：QQ 发送失败不会回滚本地消息/关系数值；
- 去重靠数据库唯一约束而不是进程内缓存，跨重启/断线重放都安全。

## 影响

- 只允许单 Node 实例（会话锁与调度租约都是进程内 + 数据库租约，不是分布式锁）；
- 主动消息是否可达取决于 QQ 平台权限，`blocked` 属预期降级；
- 第一版只支持文字私聊；群聊/图片/语音不接；
- 新增本地进程（Python），需要用户双击 `启动QQ机器人.cmd` 或配置为常驻服务。

## 替代方案

- **Python 直接读写 SQLite**：事务边界、回合锁、消息一致性难以跨语言保证，否决。
- **QQ 专用聊天表/记忆表**：会造成网页与 QQ 两套历史，违反"同一份数据"原则，否决。
- **middleware 内校验 Bridge Token**：edge 运行时无法可靠读取运行时密钥（构建期内联），若只校验 header 是否存在则等于绕过口令，否决。
- **在 Python 侧重试生成**：会在模型失败时重复消耗并可能重复落库，改为 Node 侧持久化去重 + replay。
