# WPS 协作渠道接入方案

日期：2026-12-25
代码基线：dsh-im `main` / `608e46cf` / v5.14.1
状态：P1 主链路、P2 卡片过程展示已实现；P3 卡片交互回调与 P4 增强项未纳入本次实现。

## 0. 结论

WPS 协作作为内置渠道 `wps-xiezuo` 接入，复用 dsh-im 的统一语义层：会话绑定、命令、访问策略、排队/插话、延迟交付、私聊会话同步、文件回传，以及 `TextHarnessBridge` 提供的审批/提问文本交互。渠道目录只负责 WPS 协议、消息解析和平台呈现。

平台上的关键约束：

- 事件通过 WPS 官方 WebSocket 长连接接收，不依赖公网回调。
- **只有卡片（`type=card`）可以原地更新**；文本消息发送后不可编辑。
- 最终答案始终作为新的文本消息发送；卡片只承担过程展示。
- WPS 文本 markdown **不支持内嵌图片**，Host 本地文件的 Markdown 链接也会被客户端当成未知链接。
- 单条文本 ≤ 5000 字符，单应用约有 20 QPS 限制。
- WPS 没有 Thread/Topic 模型，也没有原生 typing（用 `emoji_busy` 表情近似）。

## 1. 能力范围

| dsh-im 能力 | WPS 渠道实现 |
| --- | --- |
| 私聊 / 群聊 | 支持；群聊需要在消息中 @ 机器人或回复机器人消息，桥内还有访问策略与命令权限 |
| 文本 / Markdown | 支持；发送时分片、WPS 换行转换、清洗不支持的 Markdown |
| 富文本入站 | 支持 text / rich_text 内的文本、链接、@、图片、文件、文档元素 |
| 图片 / 文件入站 | 延迟获取下载地址与内容，限制大小并做 SSRF 校验 |
| 引用消息 | 支持入站引用与出站首条引用回复 |
| 图片 / 文件出站 | 资源上传三阶段，发送 `type=image` / `type=file` 消息 |
| 过程卡片 | 已实现；10 秒后懒创建，原地更新，最终答案走新文本 |
| 状态反应 | `emoji_busy` 标记处理中，回合结束移除；失败仅记录日志 |
| 命令 / 访问策略 / 队列 / 插话 / 会话同步 | 复用 `TextHarnessBridge` 与现有 Host 机制 |
| 审批 / 提问 | 使用文本交互；`buttons: false`，未实现原生交互卡片 |
| 主动投递 / 私聊会话同步 | 支持文字；目标路由为 `{ chatId }` |
| 撤回 | API 提供 `deleteMessage`；过程卡片**不自动撤回** |
| 群历史 / 云文档正文 | 本次不实现 |
| Thread / Topic / 语音转写 | 不支持 |

## 2. 平台要点

### 2.1 连接与认证

- 事件长连接：`wss://openapi.wps.cn/v7/event/ws`，使用 `open-event-sdk@1.0.2` 的 WebSocket Client / Dispatcher，负责 KSO-1 签名、事件解密、ACK 与重连。
- REST 通过 `client_credentials` 获取 access token 并缓存；请求带 `Authorization: Bearer <token>` 与 KSO-1 头。
- 事件帧由 SDK 验签、解密后交给渠道解析；事件 topic 主要处理：
  - `kso.app_chat.message.create`
  - `kso.app_chat.message.recall`
- 支持 `baseUrl` 指定私有网关；WebSocket 端点可由 base URL 推导，也可显式覆盖。

### 2.2 入站消息

- 支持 `text`、`rich_text`、`image`、`file`、`card` 文本提取、`sticker`；未知或暂不支持的媒体类型给出文本提示。
- `@bot` 判定同时参考顶层 mention、富文本 mention 的 identity（包含 `app_id`）以及 reply-to 的发送者，不只看文本中的 `@` 字样。
- 自身发送的机器人消息会被过滤，避免回环。
- 入站附件先构造懒加载 source，真正进入图片/文件层时才下载。
- 引用原文在事件没有提供时按需调用单消息接口读取；读取失败保留不可用语义。

