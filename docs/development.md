# 开发指南

[返回首页](../README.md) · [使用指南](user-guide.md) · [架构决策记录](adr/)

应用以单个 Next.js 进程运行。React 页面通过 API 路由访问服务层，Node.js 内置 SQLite 负责持久化。浏览器不直接访问数据库。每个实例需要稳定、可写的存储路径，建议只运行一个进程。

## 在空白环境开发

在独立的源码目录工作，不要拷入私人数据库、上传目录、真实凭据或运行中的构建产物。若系统环境中配置了自定义数据库、上传路径或远程模型，请先在专用开发环境里隔离这些设置。

```sh
npm ci
npm run doctor
npm run dev
```

开发服务器默认监听本机 3000 端口。检查页面不需要付费模型。若只想验证从首次配置到对话导出的流程，可以直接使用下方模拟验收。开发服务和生产构建共用构建目录，构建前先停止开发服务。

## 一轮对话经过哪里

1. [聊天路由](../src/app/api/chat/route.ts) 检查角色与请求内容，在会话锁内处理发送或重答。请求内容和上传体积约束见[图片服务](../src/lib/uploads.ts)。
2. [对话引擎](../src/lib/engine.ts) 准备上下文。[记忆](../src/lib/memory.ts)和[知识库](../src/lib/knowledge.ts)各自检索，[提示词块](../src/lib/prompt-blocks.ts)将角色状态、阶段、生活场景及相关资料组织进请求。
3. [模型选择](../src/lib/llm-core.ts) 计算当前档案和获准的备用顺序。[流式客户端](../src/lib/llm-stream.ts) 接收分段输出，[口吻处理](../src/lib/humanize.ts)和[回复校验](../src/lib/reply-validator.ts)处理最终文本。低分时可能多请求一次，因此流式预览和最终入库文本可能不同。
4. [回复提交](../src/lib/chat-commit.ts) 在事务内保存最终消息，确认生成版本。重答在新回复可提交时才替换旧回复。有关回合、版本和撤销的定义见 [ADR 0005](adr/0005-turn-generation-ledger.md)。
5. 路由在回复成功后尝试登记生活事件、提醒并将分析任务入队。[分析队列](../src/lib/analysisQueue.ts) 校验当前生成版本，再执行记忆抽取和状态更新。收到聊天回复不能证明每个后台步骤都成功。
6. [调度器](../src/lib/scheduler.ts) 随相关请求启动，推进提醒、主动消息和待处理任务。启用 [QQ 桥接](../integrations/qqbot/README.md) 时，适配器通过内部接口与应用交换消息，详见 [ADR 0006](adr/0006-qq-channel-bridge.md)。

## 按问题找代码

| 问题 | 先检查 | 再检查 |
| --- | --- | --- |
| 她没有记住，或记住了却没提起 | [分析结果落库](../src/lib/analysis-apply.ts)、[记忆管理](../src/lib/memory.ts) | [向量处理](../src/lib/llm-embedding.ts)、[关键词命中](../src/lib/memory-fts.ts)、实际提示词选择 |
| 语气变化与关系数值不一致 | [关系状态](../src/lib/relationship.ts)、[情感银行](../src/lib/emotionalBank.ts) | [性格信号](../src/lib/personality-core.ts)、[心动指数](../src/lib/doki.ts)与场景设置 |
| 世界或群聊里出现矛盾 | [生活模拟](../src/lib/life-sim.ts)、[跨天剧情](../src/lib/life-arc.ts) | [群聊](../src/lib/group.ts)、[活动](../src/lib/activity.ts)、[角色上下文](../src/lib/companion-context.ts) |
| 消息已删除，状态还有变化 | [消息操作](../src/lib/messageActions.ts)、[回合与版本](../src/lib/turn.ts) | [操作账本](../src/lib/turnOps.ts)、分析任务状态以及早期记录的覆盖范围 |
| 她答应提醒却没有发消息 | [时间解析](../src/lib/reminder-parse.ts)、[提醒状态](../src/lib/reminders.ts) | 调度进程及模型调用结果。普通[主动消息](../src/lib/proactive.ts)有独立的频率控制 |
| 切换模型后结果异常 | [模型档案](../src/lib/profiles.ts)、[接口地址](../src/lib/provider-url.ts) | [设置更新](../src/lib/settings-update.ts)及 [ADR 0008](adr/0008-private-provider-routing.md) |

