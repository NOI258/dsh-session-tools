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
const { normalizeEvent } = require('./lib/dsh-events.cjs');

// ---------- 参数 ----------
const args = process.argv.slice(2);
const OUT_PREFIX = '--out=';
const CLASSIFY_PREFIX = '--classify=';
const TOPIC_PREFIX = '--topic-file=';
const outFlag = args.find(a => a.startsWith(OUT_PREFIX));
const classifyFlag = args.find(a => a.startsWith(CLASSIFY_PREFIX));
const topicFlag = args.find(a => a.startsWith(TOPIC_PREFIX));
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
// 输出模式。plain：通用三组分类。dsh：scan-sessions 的替代——只扫 `--` 目录、
// 额外分项目分片 / 自动化、硬编码 TOPIC、当前会话标记、已导出与脚本段。
const MODE = classifyFlag ? classifyFlag.slice(CLASSIFY_PREFIX.length) : 'plain';
if (MODE !== 'plain' && MODE !== 'dsh') {
  console.error(`--classify= 只认 plain 或 dsh，收到: ${MODE || '(空)'}`);
  process.exit(2);
}
const DSH = MODE === 'dsh';

// ---------- zstd ----------
// zlib.zstdDecompressSync 在 v22.15.0 / v23.8.0 才加入。低于该版本时它是 undefined，
// 直接调用只会得到一句 "zstdDecompressSync is not a function"，看不出是 Node 太旧。
const ZSTD_MIN_NODE = '22.15.0';
function assertZstd() {
  if (typeof zlib.zstdDecompressSync === 'function') return;
  throw new Error(
    `需要 Node ${ZSTD_MIN_NODE}+ 才支持 zstd 解压（当前 ${process.version}）。升级 Node 后重试。`
  );
}
const M = 0x28b52ffd, SKIP = 0x184d2a50, MASK = 0xfffffff0;
function decode(buf) {
  assertZstd();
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
const shortId = (sd) => String(sd).replace(/^session-/, '');

/**
 * 给每个会话定一个「短 id」。
 *
 * 默认取前 8 位——目录名是完整 uuid，8 位够人看。但 8 位不是唯一键：撞了之后表格里
 * 会出现两行同 id，读者分不清，脚本按 id 回查也会指向错的那个。所以扫描完先查重，
 * 同一前缀的组一起延长到组内能区分的最短长度，其余保持 8 位，不影响已有索引。
 *
 * 返回发生冲突的组数，供调用方提示。
 */
function assignSidKeys(list) {
  const groups = new Map();
  for (const r of list) {
    const p = shortId(r.sd).slice(0, 8);
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p).push(r);
  }
  let clashes = 0;
  for (const [prefix, group] of groups) {
    if (group.length === 1) { group[0].sidKey = prefix; continue; }
    clashes++;
    let len = 9;
    for (; len <= 32; len++) {
      const keys = new Set(group.map(r => shortId(r.sd).slice(0, len)));
      if (keys.size === group.length) break;
    }
    for (const r of group) r.sidKey = shortId(r.sd).slice(0, Math.min(len, 32));
  }
  return clashes;
}

const sid = (r) => r.sidKey ?? shortId(r.sd).slice(0, 8);
// 单元格内容：竖线会多切一列，换行会切断整张表，都必须压掉
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

// ---------- 扫描 ----------
const rows = [];
for (const ws of fs.readdirSync(ROOT)) {
  const wp = path.join(ROOT, ws);
  let wst; try { wst = fs.statSync(wp); } catch { continue; }
  if (!wst.isDirectory() || ws.startsWith('.')) continue;
  if (DSH && !ws.startsWith('--')) continue;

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

    // 坏行不能静默吞掉：少几十条事件会让轮数、时间跨度、标题全部偏小，而表里看不出来。
    let badLines = 0;
    const objs = text.split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { badLines++; return null; } }).filter(Boolean);

    let f0 = null, l0 = null, minT = null, maxT = null, turns = 0, title = null, q = null;
    for (const o of objs) {
      const ev = normalizeEvent(o);
      const t = o.time || o.createdAt;
      if (t) {
        if (!f0) f0 = t;
        l0 = t;
        // 首尾事件时间与时间戳 min/max 分开记：正常单调事件流两者相同，乱序
        // （多帧拼接、损坏数据、写入顺序异常）时首尾会倒序，跨度需要退回 min/max。
        if (minT === null || t < minT) minT = t;
        if (maxT === null || t > maxT) maxT = t;
      }
      if (ev?.kind === 'title') title = ev.title;
      if (ev?.kind === 'user') {
        // normalizeEvent 已过滤非真人 source 和空正文，轮数口径与 export-session 一致。
        turns++;
        if (!q) q = ev.text.replace(/\s+/g, ' ').slice(0, 60);
      }
    }
    rows.push({ ws, sd, size: raw.length, events: objs.length, turns, f0, l0, minT, maxT, title, q, bad: badLines });
  }
}

