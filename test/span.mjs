// 时间跨度回归测试。
//
// 规格：主线会话的「时间跨度」取事件文件的首尾事件时间（与事件流顺序一致）。
// 正常单调流下首尾 == 时间戳 min/max；乱序流（多帧拼接、损坏数据、写入顺序异常）
// 下首尾会倒序，旧实现会直接输出一段倒退的跨度。修复后乱序时退回 min/max。
//
//   node test/span.mjs
//
// 退出码: 0 通过 / 1 失败
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const script = join(here, '..', 'index-sessions.cjs')

const failures = []
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

// 每条消息间隔 1 分钟，保证格式化到分钟级的跨度可区分。
const MIN = 60_000
const MONO = Array.from({ length: 12 }, (_, i) => (i + 1) * MIN) // 01, 02 ... 12

async function buildSession(name, times) {
  const root = await mkdtemp(join(tmpdir(), `idx-${name}-`))
  const sd = join(root, '--tmp-workspace--', `session-${name}`)
  await mkdir(sd, { recursive: true })
  const lines = [{ time: times[0], type: 'session/title', data: '跨度测试' }]
  for (const [i, time] of times.entries()) {
    lines.push({ time, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `问题 ${i + 1}` }] } })
  }
  await writeFile(join(sd, 'session.v4.jsonl'), lines.map(o => JSON.stringify(o)).join('\n') + '\n')
  return root
}

const spanOf = (indexMd) => {
  const match = indexMd.match(/^\| `[^`]+` \| (\d\d-\d\d \d\d:\d\d) → (\d\d-\d\d \d\d:\d\d) \|/m)
  return match ? [match[1], match[2]] : null
}

// ---------- 场景 A：单调流，跨度取首尾 ----------
const rootA = await buildSession('mono', MONO)
execFileSync(process.execPath, [script, rootA, `--out=${join(rootA, 'INDEX.md')}`], { stdio: 'pipe' })
const spanA = spanOf(await readFile(join(rootA, 'INDEX.md'), 'utf8'))
check('单调流：主线行存在', spanA !== null)
if (spanA) {
  check('单调流：起点为首条事件时间', spanA[0] === '01-01 08:01', spanA[0])
  check('单调流：终点为末条事件时间', spanA[1] === '01-01 08:12', spanA[1])
}
await rm(rootA, { recursive: true, force: true })

// ---------- 场景 B：乱序流，最后一条回跳，跨度应退回 min/max ----------
const rootB = await buildSession('outoforder', [...MONO, 30_000])
execFileSync(process.execPath, [script, rootB, `--out=${join(rootB, 'INDEX.md')}`], { stdio: 'pipe' })
const spanB = spanOf(await readFile(join(rootB, 'INDEX.md'), 'utf8'))
check('乱序流：主线行存在', spanB !== null)
if (spanB) {
  check('乱序流：跨度不倒序', spanB[0] < spanB[1], `${spanB[0]} → ${spanB[1]}`)
  check('乱序流：起点为最小时间戳', spanB[0] === '01-01 08:00', spanB[0])
  check('乱序流：终点为最大时间戳', spanB[1] === '01-01 08:12', spanB[1])
}
await rm(rootB, { recursive: true, force: true })

if (failures.length > 0) {
  console.log(`\nSPAN FAILED: ${failures.join(', ')}`)
  process.exit(1)
}
console.log('\nALL PASS')
