/**
 * session-decode.mjs — 会话事件流的读取与解压
 *
 * 抽出来的原因：export-session 和 search-sessions 都要读同一份 .jsonl.zstd。
 * 事件流可能多帧（进程多次追加），zstdDecompressSync 只解单帧，所以必须逐帧切。
 *
 * 目录里的事件文件名不固定（有 session.v4.jsonl.zstd，也有 .v10. 之类的新格式），
 * 版本号按数值比较：字符串排序会把 v10 排在 v4 前面，选错文件。
 */
import { readFileSync, readdirSync } from 'node:fs';
import * as zlib from 'node:zlib';
import { join } from 'node:path';

/**
 * zstd 支持的最低 Node 版本。
 *
 * `zlib.zstdDecompressSync` 在 v22.15.0 / v23.8.0 才加入（Stability 1，实验性）。
 * 低于这个版本时它是 undefined：ESM 具名导入会在加载阶段直接报
 * "does not provide an export named 'zstdDecompressSync'"，那是模块解析错误，
 * 没法在代码里捕获成一句人话。所以这里用命名空间导入，自己检查再报错。
 */
export const ZSTD_MIN_NODE = '22.15.0';

/** 当前 Node 是否提供 zstd 解压；不提供时抛出一条能照着做的错误。 */
export function assertZstdAvailable() {
  if (typeof zlib.zstdDecompressSync === 'function') return;
  throw new Error(
    `需要 Node ${ZSTD_MIN_NODE}+ 才支持 zstd 解压（当前 ${process.version}）。` +
    '会话事件流是 zstd 压缩的，升级 Node 后重试。'
  );
}

const zstdDecompressSync = (...args) => {
  assertZstdAvailable();
  return zlib.zstdDecompressSync(...args);
};

const ZSTD_MAGIC = 0x28b52ffd;
const SKIP_BASE = 0x184d2a50;
const SKIP_MASK = 0xfffffff0;

/** 解压可能多帧的 zstd 数据 */
export function decodeMultiFrame(buf) {
  try { return zstdDecompressSync(buf); } catch { /* 走逐帧 */ }
  const chunks = [];
  let start = 0, frames = 0;
  for (let i = 0; i + 4 <= buf.length; i++) {
    const magic = buf.readUInt32LE(i);
    if (magic === ZSTD_MAGIC || (magic & SKIP_MASK) === SKIP_BASE) {
      if (frames > 0) chunks.push(zstdDecompressSync(buf.subarray(start, i)));
      start = i;
      frames++;
    }
  }
  if (frames === 0) throw new Error('找不到 zstd 帧');
  chunks.push(zstdDecompressSync(buf.subarray(start)));
  return Buffer.concat(chunks);
}

/** 目录里找事件流文件，不假设固定文件名 */
export function findEventFile(dir) {
  const candidates = readdirSync(dir)
    .filter(f => f.endsWith('.jsonl.zstd') || f.endsWith('.jsonl'))
    .sort();
  if (!candidates.length) throw new Error(`目录里没有 *.jsonl.zstd: ${dir}`);
  const versionOf = (name) => {
    const m = name.match(/\.v(\d+)\./);
    return m ? Number(m[1]) : -1;
  };
  const versioned = candidates
    .filter(f => /\.v\d+\./.test(f))
    .sort((a, b) => versionOf(b) - versionOf(a));
  return join(dir, (versioned[0] || candidates[0]));
}

/** 读一个事件流文件，返回解压后的文本 */
export function readSessionText(file) {
  const raw = readFileSync(file);
  return file.endsWith('.zstd') ? decodeMultiFrame(raw).toString('utf8') : raw.toString('utf8');
}

/**
 * JSONL 文本 → 事件对象数组，同时报告被丢掉的行数。
 *
 * 坏行必须可诊断：一次扫描里如果悄悄少了几十条事件，索引的轮数和导出文件都会
 * 偏小，而调用方看不出「这份数据不完整」。所以计数带出来，由调用方决定怎么报。
 */
export function parseEventsWithStats(text) {
  const events = [];
  let badLines = 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { events.push(JSON.parse(line)); } catch { badLines++; }
  }
  return { events, badLines };
}

/** JSONL 文本 → 事件对象数组，坏行跳过（需要计数时用 parseEventsWithStats） */
export function parseEvents(text) {
  return parseEventsWithStats(text).events;
}
