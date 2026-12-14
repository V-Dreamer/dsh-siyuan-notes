# siyuan-at-ai

Adds a "**@ 交给 AI 阅读**" item to SiYuan's document-tree / block-icon right-click menu. Clicking it hands the document/block reference (id, hpath, title) to the current DSH session. DSH switches back to the conversation, fills the composer with the reference prompt and focuses it; review it and press **Enter** to send. The plugin does not auto-send.

## How it works

1. Right-click a document (or block) → "**@ 交给 AI 阅读**". Multiple selected documents are merged into one message.
2. The plugin resolves `id / hpath / title` (blocks also carry their document's `rootId` and `hpath`).
3. It calls `window.parent.postMessage({ type:'siyuan-at-ai', ... }, targetOrigin)`. It targets the ancestor origin when available, otherwise `*`.
4. The `dsh-siyuan-panel` listener switches to the conversation; a bridge component in `conversation.composer.dock` writes the reference prompt through `inputActions` and focuses the composer (no auto-send). The AI then reads the original via the `siyuan-notes` skill.

## Prerequisite

SiYuan must be embedded as a same-page iframe by `dsh-siyuan-panel` (opened from the DSH sidebar). Opened standalone, there is no parent window to receive the message.

## Payload

- Single document: `{ type:'siyuan-at-ai', kind:'doc', id, hpath, box, title }`
- Multiple documents: `{ type:'siyuan-at-ai', kind:'docs', items:[{ kind:'doc', id, hpath, box, title }, ...] }`
- Block: `{ type:'siyuan-at-ai', kind:'block', id, rootId, box, hpath, title }`

No document body is transferred: the Host only receives the reference metadata; the AI reads the original with `siyuan-notes`.

## Install

Copy this folder to `<workspace>/data/plugins/siyuan-at-ai/`, enable it in `设置 → 集市 → 已下载`, or restart SiYuan.

## Notes

This plugin only initiates + hands off; switching back to the conversation, filling the composer and focusing it are done by `dsh-siyuan-panel` (`client.js` `@siyuan-at-ai` handler and the `conversation.composer.dock` bridge).
