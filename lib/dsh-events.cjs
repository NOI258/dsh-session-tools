'use strict';

/**
 * DSH 会话事件读取侧归一化层。
 *
 * 目标只有一个：把「事件行 → 统一形状」的字段知识集中到一处。未来 DSH 改事件名或
 * 字段路径时，只改这里，不用在 export-session / index-sessions 里分头找。
 *
 * 边界（刻意不做的事）：
 *  - 不做 schema 校验，不写文件；
 *  - 未知事件类型返回 null，由调用方忽略，不抛错；
 *  - 不把两种历史字段路径（data.content / data.message.content）统一成新结构，只归一化读取。
 *
 * 已知字段：
 *   user/message      data.source.kind === 'user' 判定真人；正文在 data.content[]
 *   assistant/message 正文在 data.message.content[]，可能同时有 tool-call 块
 *   session           会话元数据（createdAt / cwd）
 *   session/title     字符串或 { title }
 */

function textBlocks(content) {
  if (!Array.isArray(content)) return { text: '', calls: [] };
  const text = content
    .filter(block => block && block.type === 'text')
    .map(block => String(block.text ?? ''))
    .join('\n')
    .trim();
  const calls = content.filter(block => block && block.type === 'tool-call').map(block => {
    let brief = '';
    try {
      const args = JSON.parse(block.arguments);
      brief = args.command
        || (Array.isArray(args.queries) ? args.queries.join(' | ') : '')
        || args.url
        || args.path
        || args.description
        || '';
    } catch {
      brief = String(block.arguments ?? '').slice(0, 120);
    }
    return `  > [${block.name ?? '?'}] ${String(brief).replace(/\s+/g, ' ').slice(0, 160)}`;
  });
  return { text, calls };
}

function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type;
  const time = raw.time ?? raw.createdAt ?? null;

  if (type === 'session') {
    return { kind: 'session', time, createdAt: raw.createdAt ?? null, cwd: raw.cwd ?? null };
  }
  if (type === 'session/title') {
    const data = raw.data;
    return { kind: 'title', time, title: typeof data === 'string' ? data : (data?.title ?? null) };
  }
  if (type === 'user/message') {
    // 系统注入也走 user/message，必须按 source.kind 排除。
    if (raw.data?.source?.kind !== 'user') return null;
    const { text } = textBlocks(raw.data?.content);
    if (!text) return null;
    return { kind: 'user', time, text };
  }
  if (type === 'assistant/message') {
    const { text, calls } = textBlocks(raw.data?.message?.content ?? raw.data?.content);
    if (!text && !calls.length) return null;
    return { kind: 'assistant', time, text, calls };
  }
  return null;
}

module.exports = { normalizeEvent, textBlocks };
