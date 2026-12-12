// DSH 事件适配层测试：字段变体、过滤规则、未知类型。
//
//   node test/events.mjs
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { normalizeEvent, textBlocks } = require('../lib/dsh-events.cjs')

const failures = []
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

const text = (value) => [{ type: 'text', text: value }]

check('session 事件带 createdAt/cwd',
  (() => { const e = normalizeEvent({ type: 'session', createdAt: 100, cwd: '/tmp' }); return e?.kind === 'session' && e.createdAt === 100 && e.cwd === '/tmp' })())

check('session/title 字符串形式', normalizeEvent({ type: 'session/title', data: '标题' })?.title === '标题')
check('session/title 对象形式', normalizeEvent({ type: 'session/title', data: { title: 'T' } })?.title === 'T')

const user = normalizeEvent({ type: 'user/message', time: 5, data: { source: { kind: 'user' }, content: text('hi') } })
check('user 正文与时间', user?.kind === 'user' && user.text === 'hi' && user.time === 5)
check('非真人 source 被过滤',
  normalizeEvent({ type: 'user/message', data: { source: { kind: 'system' }, content: text('sys') } }) === null)
check('空正文 user 被过滤',
  normalizeEvent({ type: 'user/message', data: { source: { kind: 'user' }, content: [] } }) === null)

const assistant = normalizeEvent({
  type: 'assistant/message',
  time: 6,
  data: {
    message: {
      content: [
        ...text('yo'),
        { type: 'tool-call', name: 'bash', arguments: JSON.stringify({ command: 'ls -la' }) },
      ],
    },
  },
})
check('assistant 正文与工具调用摘要',
  assistant?.kind === 'assistant' && assistant.text === 'yo'
    && assistant.calls.length === 1 && assistant.calls[0].includes('[bash] ls -la'),
  assistant?.calls?.[0])

check('assistant 只有工具调用也算事件',
  (() => {
    const only = normalizeEvent({
      type: 'assistant/message',
      data: { message: { content: [{ type: 'tool-call', name: 'grep', arguments: '{}' }] } },
    })
    return only?.calls.length === 1 && only.text === ''
  })())

check('assistant 的 data.content 兼容路径',
  normalizeEvent({ type: 'assistant/message', data: { content: text('alt') } })?.text === 'alt')

check('未知类型返回 null', normalizeEvent({ type: 'tool/call', time: 1 }) === null)
check('非对象返回 null', normalizeEvent(null) === null && normalizeEvent('x') === null)
check('缺 type 返回 null', normalizeEvent({ time: 1 }) === null)
check('textBlocks 对非数组安全', textBlocks(undefined).text === '' && textBlocks(null).calls.length === 0)

if (failures.length > 0) {
  console.log(`\nEVENTS FAILED: ${failures.join(', ')}`)
  process.exit(1)
}
console.log('\nALL PASS')
