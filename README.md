# cortico-world-gemini-chat

独立的 **Gemini 网页端对话** World 插件（适用于 Coopanion / Cortico，仅支持 `gemini.google.com`），通过专属 Microsoft Edge + CDP 访问指定 Gemini 对话并抓取最后一条 AI 回复。

> **致谢与参考项目**
> 本项目参考并复用了 [`AranOvO/cortico-world-webai`](https://github.com/AranOvO/cortico-world-webai)（MIT License）的插件结构与零依赖 Edge + CDP 最小驱动逻辑（`src/browser.js`），在其基础上裁剪为仅面向 Gemini 网页端的独立单站 World 插件。

## 特性与隔离设计
- 插件包名：`cortico-world-gemini-chat`
- World ID：`gemini-chat`（`cortico.api = 6`）
- 独立工具名：`gemini_chat_send` / `gemini_chat_status`
- 默认 CDP 端口：`9412`（与 `cortico-world-webai` 默认的 `9411` 隔离）
- 专属 Edge Profile：`data/home/companion/worlds/gemini-chat/edge-profile`
- 严格限定 `https://gemini.google.com` 域名，支持完整 URL 或纯对话 ID，未登录或超时直接报错，不做自动循环重试。
- 仅抓取 `model-response` 等 AI 回复容器节点，避免误读用户刚发出的消息。

## 核心配置（`worlds.gemini-chat.*`）
| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 开启后注册 `gemini_chat_send` 与 `gemini_chat_status` |
| `targetConversationUrl` | `""` | 完整对话 URL，形如 `https://gemini.google.com/app/<id>`（优先级高于纯 ID） |
| `targetConversationId` | `""` | 纯对话 ID，自动拼接为 `https://gemini.google.com/app/<id>` |
| `headless` | `true` | 发送时隐藏浏览器窗口；点击「登录」时自动切为有窗模式 |
| `browserPort` | `9412` | 专属 Edge CDP 调试端口 |
| `askTimeoutSec` | `150` | 等待 AI 回复稳定超时上限（秒），超时直接报错不重试 |
| `idleShutdownSec` | `300` | 闲置自动关闭 Edge（秒，0 为不关闭） |

## 工具
- `gemini_chat_send(message, conversationUrl?, conversationId?)`：向目标 Gemini 对话发送一条消息并返回最后一条 AI 回复（支持临时覆盖 URL 或 ID）。
- `gemini_chat_status()`：查看启用状态、解析后的目标对话 URL/ID、CDP 端口、浏览器在线状态与登录检测结果。

## 安装（本地开发/自部署）
```bash
# 在 Coopanion 的 data/extensions 目录里
pnpm add "cortico-world-gemini-chat@link:<本地源码路径>"
```

## 启用与单次验证
1. 启动（或重启）Coopanion。
2. 打开 **WORLD → Gemini 网页对话**，在上方配置中打开 **启用**。
3. 点击 **登录（打开窗口）**，在弹出的 Edge 窗口完成 Google 登录，关闭窗口后点击 **检测登录** 确认显示「已登录」。
4. 按需填写 `targetConversationUrl` 或 `targetConversationId`（均留空则使用默认页 `https://gemini.google.com/app`）。
5. 在面板 **单次验证 / 试发** 输入一句话（如「请只回复：OK」），点击 **发送**，确认返回 AI 回复和正确的对话 URL。

## 风险说明
本项目通过网页自动化访问第三方站点，返回内容属于第三方文本（已声明 `injection-risk`），且受 `gemini.google.com` 页面结构变化影响。

## License
MIT