### 2.3 出站消息

- `POST /v7/messages/create` 发送新消息。
- `POST /v7/chats/{chat_id}/messages/{message_id}/reply` 发送引用回复（文本/富文本/图片）。
- `POST /v7/messages/{message_id}/update` 只用于更新本应用发送的卡片。
- `POST /v7/chats/resources/upload` 完成资源上传：file checksum → 上传入口（PUT 或 multipart POST）→ `storage_key` → 发送 image/file 消息。
- `POST /v7/chats/{chat_id}/messages/{message_id}/reactions/create|delete` 使用 `emoji_busy`。
- 消息与资源失败不会无限重试；发送结果未知时不自动重发。

### 2.4 WPS Markdown 限制与处理

- 单换行会被 WPS 折叠为空格，`applyWpsLineBreaks` 在发送前把换行转成 WPS 可识别的硬换行。
- **内嵌图片**：
  - `![说明](/本地路径)` 不被 WPS 文本 markdown 支持，客户端会显示“点击重试”的破图。
  - `![说明](https://...)` 也不保证渲染为图片。
  - 图片请用 `dsh_im_return_file` / 文件产物通道作为独立 `type=image` 消息发送。
  - 发送前 `sanitizeWpsOutboundMarkdown` 会：
    - 本地图片改成 `[图片：说明]` 或 `[图片]`
    - HTTP(S) 图片改成普通链接 `[图片：说明](URL)`
    - 保留 fenced code 和行内 code 中的示例不动
- **Host 本地文件链接**：
  - `[文件](</Users/...>)`、`file://` 等路径会被 WPS 客户端当成未知链接并弹出安全提示。
  - `sanitizeWpsOutboundMarkdown` 将其改为纯文字标签。
  - 普通 `https://`、`mailto:`、`tel:`、`#锚点` 链接保留。
- 代码清洗覆盖 `sendText`、卡片进度和卡片最终答案等主要文本出口，不依赖模型遵守提示词。

### 2.5 卡片

- 卡片仅由一个 header 和一个 markdown text 组件构成；默认标题为 `WPS 协作`，不显示 header subtitle。
- 平台限制：最多 20 个组件，单语言建议 ≤ 5000 字节，整卡 ≤ 15000 字节。渠道默认文本预算 `WPSXIEZUO_CARD_TEXT_MAX_BYTES = 3600` 字节。
- 默认卡片 `processing_state` 为 `processing`，结束时为 `processed`。
- 卡片正文只保留**最新一条状态**，不累积过程轨迹，不显示思考/reasoning。

## 3. 代码结构

### 3.1 `src/channels/wps-xiezuo/`

| 文件 | 职责 |
| --- | --- |
| `api.mjs` | WPS REST 客户端：token 缓存/刷新、KSO-1 头、消息/卡片更新/历史/撤回/反应/资源下载与上传 |
| `auth.mjs` | KSO-1 签名、事件验签、AES 解密、默认 URL 与 WebSocket 端点推导 |
| `events.mjs` | 封装 `open-event-sdk` 的长连接事件源、消息与撤回事件分发 |
| `content.mjs` | 入站 text / rich_text / image / file / card / sticker 解析，mention / @bot / 引用判定，撤回事件解析 |
| `media.mjs` | 附件下载与上传；MIME 嗅探；SSRF 校验；默认最大附件 50 MiB |
| `text.mjs` | WPS 换行转换、5000 字符分片、`sanitizeWpsOutboundMarkdown` |
| `tool-progress.mjs` | 把工具调用转成状态文案：`运行命令 · <description>`、`正在使用<name> · <description>`、无描述时的降级文案 |
| `card.mjs` | 卡片 JSON 构造、文本字节预算、处理状态设置 |
| `card-stream.mjs` | 单卡片原地更新流：节流、失败重试、最终标记、用时与“更新于”时间 |
| `lazy-card-stream.mjs` | 10 秒懒创建卡片；短任务直接发最终文本 |
| `bot-client.mjs` | 桥适配器：`sendText` / `openStream` / `sendFile` / `sendImage` / reactions / `deleteMessage` |
| `bridge.mjs` | `WpsXiezuoHarnessBridge extends TextHarnessBridge`，descriptor、reaction 配置 |
| `runtime.mjs` | 组装 API、事件源、bot client、Harness bridge；连接状态与启动/停止 |
| `config-store.mjs` | 机器人配置存储，App ID 派生 botId，App Secret 仅保存 secretRef |
| `controller.mjs` | 使用 App ID + App Secret 完成绑定、校验、重连和删除 |
| `state-store.mjs` / `harness-client.mjs` | 复用现有 ConversationStateStore / HarnessClient 模式 |
| `context-guidance.mjs` | 新 WPS 机器人的默认上下文增强指导语 |

