#!/usr/bin/env node
/**
 * index-sessions.cjs — 扫描 DSH 会话目录，生成 INDEX.md
 *
 * 会话多了以后，没人记得哪个 id 对应哪件事。这个脚本扫一遍所有会话，
 * 提取时间跨度、轮数、大小、主题，按类型分类输出成一张表。
 *
 * 用法:
 *   node index-sessions.cjs [会话根目录] [--out=<输出路径>]
 *
 * 默认根目录: $DSH_HOME/sessions 或 ~/.dsh/sessions
 * 默认输出:   <根目录>/INDEX.md
 *
 * ⚠️ 本机还有一份分叉副本 ~/.dsh/sessions/scan-sessions.cjs，日常实际用的是它。
 * 两份不是同一个文件、互不引用，改了一边要同步另一边，否则同一个会话会在
 * INDEX 和导出里显示不同的轮数（2026-11-27 踩过）。那份独有的功能：
 * 硬编码 TOPIC、当前会话标记、项目分片 / 自动化分类。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');

// ---------- 参数 ----------
const args = process.argv.slice(2);
const OUT_PREFIX = '--out=';
const outFlag = args.find(a => a.startsWith(OUT_PREFIX));
const positional = args.filter(a => !a.startsWith('--'));

const ROOT = positional[0]
  || (process.env.DSH_HOME && path.join(process.env.DSH_HOME, 'sessions'))
  || path.join(os.homedir(), '.dsh', 'sessions');

if (!fs.existsSync(ROOT)) {
  console.error(`会话根目录不存在: ${ROOT}`);
  process.exit(2);
}
// slice 而非 split('=')[1]：路径里带等号时 split 会把后半截连同文件名一起丢掉，
// 结果文件被写到别的名字上，还不报错。
const OUT = outFlag ? outFlag.slice(OUT_PREFIX.length) : path.join(ROOT, 'INDEX.md');
if (outFlag && !OUT.trim()) {
  console.error('--out= 后面是空的。要么给出路径，要么去掉这个参数。');
  process.exit(2);
}

// ---------- zstd ----------
const M = 0x28b52ffd, SKIP = 0x184d2a50, MASK = 0xfffffff0;
function decode(buf) {
  try { return zlib.zstdDecompressSync(buf); } catch { /* 多帧 */ }
  const chunks = []; let s = 0, n = 0;
  for (let i = 0; i + 4 <= buf.length; i++) {
    const m = buf.readUInt32LE(i);
    if (m === M || (m & MASK) === SKIP) {
      if (n > 0) chunks.push(zlib.zstdDecompressSync(buf.subarray(s, i)));
      s = i; n++;
    }
  }
  if (!n) throw new Error('无 zstd 帧');
  chunks.push(zlib.zstdDecompressSync(buf.subarray(s)));
  return Buffer.concat(chunks);
}

const TZ = 8 * 3600 * 1000;
const ts = (ms) => ms ? new Date(ms + TZ).toISOString().slice(5, 16).replace('T', ' ') : '—';
const kb = (n) => n < 1048576 ? `${(n / 1024).toFixed(0)}KB` : `${(n / 1048576).toFixed(1)}MB`;
const sid = (r) => r.sd.replace(/^session-/, '').slice(0, 8);
// 单元格内容：竖线会多切一列，换行会切断整张表，都必须压掉
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