## 数据与隔离

[数据库入口](../src/lib/db.ts) 负责单例连接、事务和启动迁移。[迁移清单](../src/lib/db-migrations.ts) 是表结构的准确来源。下表用来定位问题，不作为独立维护的字段定义。

| 范围 | 代表性表 |
| --- | --- |
| 角色与消息 | `companions`、`personas`、`messages` |
| 回合与后续处理 | `conversation_turns`、`message_generations`、`analysis_jobs`、`turn_operations`、`turn_effects` |
| 记忆及资料检索 | `memories`、`memory_embeddings`、可选的 `memories_fts`、`kb_docs`、`kb_chunks`、`kb_chunk_embeddings` |
| 关系与个性 | `relationship_state`、`relationship_logs`、`emotional_bank`、`personality_signals`、`attachment_state`、`conflict_logs` |
| 世界、提醒及渠道 | `ongoing_events`、`life_arcs`、`agent_diaries`、`reminders`、`channel_inbound_events`、`channel_outbox` |
| 全局配置和迁移 | `settings`、`model_profiles`、`schema_migrations` |

- 角色数据读写要显式保留当前角色上下文，尤其是流式回调和后台任务。全局模型档案与角色资料分开处理。
- API 路由将业务写入交给服务层，以 `tx()` 包裹相关修改。数据库变更按 [ADR 0003](adr/0003-append-only-migrations.md) 追加，保留已有记录，避免直接编辑历史迁移。
- 记忆关键词通道采用 [FTS5 trigram](adr/0007-memory-fts.md)。部分 SQLite 构建不含该模块，v20 会暂缓到可用时补建。请检查实际迁移记录，详见 [ADR 0009](adr/0009-optional-memory-fts.md)。

## 验证改动

```sh
npm run verify
npm run smoke:private
```

第一条命令依次运行 `typecheck`、`lint`、`test`、`check:cycles`、`check:migrations` 和 `build`。第二条命令使用刚构建的产物，在临时目录启动空库和本机模拟接口，验证登录、图片访问、模型配置、流式回复、保存和导出。它不能衡量真实模型的对话质量或计费正确性。

需要拆开定位时，单独运行对应的 npm 脚本。另有 `npm run smoke` 用于检查已启动的测试实例，默认端口为 3000。自动化任务见 [verify.yml](../.github/workflows/verify.yml)，回归用例见 [tests](../tests/)。

### 陪伴体验回归

执行 `npm run test:companionship`。测试使用临时空库、合成对话和本地规则。题库见 [36 个场景](../tests/companion-scenes.json)，每题分别组合三套性格参数。断言覆盖表达指令、提示词、投递条件或数据库状态，另有七天与三十天时间点、角色隔离、重答和撤销测试。检查点模拟不代表连续使用了三十天。

**人工盲评**　将 [离线盲评页](companion-review.html) 下载到本地打开。选相同角色、关系阶段和历史，由准备者填入两版真实回答并随机排序，再交给不知道顺序的人评分。每项 0 到 2 分，另记整体偏好。教学样例不计入结果。评分只存在当前页面，关闭前导出。单独报告各场景的胜平负、首字等待和重答率。结果不足时不要据此推断真实用户满意度。

如需长测，第一天设置称呼，第二天倾诉，第三天改期，第四天离线，第五天纠正事实，第六天提出边界，第七天观察重返。后续三周检查是否反复提起往事、角色口吻趋同或重复催问。使用虚构材料或明确同意的测试记录，别上传聊天原文。

## 报告功能问题

建议用虚构角色和空白数据复现，特别是多角色、重新生成和跨天场景。请将“界面上看到了什么”和“希望它怎样工作”分别写清楚。

```text
系统与 Node.js 版本
代码提交编号或下载日期
模型类型及开启的功能（无需密钥和接口地址）
初始条件（角色、场景、关系阶段、是否已有记忆）
最短复现步骤和虚构对话
预期表现
实际表现（区分即时回复、刷新后结果和后台变化）
出现频率，是否与切换角色、重新生成或重启有关
```

在[问题跟踪页](https://github.com/Y1410226627/virtual-girlfriend-agent/issues)只提交已脱敏的内容。请勿附真实聊天、环境文件、数据库、完整导出、带凭据的请求头或未遮挡的启动窗口。
