'use strict';
// siyuan-at-ai
// 在思源文档树 / 块标右键菜单加「@ 交给 AI 阅读」:
// 选中后把目标的引用(id / hpath / title)通过 window.parent.postMessage 交给父窗口
// —— 即 DSH 宿主(dsh-siyuan-panel 负责切回会话、把引用填入当前输入框并聚焦;
// 不自动发送,由用户检查后按 Enter 确认)。
// 前提:思源界面被 dsh-siyuan-panel 以同页 iframe 内嵌,若在独立窗口打开则无父级可交。
const { Plugin, fetchSyncPost } = require('siyuan');

const MSG_TYPE = 'siyuan-at-ai';

function sqlStr(s) {
  return String(s == null ? '' : s).replace(/'/g, "''");
}

async function sql(stmt) {
  const res = await fetchSyncPost('/api/query/sql', { stmt });
  return (res && res.data) || [];
}

// 解析文档元信息:id / hpath / box
async function getDocMeta(id) {
  const rows = await sql(
    "SELECT id, hpath, box FROM blocks WHERE id='" + sqlStr(id) + "' AND type='d' LIMIT 1",
  );
  return rows && rows[0] ? rows[0] : null;
}

// 能拿到祖先 origin 时只发给该 origin,避免思源被任意页面内嵌时把文档引用
// 交给不受信任的父窗口;拿不到时退回 '*'。消息只携带引用元数据,不含正文:
// DSH 侧会按 id 用 siyuan-notes 读取原文,传输正文既冗余又扩大暴露面。
function targetOrigin() {
  try {
    const origins = window.location && window.location.ancestorOrigins;
    if (origins && origins.length && origins[0] && origins[0] !== 'null') return origins[0];
  } catch (e) {
    /* fall through */
  }
  return '*';
}

// 向父窗口(DSH 宿主)发送消息;独立打开时无父级,记录日志即可。
function postToParent(payload) {
  try {
    if (window.parent && window.parent !== window) {
      const message = Object.assign({ type: MSG_TYPE }, payload);
      window.parent.postMessage(message, targetOrigin());
      console.log('[siyuan-at-ai] sent to parent', payload.id || (payload.items && payload.items.length) || '');
      return true;
    }
    console.warn('[siyuan-at-ai] no parent window (opened standalone?)');
    return false;
  } catch (e) {
    console.error('[siyuan-at-ai] postMessage failed', e);
    return false;
  }
}

function titleFromHpath(hpath) {
  return (hpath || '').split('/').filter(Boolean).pop() || '未命名';
}

module.exports = class SiYuanAtAI extends Plugin {
  onload() {
    // 文档树右键 → @ 交给 AI 阅读(单文档 / 多选)
    try {
      this.eventBus.on('open-menu-doctree', (e) => {
        const detail = e && e.detail;
        const menu = detail && detail.menu;
        if (!menu || typeof menu.addItem !== 'function') return;
        const type = detail && detail.type;
        if (type === 'doc' || type === 'docs') {
          menu.addItem({
            icon: 'iconSparkles',
            label: '@ 交给 AI 阅读',
            click: () => this.atDocs(detail),
          });
        }
      });
    } catch (e) {
      console.error('[siyuan-at-ai] open-menu-doctree register failed', e);
    }

    // 块标右键 → @ 交给 AI 阅读(块级)
    try {
      this.eventBus.on('click-blockicon', (e) => {
        const detail = e && e.detail;
        const menu = detail && (detail.menu || (window.siyuan && window.siyuan.menus && window.siyuan.menus.menu));
        const block = detail && detail.blockElements && detail.blockElements[0];
        if (!menu || !block || typeof menu.addItem !== 'function') return;
        menu.addItem({
          icon: 'iconSparkles',
          label: '@ 交给 AI 阅读',
          click: () => this.atBlock(block),
        });
      });
    } catch (e) {
      console.error('[siyuan-at-ai] click-blockicon register failed', e);
    }
  }

  // 文档树单篇 / 多选:聚合成一条消息,避免宿主侧逐条覆盖输入框
  async atDocs(detail) {
    const rawItems = (detail && detail.items) || [];
    const items = [];
    for (const it of rawItems) {
      const id = it && it.id;
      if (!id) continue;
      try {
        const meta = await getDocMeta(id);
        const hpath = (meta && meta.hpath) || '';
        items.push({
          kind: 'doc',
          id,
          hpath,
          box: (meta && meta.box) || '',
          title: titleFromHpath(hpath),
        });
      } catch (e) {
        console.error('[siyuan-at-ai] atDoc failed', id, e);
      }
    }
    if (!items.length) return false;
    if (items.length === 1) return postToParent(items[0]);
    return postToParent({ kind: 'docs', items });
  }

  async atBlock(blockEl) {
    const id = blockEl.getAttribute('data-node-id');
    if (!id) return false;
    // 块:拿到所属文档(root_id)与 hpath,便于 AI 定位上下文
    const rows = await sql(
      "SELECT b.root_id, b.box, d.hpath FROM blocks b LEFT JOIN blocks d ON d.id = b.root_id AND d.type = 'd' WHERE b.id='" + sqlStr(id) + "' LIMIT 1",
    );
    const row = (rows && rows[0]) || {};
    return postToParent({
      kind: 'block',
      id,
      rootId: row.root_id || '',
      box: row.box || '',
      hpath: row.hpath || '',
      title: '块 ' + id.slice(-8),
    });
  }
};
