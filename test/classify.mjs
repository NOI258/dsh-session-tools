// classify 模式测试：index-sessions 在 plain / dsh 两种模式下的分类与输出结构。
//
// dsh 模式是 scan-sessions 的迁入实现：项目分片 / 自动化分组、TOPIC、当前会话标记、
// 已导出与脚本段都只在 dsh 模式出现。迁移验收靠 test/span.mjs 之外的这个结构测试，
// 逐字节对比则是在迁移时用真实会话目录快照做的（见 README）。
//
//   node test/classify.mjs
import { spawnSync } from 'node:child_process'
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

const root = await mkdtemp(join(tmpdir(), 'idx-classify-'))

async function makeSession(ws, name, { title, turns = 0 } = {}) {
  const sd = join(root, ws, `session-${name}`)
  await mkdir(sd, { recursive: true })
  const lines = []
  if (title) lines.push({ time: 1_000, type: 'session/title', data: title })
  for (let i = 0; i < turns; i++) {
    lines.push({
      time: 2_000 + i,
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: `问题 ${name} ${i}` }] },
    })
  }
  await writeFile(join(sd, 'session.v4.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n')
}

await makeSession('--ws', 'main1', { title: '主线对话', turns: 12 })
await makeSession('--ws', 'proj1', { title: '青岚学园 第8章', turns: 3 })
await makeSession('--ws', 'auto1', { title: 'dsh-go 自动故障分析', turns: 3 })
await makeSession('--ws', 'short1', { title: '短对话', turns: 2 })
await mkdir(join(root, '--ws', 'session-shell1'), { recursive: true })
await mkdir(join(root, 'plain-ws', 'session-other'), { recursive: true })

const run = (args) => spawnSync(process.execPath, [script, root, ...args], { encoding: 'utf8' })
const read = async (file) => (await readFile(join(root, file), 'utf8')).replace(/生成时间：.*/g, '')

// plain：项目分片 / 自动化的会话按轮数落进主线或短会话，没有额外分组。
const plain = run([`--out=${join(root, 'plain.md')}`])
check('plain 模式退出码 0', plain.status === 0, String(plain.status))
const plainMd = await read('plain.md')
check('plain 统计不含项目分片', /主线 1、短会话 3/.test(plainMd), plainMd.split('\n')[3])
check('plain 不含项目分片段', !plainMd.includes('## 项目分片'))
check('plain 不含自动化段', !plainMd.includes('## 自动化任务'))

// dsh：自动化先分类、再项目分片、再空壳/主线/短会话。
const dsh = run([`--out=${join(root, 'dsh.md')}`, '--classify=dsh'])
check('dsh 模式退出码 0', dsh.status === 0, String(dsh.status))
const dshMd = await read('dsh.md')
check('dsh 统计分组正确', /共 5 个目录 — 主线 1、项目分片 1、自动化 1、短会话 1（合并为 1 条）、空壳 1/.test(dshMd), dshMd.split('\n')[3])
check('dsh 含项目分片段', dshMd.includes('## 项目分片（青岚学园重写，2026-11-21）'))
check('dsh 含自动化段', dshMd.includes('## 自动化任务（模板化输入，无对话价值）'))
check('dsh 只扫 -- 前缀目录', !dshMd.includes('other'), '普通目录被跳过')
check('dsh 含已导出与脚本段', dshMd.includes('## 已导出') && dshMd.includes('## 脚本'))

// 非法模式必须报错退出，不能静默回退。
const bad = run([`--out=${join(root, 'bad.md')}`, '--classify=dsh2'])
check('非法 --classify 退出码 2', bad.status === 2, String(bad.status))
check('非法 --classify 输出用法错误', /只认 plain 或 dsh/.test(bad.stderr), bad.stderr.trim())

// --topic-file：外部 TOPIC 表覆盖默认；坏 JSON 退出 2，不静默忽略。
const topicPath = join(root, 'topic.json')
await writeFile(topicPath, JSON.stringify({ main1: '外部主题' }))
const withTopic = run([`--out=${join(root, 'topic.md')}`, '--classify=dsh', `--topic-file=${topicPath}`])
check('--topic-file 退出码 0', withTopic.status === 0, String(withTopic.status))
const topicMd = await readFile(join(root, 'topic.md'), 'utf8')
check('--topic-file 覆盖 TOPIC', topicMd.includes('（外部主题）'))
await writeFile(topicPath, '{bad json')
const badTopic = run([`--out=${join(root, 'bad-topic.md')}`, '--classify=dsh', `--topic-file=${topicPath}`])
check('坏 topic-file 退出码 2', badTopic.status === 2, String(badTopic.status))

await rm(root, { recursive: true, force: true })
if (failures.length > 0) {
  console.log(`\nCLASSIFY FAILED: ${failures.join(', ')}`)
  process.exit(1)
}
console.log('\nALL PASS')