### 3.2 Host / Client / i18n

- `plugin-src/host/channels/wps-xiezuo/index.mjs`：应用入口与 RPC 安装。
- `plugin-src/host/channels/wps-xiezuo/production.mjs`：复用 `createTokenProductionController`，传入 WPS controller/runtime/default context enhancement。
- `plugin-src/host/channels/wps-xiezuo/rpc.mjs`：管理 RPC 通道 `/wps-xiezuo`，绑定端点为 `bot.bind`，其余复用 token 机器人端点。
- `plugin-src/client/channels/wps-xiezuo/`：设置页、RPC 客户端与样式。
- `plugin-src/client/` 及 `src/channels/shared/`：渠道注册、logo、访问策略、投递建议、命令目录、诊断文案、i18n。
- `src/channels/shared/i18n-en/wps-xiezuo.mjs`、`src/channels/shared/i18n-ru/wps-xiezuo.mjs`：渠道文案。

### 3.3 消息处理顺序

```text
WPS 事件 WebSocket
  → open-event-sdk 验签/解密/ACK
  → events.mjs 分发 create / recall
  → 过滤自身消息、解析内容与 @ / 引用
  → bridge.accept(message)
       → 访问策略、命令、群聊门禁、队列/插话
  → TextHarnessBridge → Harness 会话
  → 文本消息或懒创建卡片过程展示
  → 最终答案作为新文本消息（必要时分片）
```

## 4. 凭据与配置

- 一个 WPS 应用对应一个机器人：`botId = wpsxiezuo_<sha256(appId) 前 24 位>`。
- App Secret 只写入 DSH 凭据存储；`config.json` 仅保存 `secretRef`、`appId`、名称、可选 `baseUrl` 与时间戳。
- 支持绑定多个 WPS 应用；RPC status、配置文件和日志不返回 App Secret。
- `resolveBindInput` 会先调用 token 接口校验 App ID / App Secret，再保存配置与凭据。
- 一个 WPS 应用同时只能由一个机器人实例使用；如果同一 App 同时连接其他长连接客户端，可能发生互踢或双收，需在上线前确认。

### 4.1 运行配置

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `maxAttachmentBytes` | 50 MiB | 入站下载与出站上传上限 |
| `allowPrivateNetwork` | `false` | 默认拒绝私有地址资源 URL；私有网关需要显式开启 |
| `cardStreaming` | `true` | 开启卡片过程流；关闭时只发送最终文本 |
| `cardDelayMs` | 10000 ms | 任务运行超过该时间才懒创建卡片 |
| `streamIntervalMs` | 1200 ms | 卡片状态更新的最小节流间隔 |
| `cardTextMaxBytes` | 3600 字节 | 单张卡片正文预算，低于平台 5000 字节建议值 |

### 4.2 默认上下文增强指导语

WPS 机器人启动时如果还没有显式上下文增强配置，会默认开启私聊与群聊的指导语（`fields: []`）：

```text
WPS 不支持 Markdown 图片或本地文件链接；发图只用 dsh_im_return_file，不要写 ![](...) 或 [文件](本地路径)。
```

- 默认值来自 `context-guidance.mjs`，通过 `createTokenProductionController` 的 `initialContextEnhancement` 钩子写入。
- 用户之后可以编辑指导语、关闭范围或清空内容；已保存配置后重连不会再恢复默认值。
- 该提示词用于减少模型写图片/本地链接，真正的安全兜底是 §2.4 的代码清洗。