// 短 id 查重：8 位碰撞虽低但非零，撞了就会静默丢掉可区分性。
const sidClashes = assignSidKeys(rows);
if (sidClashes > 0) {
  console.error(`注意：${sidClashes} 组会话前 8 位相同，这些行已自动延长 id 前缀。`);
}

// ---------- 分类 ----------
const label = (r) => {
  const t = (r.title || '').trim();
  const q = (r.q || '').trim();
  const boring = !t || /^idk/i.test(t) || t === '(无)';
  return boring ? (q || '(无内容)') : t;
};

const main = [], short = [], shell = [], proj = [], auto = [];
for (const r of rows) {
  if (r.empty) { shell.push(r); continue; }
  if (r.err) { shell.push(r); continue; }
  const title = r.title || '';
  // dsh 模式沿用 scan-sessions 的分类顺序：自动化 → 项目分片 → 空壳 → 主线 → 短会话。
  if (DSH && title.includes('自动故障分析')) { auto.push(r); continue; }
  if (DSH && title.includes('青岚学园')) { proj.push(r); continue; }
  if ((r.turns || 0) === 0 && (r.events || 0) <= 6) shell.push(r);
  else if ((r.turns || 0) >= 10) main.push(r);
  else short.push(r);
}
const byTime = (a, b) => (b.l0 || 0) - (a.l0 || 0);
[main, short, shell, proj, auto].forEach(g => g.sort(byTime));

// 时间跨度：正常取事件首尾（与事件流顺序一致）。首尾倒序说明事件流乱序，
// 这时退回时间戳 min/max，否则表里会出现一段倒退的跨度（起止反了）。
const span = (r) => {
  if (r.f0 != null && r.l0 != null && r.f0 <= r.l0) return [r.f0, r.l0];
  return [r.minT ?? null, r.maxT ?? null];
};

