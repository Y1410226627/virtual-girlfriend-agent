# QQ 接入（Python 适配服务）

把 QQ 私聊作为「她」的第二个聊天入口：**共用同一个女友、同一份 SQLite、同一套记忆/关系/性格引擎**。
本目录只负责 QQ 协议（WebSocket + 发消息），Agent 与数据库全部由 Node.js 主服务负责。

## 1. 平台准备（必须先做）

1. 手机 QQ 扫码登录 <https://q.qq.com/>，创建机器人（个人主体即可）。
2. 进入机器人管理端 →「开发设置」：
   - 记下 **AppID / AppSecret**；
   - 在「开发体验用户」里**添加你自己的 QQ 号**（个人主体能私聊的前提）。
3. 手机 QQ 给机器人发一条私聊（此时不会有回复，正常）。

> 如果找不到「开发体验用户」入口，先确认已升级到新版 QQ Bot 管理端。

## 2. 配置（推荐一键向导）

在项目根目录双击 **`设置QQ凭据.cmd`**：

1. 粘贴机器人管理端的 **AppID / AppSecret**（Secret 是密码框，不回显）；
2. 点「保存并获取 OpenID」；
3. 用手机 QQ 给机器人发一条私聊。

脚本会把凭据、自动生成的 `QQ_BRIDGE_TOKEN`、以及捕获到的你的 OpenID 直接写进项目根目录 `.env.local`
（只在本机、不打印、不上传、不进聊天记录）。

也可以手动在 `.env.local` 增加（模板见根目录 `.env.example` 的「QQ 接入」一节）：

```ini
QQ_APP_ID=你的AppID
QQ_CLIENT_SECRET=你的AppSecret
QQ_OWNER_OPENID=你的OpenID
QQ_BRIDGE_TOKEN=自己生成的一串随机字符（32位以上）
QQ_COMPANION_ID=1
QQ_PUSH_ENABLED=1
AGENT_BASE_URL=http://127.0.0.1:3000
```

- 只缺 OpenID：运行 `python integrations/qqbot/capture_openid.py`，然后给机器人发一条消息。
- 扫码绑定（会新建/绑定一个新的机器人，通常不需要）：`python integrations/qqbot/onboard.py`。

## 3. 安装与启动

1. 先启动主服务：项目根目录运行 `启动.cmd`（或 `npm run start`）。
2. 再双击项目根目录的 **`启动QQ机器人.cmd`**（首次会自动建虚拟环境并安装依赖）。

手动方式：

```bash
cd integrations/qqbot
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe main.py
```

启动成功会打印：`QQ 机器人已连接；只接受 OpenID=... 的私聊`。

## 4. 已验证的行为边界

- 只处理 **C2C 私聊**；群聊/频道第一版不接。
- 只接受 `QQ_OWNER_OPENID` 对应的账号，其他人发消息一律忽略。
- 回复在 Agent 生成完成后一次性发送（不逐字转发），过长文本按句切成最多 4 段。
- **被动回复**：你发一条，她回一条；QQ 规定单条消息 60 分钟内最多回复 4 次。
- **主动消息**：需要平台开放主动推送权限。没有权限时任务会被标记 `blocked`，停止重试；
  消息仍保留在网页历史记录里，网页端功能不受任何影响。
- 去重：同一条 QQ 消息事件重复投递（断线重连/重放）不会重复写聊天记录。

## 5. 安全

- `AppSecret` / `QQ_BRIDGE_TOKEN` 只存本机 `.env.local`，不入库、不回传前端、不参与开源同步。
- Python 不直接打开 `data/girlfriend.db`；所有读写都走 `127.0.0.1` 内部接口 + Bearer Token。
- 网页端原有 `ACCESS_PIN` 门禁不受影响；内部接口在 middleware 放行、由路由内 Token 校验。

## 6. 指令与快捷菜单

**单聊底部快捷菜单**（需要时重新应用）：

```bash
python qq_menu.py          # 应用菜单 + 指令面板
python qq_menu.py --show   # 查看当前配置
python qq_menu.py --clear  # 清空
```

**只读指令**（由 Node 内部接口处理，不调用模型，不写数据）：

| 指令 | 作用 |
| --- | --- |
| `/状态` | 她现在在哪、在做什么、心情与关系阶段 |
| `/关系` | 关系阶段、亲密度/信任、心动指数 |
| `/记忆` / `/记忆 关键词` | 看她最近记得的事，或按关键词查一条 |
| `/日记` | 她最近写的日记 |
| `/提醒` | 她答应过你的提醒 |
| `/模型` / `/模型 序号` | 查看或切换已保存的模型档案（只允许在档案间切换，不接受任意 URL/Key） |
| `/帮助` | 指令清单 |

**指令面板**：`qq_menu.py` 会创建一个只对 `QQ_OWNER_OPENID` 生效的 c2c 面板（带描述），
不认识的指令会直接回复帮助清单，不会送进聊天模型。

## 7. 故障排查

| 现象 | 排查 |
| --- | --- |
| 启动报「缺少 QQ_APP_ID」 | `.env.local` 没填或没保存；注意不要加引号以外的空格 |
| Node 日志 401 | 两边 `QQ_BRIDGE_TOKEN` 不一致 |
| Node 日志 403 `user_not_allowed` | `QQ_OWNER_OPENID` 与实际发消息的 OpenID 不一致 |
| QQ 不回消息，Python 日志无事件 | 机器人未连接 / 你的号不在「开发体验用户」/ 私聊权限未生效 |
| 主动消息从来没到 QQ | 平台未开放主动推送（`channel_outbox.status=blocked`），属预期降级 |
| 启动报 `httpx.ConnectError [WinError 10061]` / `http_proxy` | 系统设置了 `HTTP(S)_PROXY` 但代理软件没启动。`main.py` 会自动探测并改为直连（日志出现「本地代理 … 未运行，QQ 连接改为直连」）；若你的网络确实需要代理才能连 QQ，请先启动代理再重启机器人 |
| 端口占用 | 主服务固定 3000；`AGENT_BASE_URL` 改端口时两处要一致 |