## 5. 过程卡与最终答案

### 5.1 懒创建与节流

- 回合开始时不立即发卡片。`createLazyWpsCardStream` 等待 10 秒；10 秒内结束的快速任务不创建卡片。
- 超时后创建卡片，初始正文使用当前最新状态，默认 `正在处理…`。
- 状态更新最多每 1.2 秒写一次；同一时间只允许一个 update in-flight；内容不变时跳过。
- 更新失败保留待写状态，下一帧再试；不因卡片更新失败丢掉最终答案。
- `finish` 等待已开始的卡片创建完成；若卡片创建失败则回退为直接发送最终文本。

### 5.2 状态文案

- 文本进度通过桥的 `onUpdate` 转为当前最新状态。
- 工具调用通过 `formatWpsToolProgress(name, arguments)`：
  - shell 类工具：`运行命令 · <description>`
  - 其他工具：`正在使用<name> · <description>`
  - 没有 description：`正在使用<name>…`
- description 会被压缩空白并截断到合理长度；不显示真实命令参数与 reasoning。
- 状态变化时才重写卡片；每次写入在正文底部追加本地时间：

  ```text
  更新于 HH:mm:ss
  ```

- 没有每秒计时器；状态不变时不会重写卡片或更新时间。
- 保留的固定文案：`正在处理…`、`正在整理结果…`、`⏳ 正在输出最终结果…`、`⤵️ 最终结果见下方`、`⏸ 等待你的回复`、`已停止。`、`❌ 出错`。

### 5.3 最终答案

- 最终答案始终作为**新的文本消息**发送；即使卡片显示“最终结果见下方”，也以文本分片为准。
- 文本按 `splitWpsText` 分片（5000 字符上限、闭合代码块/表格边界）；首条在有目标 messageId 时走引用回复，其余走普通消息。
- 全部文本发完后，最终卡片更新为：

  ```text
  ⤵️ 最终结果见下方

  ⏱ 用时 5 分 32 秒

  更新于 12:24:10
  ```

- 用时只在最后卡片写入一次，不追加到文本末尾；10 秒内无卡片的快速任务不显示用时。
- 用户交互前 `beforeInteraction()` 将旧卡片改为 `⏸ 等待你的回复`，下一次过程流使用新卡片。
- 失败时卡片显示 `❌ 出错` 及失败提示；停止时显示 `已停止。`。
- **不自动撤回**过程卡片；用户不喜欢撤回提示，最终文本是可验证的主交付。

### 5.4 已知限制

- WPS 手机客户端对卡片原地更新的同步不稳定；曾观察到更新接口成功但客户端未刷新。最终文本消息不受此影响，因此答案必须保留新文本消息。
- 不显示思考/reasoning，不累积过程轨迹，只显示最新状态。
- 后续如果希望减少 `[图片：说明]` 文字占位，可进一步在确认图片已作为独立图片消息发送时删除对应占位；当前只做安全转换。

## 6. Host / Client 集成

- Host 配置键：`wpsXiezuo`，渠道目录：`wps-xiezuo`。
- 注册位置包括：
  - `plugin-src/host/index.mjs`：渠道启动列表
  - `plugin-src/host/channel-selection.mjs`：渠道目录映射
  - `plugin-src/host/sidebar-settings.mjs`：设置侧栏 config store 映射
  - Host 共享的投递 adapter / delivery suggestions / access policy / startup error
  - Client 渠道列表、logo、i18n、访问策略与投递设置
  - `src/channels/shared/channel-capabilities.mjs`：WPS 能力为 `{ buttons: false, fileSend: true }`
- RPC：
  - 通道：`/wps-xiezuo`
  - 绑定：`bot.bind`（`appId`、`appSecret`、可选 `baseUrl`、`name`）
  - 其余状态、重连、删除、工作区、模型、预设、访问策略、上下文增强等沿用共享 token 机器人 RPC。
- 主动投递：`target.route.chatId` → `receiver: { type: 'chat', receiver_id }`。
- 私聊会话同步使用 `p2p:` 会话键映射到用户目标；群聊历史不采集。

## 7. 安全与合规