// ---------- 扫描 ----------
const rows = [];
for (const ws of fs.readdirSync(ROOT)) {
  const wp = path.join(ROOT, ws);
  let wst; try { wst = fs.statSync(wp); } catch { continue; }
  if (!wst.isDirectory() || ws.startsWith('.')) continue;

  for (const sd of fs.readdirSync(wp)) {
    const dir = path.join(wp, sd);
    let st; try { st = fs.statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;

    // 单个子目录读不了不该让整次扫描崩掉，标记成错误行继续
    let files;
    try { files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl.zstd') || f.endsWith('.jsonl')); }
    catch (e) { rows.push({ ws, sd, err: `目录读取失败: ${e.message}` }); continue; }
    if (!files.length) { rows.push({ ws, sd, empty: 1 }); continue; }

    const ver = files.filter(f => /\.v\d+\./.test(f)).sort((a, b) => {
      // 按数值比较：字符串序会把 v10 排在 v4 前面
      const n = (name) => Number(name.match(/\.v(\d+)\./)?.[1] ?? -1);
      return n(b) - n(a);
    });
    const raw = fs.readFileSync(path.join(dir, ver[0] || files[0]));

    let text;
    try { text = raw[0] === 0x7b ? raw.toString('utf8') : decode(raw).toString('utf8'); }
    catch (e) { rows.push({ ws, sd, err: e.message, size: raw.length }); continue; }

    const objs = text.split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

    let f0 = null, l0 = null, minT = null, maxT = null, turns = 0, title = null, q = null;
    for (const o of objs) {
      const t = o.time || o.createdAt;
      if (t) {
        if (!f0) f0 = t;
        l0 = t;
        // 首尾事件时间与时间戳 min/max 分开记：正常单调事件流两者相同，乱序
        // （多帧拼接、损坏数据、写入顺序异常）时首尾会倒序，跨度需要退回 min/max。
        if (minT === null || t < minT) minT = t;
        if (maxT === null || t > maxT) maxT = t;
      }
      if (o.type === 'session/title') {
        const d = o.data;
        title = typeof d === 'string' ? d : (d?.title || null);
      }
      if (o.type === 'user/message' && o.data?.source?.kind === 'user') {
        const s = (o.data.content || [])
          .filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
        // 只统计有正文的轮次。口径必须和 export-session 一致：那边空正文用户消息
        // 不占轮号，这里若还照旧自增，同一会话会出现 INDEX 写 25 轮、导出写 23 轮。
        if (!s) continue;
        turns++;
        if (!q) q = s.replace(/\s+/g, ' ').slice(0, 60);
      }
    }
    rows.push({ ws, sd, size: raw.length, events: objs.length, turns, f0, l0, minT, maxT, title, q });
  }
}

// ---------- 分类 ----------
const label = (r) => {
  const t = (r.title || '').trim();
  const q = (r.q || '').trim();
  const boring = !t || /^idk/i.test(t) || t === '(无)';
  return boring ? (q || '(无内容)') : t;
};

const main = [], short = [], shell = [];
for (const r of rows) {
  if (r.empty) { shell.push(r); continue; }
  if (r.err) { shell.push(r); continue; }
  if ((r.turns || 0) === 0 && (r.events || 0) <= 6) shell.push(r);
  else if ((r.turns || 0) >= 10) main.push(r);
  else short.push(r);
}
const byTime = (a, b) => (b.l0 || 0) - (a.l0 || 0);
[main, short, shell].forEach(g => g.sort(byTime));

// 时间跨度：正常取事件首尾（与事件流顺序一致）。首尾倒序说明事件流乱序，
// 这时退回时间戳 min/max，否则表里会出现一段倒退的跨度（起止反了）。
const span = (r) => {
  if (r.f0 != null && r.l0 != null && r.f0 <= r.l0) return [r.f0, r.l0];
  return [r.minT ?? null, r.maxT ?? null];
};

// 短会话按内容合并，避免刷屏。key 用「完整标题 + 轮数 + 首问」三项：
// 只用标题会让同名对话挤进一行；只加轮数仍会合并「同名同轮数、问的是两件事」的会话。
const groups = new Map();
for (const r of short) {
  const title = label(r);
  const turns = r.turns ?? 0;
  const first = r.q ?? '';
  const key = [title, turns, first].join('\u0000');
  if (!groups.has(key)) groups.set(key, { title, turns, rows: [] });
  groups.get(key).rows.push(r);
}
const merged = [...groups.values()]
  .map(g => ({ ...g, rows: g.rows.sort(byTime) }))
  .sort((a, b) => (b.rows[0].l0 || 0) - (a.rows[0].l0 || 0));

// ---------- 生成 ----------
const NOW = new Date(Date.now() + TZ).toISOString().slice(0, 16).replace('T', ' ');
const L = [];
L.push('# Session 索引', '');
L.push(`生成时间：${NOW}`);
L.push(`根目录：\`${ROOT}\``);
L.push(`共 ${rows.length} 个目录 — 主线 ${main.length}、短会话 ${short.length}（合并 ${merged.length} 条）、空壳 ${shell.length}`);
L.push('');
L.push('> ⚠️ **自动标题不可靠。** 有些标题是模型自动起的（如 `idk`），不代表内容；标题无意义时本表改用首问。');
L.push('');
L.push('## 怎么用', '');
L.push('按成本从低到高恢复一个旧会话：', '');
L.push('1. **看本索引** — 找到 id 和主题，零成本');
L.push('2. **要摘要** — 如果已有摘要文件，读它（几千 token）');
L.push('3. **要细节** — `node export-session.mjs <会话目录>` 导出全文再搜（几万 token）', '');
L.push('原始位置：`<根目录>/<workspace>/<session-id>/*.jsonl.zstd`', '');
L.push('## 主线会话（10 轮以上）', '');
L.push('| id | 时间跨度 | 轮数 | 大小 | 内容 |', '|---|---|---|---|---|');
for (const r of main) {
  const [from, to] = span(r);
  L.push(`| \`${sid(r)}\` | ${ts(from)} → ${ts(to)} | ${r.turns} | ${kb(r.size)} | ${cell(label(r).slice(0, 34))} |`);
}
L.push('', '## 短会话', '');
L.push('| id | 时间 | 轮数 | 大小 | 内容 |', '|---|---|---|---|---|');
for (const { title, turns, rows: v } of merged) {
  if (v.length > 1) {
    const ids = v.map(x => `\`${sid(x)}\``).join('、');
    const total = v.reduce((a, x) => a + (x.size || 0), 0);
    L.push(`| ${ids} | ${ts(span(v[v.length - 1])[0])} | 各 ${turns} | 合计 ${kb(total)} | ${cell(title)}（×${v.length}） |`);
  } else {
    const r = v[0];
    L.push(`| \`${sid(r)}\` | ${ts(span(r)[0])} | ${r.turns} | ${kb(r.size)} | ${cell(title)} |`);
  }
}
L.push('', '## 空壳（无对话）', '');
if (shell.length) {
  for (const r of shell) {
    L.push(`- \`${sid(r)}\`${r.err ? ` — 解压失败: ${r.err}` : ' — 只有初始化事件，没有对话'}`);
  }
} else L.push('无');
L.push('', '---', '');
L.push('更新索引：', '', '```bash', `node index-sessions.cjs "${ROOT}"`, '```');

fs.writeFileSync(OUT, L.join('\n') + '\n');
console.log(`已写入 ${OUT}`);
console.log(`主线 ${main.length} / 短 ${short.length}→${merged.length} / 空壳 ${shell.length}`);