// 短会话按内容合并，避免刷屏。两种模式的合并键不同：
// plain 用「完整标题 + 轮数 + 首问」；dsh 沿用 scan-sessions 的「标题前 26 字」，
// 保证迁移后同一个根目录生成的 INDEX 不因合并规则变化而出现差异。
let merged;
if (DSH) {
  const groups = new Map();
  for (const r of short) {
    const k = label(r).slice(0, 26);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  merged = [...groups.entries()]
    .map(([k, v]) => ({ k, v: v.sort(byTime) }))
    .sort((a, b) => (b.v[0].l0 || 0) - (a.v[0].l0 || 0));
} else {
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
  merged = [...groups.values()]
    .map(g => ({ ...g, rows: g.rows.sort(byTime) }))
    .sort((a, b) => (b.rows[0].l0 || 0) - (a.rows[0].l0 || 0));
}

// ---------- 生成 ----------
const NOW = new Date(Date.now() + TZ).toISOString().slice(0, 16).replace('T', ' ');
const L = [];
L.push('# Session 索引', '');
L.push(`生成时间：${NOW}`);
if (DSH) {
  L.push(`共 ${rows.length} 个目录 — 主线 ${main.length}、项目分片 ${proj.length}、自动化 ${auto.length}、短会话 ${short.length}（合并为 ${merged.length} 条）、空壳 ${shell.length}`);
  L.push('');
  L.push('> ⚠️ **自动标题不可靠。** 有些标题是模型自动起的（`idk`、`idk (1)`），不代表内容；本表在标题无意义时改用首问。');
  L.push('');
  L.push('## 怎么用', '');
  L.push('按成本从低到高恢复一个旧会话：', '');
  L.push('1. **看本索引** — 找到 id 和主题，零成本');
  L.push('2. **要摘要** — `~/workspace/exports/` 下有对应 `resume-*.md` 就读它（几千 token）');
  L.push('3. **要细节** — `node ~/workspace/exports/export-session.mjs <目录>` 导出全文再搜（几万 token）');
  L.push('4. **续接** — 把 id 贴进新会话，让它只读相关段落', '');
  L.push('原始位置：`~/.dsh/sessions/<workspace>/<id>/session.v4.jsonl.zstd`', '');
} else {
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
}
L.push('## 主线会话（10 轮以上）', '');
L.push('| id | 时间跨度 | 轮数 | 大小 | 内容 |', '|---|---|---|---|---|');
// TOPIC 是「这张票对应哪件事」的人工备注，只有 dsh 模式用。
// 默认内联一条；--topic-file=<json> 换成外部表（形如 { "<8位短id>": "描述" }）。
const DEFAULT_TOPIC = { '17b92b8e': '低保政策→生日礼物→证据意识→写宪法→手机→养鱼 meme→朋友→数学争议' };
let TOPIC = {};
if (DSH) {
  if (topicFlag) {
    try {
      const parsed = JSON.parse(fs.readFileSync(topicFlag.slice(TOPIC_PREFIX.length), 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('需要 JSON 对象');
      TOPIC = parsed;
    } catch (error) {
      console.error(`--topic-file 读取失败: ${error.message}`);
      process.exit(2);
    }
  } else {
    TOPIC = DEFAULT_TOPIC;
  }
}
const latestMain = DSH && main.length ? sid(main[0]) : '';
for (const r of main) {
  const [from, to] = span(r);
  const tail = DSH
    ? `${TOPIC[sid(r)] ? `　（${TOPIC[sid(r)]}）` : ''}${sid(r) === latestMain ? ' ←**最近一条**' : ''}`
    : '';
  const name = DSH ? label(r).slice(0, 34) : cell(label(r).slice(0, 34));
  L.push(`| \`${sid(r)}\` | ${ts(from)} → ${ts(to)} | ${r.turns} | ${kb(r.size)} | ${name}${tail} |`);
}
if (DSH) {
  L.push('', '## 项目分片（青岚学园重写，2026-11-21）', '');
  L.push('五个并行会话，各写一段章节，同一个项目。', '');
  L.push('| id | 负责范围 | 大小 |', '|---|---|---|');
  for (const r of proj) {
    const q = r.q || '';
    const seg = q.includes('负责') ? q.split('负责').pop().split('。')[0].trim() : q.slice(0, 30);
    L.push(`| \`${sid(r)}\` | ${seg} | ${kb(r.size)} |`);
  }
  L.push('', '## 自动化任务（模板化输入，无对话价值）', '');
  L.push('| id | 时间 | 大小 | 说明 |', '|---|---|---|---|');
  for (const r of auto) L.push(`| \`${sid(r)}\` | ${ts(r.f0)} | ${kb(r.size)} | dsh-go 故障分析报告，输入是固定的结构化事实 |`);
}
L.push('', '## 短会话', '');
L.push('| id | 时间 | 轮数 | 大小 | 内容 |', '|---|---|---|---|---|');
if (DSH) {
  for (const { k, v } of merged) {
    if (v.length > 1) {
      const ids = v.map(x => `\`${sid(x)}\``).join('、');
      const total = v.reduce((a, x) => a + (x.size || 0), 0);
      L.push(`| ${ids} | ${ts(span(v[v.length - 1])[0])} | 各 ${v[0].turns} | 合计 ${kb(total)} | ${k}（×${v.length}） |`);
    } else {
      const r = v[0];
      L.push(`| \`${sid(r)}\` | ${ts(span(r)[0])} | ${r.turns} | ${kb(r.size)} | ${k} |`);
    }
  }
} else {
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
}
const damaged = rows.filter(r => (r.bad || 0) > 0);
if (damaged.length) {
  L.push('', '## 数据完整性（有坏行，统计可能偏小）', '');
  L.push('| id | 坏行 | 已读事件 | 大小 |', '|---|---|---|---|');
  for (const r of damaged) {
    L.push(`| \`${sid(r)}\` | ${r.bad} | ${r.events} | ${kb(r.size)} |`);
  }
}
L.push('', DSH ? '## 空壳（开了没说话）' : '## 空壳（无对话）', '');
if (shell.length) {
  for (const r of shell) {
    L.push(DSH
      ? `- \`${sid(r)}\` — 只有初始化事件，没有对话`
      : `- \`${sid(r)}\`${r.err ? ` — 解压失败: ${r.err}` : ' — 只有初始化事件，没有对话'}`);
  }
} else L.push('无');
if (DSH) {
  L.push('', '---', '', '## 已导出', '');
  L.push('| 文件 | 对应 | 说明 |', '|---|---|---|');
  L.push('| `~/workspace/exports/dialog-17b92b8e.md` | `17b92b8e` | 178 轮全文，235KB |');
  L.push('| `~/workspace/exports/resume-17b92b8e.md` | `17b92b8e` | 压缩摘要，续接用 |');
  L.push('', '## 脚本', '');
  L.push('- `~/workspace/exports/export-session.mjs` — session → markdown 全文');
  L.push('- `~/.dsh/sessions/scan-sessions.cjs` — 扫描并生成本索引', '');
  L.push('更新索引：', '', '```bash', 'node ~/.dsh/sessions/scan-sessions.cjs', '```');
} else {
  L.push('', '---', '');
  L.push('更新索引：', '', '```bash', `node index-sessions.cjs "${ROOT}"`, '```');
}

fs.writeFileSync(OUT, L.join('\n') + '\n');
console.log(`已写入 ${OUT}`);
console.log(DSH
  ? `主线 ${main.length} / 分片 ${proj.length} / 自动化 ${auto.length} / 短 ${short.length}→${merged.length} / 空壳 ${shell.length}`
  : `主线 ${main.length} / 短 ${short.length}→${merged.length} / 空壳 ${shell.length}`);
if (damaged.length) {
  console.error(`注意：${damaged.length} 个会话有坏行，相关统计偏小；见 INDEX 的「数据完整性」一节。`);
}