- App Secret / access token 不进入配置文件、状态响应或日志。
- 附件 URL 默认拒绝回环、内网和私有网段；上传只接受 WPS 返回的上传入口和协议/大小限制。
- 下载与上传有大小上限、超时和重定向约束；单个附件失败不丢弃整条消息。
- 访问控制复用 `accessPolicyProvider`、群聊 addressed 判定与命令权限；群聊不把文本中的 `@` 字样当作授权依据。
- 外发文本在发送前清洗内嵌图片 markdown 和 Host 本地路径链接，避免客户端破图或未知链接安全提示。
- 默认不把本地路径写入提示词、配置或日志；设计文档与仓库不包含真实应用凭据。

## 8. 测试

离线测试位于 `test/channels/wps-xiezuo/`，覆盖：

- `api.test.mjs` / `auth.test.mjs`：REST、token、KSO-1、事件验签与解密
- `content.test.mjs`：文本、富文本、图片/文件、卡片、sticker、@bot / 引用判定
- `media.test.mjs`：资源下载、上传、大小限制、SSRF 防护
- `text.test.mjs` / `sanitize.test.mjs`：分片、换行、图片与本地链接清洗
- `card.test.mjs` / `card-stream.test.mjs` / `lazy-card-stream.test.mjs`：卡片 JSON、节流、懒创建、最终状态、错误回退
- `tool-progress.test.mjs`：工具状态文案
- `context-guidance.test.mjs`：新机器人默认指导语与用户修改后的不覆盖
- `bot-client.test.mjs` / `controller.test.mjs` / `events.test.mjs` / `runtime.test.mjs` / `delivery.test.mjs` / `rpc.test.mjs`：适配器、生命周期、事件与投递

2026-12-25 验证结果：

- `npm test`：5678 tests，5677 pass，1 skipped，0 failed
- `npm run build`：通过
- `node scripts/verify-package.mjs`：通过

真实租户验证已观察到：

- WebSocket 事件、文本发送、图片/文件发送可用
- 卡片更新接口可用但手机客户端不一定刷新
- WPS 文本 markdown 的内嵌图片不可用；Host 本地链接会触发未知链接提示
- 过程卡最终展示的新文本消息是可靠交付

## 9. 未纳入本次实现

- P3 原生交互卡片 / 公网 HTTPS 回调 / `xz_card` 按钮回传
- P4 群历史按需查询、云文档正文提取、更多消息类型
- Thread/Topic、语音转写、云文档写入
- 自动撤回过程卡片
- 自动把内嵌图片上传为图片消息（当前由提示词 + 独立文件/图片通道协作完成）

## 10. 参考资料

WPS 开放平台：

- [发送消息](https://open.wps.cn/documents/app-integration-dev/wps365/server/im/message/single-create-msg)
- [回复消息](https://open.wps.cn/documents/app-integration-dev/wps365/server/im/message/reply-msg)
- [更新消息](https://open.wps.cn/documents/app-integration-dev/wps365/server/im/message/update-msg)
- [消息内容结构说明](https://open.wps.cn/documents/app-integration-dev/wps365/server/im/message/message-content-description)
- [事件列表](https://open.wps.cn/documents/app-integration-dev/wps365/server/event-subscription/event-list)
- [事件长连接订阅](https://open.wps.cn/documents/app-integration-dev/wps365/server/event-subscription/event-websocket)
- [卡片概述](https://open.wps.cn/documents/app-integration-dev/guide/card/card-summary)
- [卡片整体结构](https://open.wps.cn/documents/app-integration-dev/guide/card/card-structure)

参考实现：

- WPS 官方 OpenClaw 插件 `@wps365/openclaw-wpsxiezuo@1.12.2`
- `open-event-sdk@1.0.2`
- `chenhg5/cc-connect` 的 `platform/wps-xiezuo` 实现（Go）
- dsh-im 现有渠道：`src/channels/shared/text-harness-bridge.mjs`、`src/channels/telegram/*`、`src/channels/wecom-app/*`、`src/channels/imessage/*`
- dsh-im 设计文档惯例：`docs/方案/Matrix渠道接入方案.md`
