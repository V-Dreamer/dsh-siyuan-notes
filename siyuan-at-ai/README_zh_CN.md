# siyuan-at-ai

在思源笔记的**文档树 / 块标右键菜单**里加一项「**@ 交给 AI 阅读**」：点一下就把该文档/块的引用（id、hpath、标题）交给当前 DSH 会话。DSH 会自动切回会话并把引用提示词填入输入框并聚焦，你检查后按 **Enter** 发送；插件不会自动发送。

## 怎么工作的

1. 你在文档树（或块标）右键 →「@ 交给 AI 阅读」。文档树支持多选：多篇文档合并为一条消息。
2. 插件解析目标的 `id / hpath / title`（块会附带所属文档的 `rootId` 与 `hpath`）。
3. 通过 `window.parent.postMessage({ type:'siyuan-at-ai', ... }, targetOrigin)` 发送给父窗口（即 DSH 宿主）。能拿到祖先 origin 时只发给该 origin，否则使用 `*`。
4. DSH 侧由 `dsh-siyuan-panel` 接收：先切回当前会话，再由会话输入框桥接组件把引用提示词写入输入框并聚焦（不自动发送），AI 随后用 `siyuan-notes` 按 id 读取原文。

## 前置条件

- 思源界面需被 `dsh-siyuan-panel` 以**同页 iframe** 内嵌（即从 DSH 侧边栏打开）。若在独立窗口打开思源，则没有父窗口可接收。
- 不传输文档正文：宿主只收到引用元数据，AI 通过 `siyuan-notes` 读取原文，避免重复导出与内容外泄。

## 消息负载

- 单文档：`{ type:'siyuan-at-ai', kind:'doc', id, hpath, box, title }`
- 多文档：`{ type:'siyuan-at-ai', kind:'docs', items:[{ kind:'doc', id, hpath, box, title }, ...] }`
- 块：`{ type:'siyuan-at-ai', kind:'block', id, rootId, box, hpath, title }`

## 安装

复制本目录到 `<工作区>/data/plugins/siyuan-at-ai/`，在 `设置 → 集市 → 已下载` 启用或重启思源。

## 说明

- 仅负责「发起 + 交给宿主」；切回会话、写入输入框与聚焦由 `dsh-siyuan-panel` 的桥接完成（见该插件 `client.js` 的 `@siyuan-at-ai` 处理与 `conversation.composer.dock` 桥接组件）。
