/**
 * 单元测试：stream-json 事件切分、调用链归并、存储上限与状态收尾。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  applyTraceEvent,
  createDoubaoProvider,
  createTraceStore,
  drainJsonObjects,
  flattenTraceContent,
  fnv1aHash,
  truncateTraceText,
} from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fakeCli = path.join(here, 'fake-doubao.mjs')
chmodSync(fakeCli, 0o755)

test('drainJsonObjects：跨分片拼出完整对象，字符串里的花括号不误切', () => {
  const a = { type: 'assistant', message: { content: [{ type: 'text', text: '含 } 和 { 的文本' }] } }
  const b = { type: 'result', subtype: 'success', is_error: false, result: 'OK' }
  const all = JSON.stringify(a) + ' ' + JSON.stringify(b)
  const first = drainJsonObjects(all.slice(0, 20), { flush: false })
  assert.equal(first.values.length, 0)
  assert.ok(first.rest.length > 0)
  const second = drainJsonObjects(first.rest + all.slice(20), { flush: false })
  assert.equal(second.values.length, 2)
  assert.deepEqual(second.values[0], a)
  assert.deepEqual(second.values[1], b)
  assert.equal(second.rest, '')
  // 多个对象直接用换行分隔且前后有杂讯
  const mixed = 'noise\n' + JSON.stringify(b) + '\n' + JSON.stringify(a) + '\n'
  const drained = drainJsonObjects(mixed, { flush: true })
  assert.equal(drained.values.length, 2)
  assert.equal(drained.values[0].type, 'result')
})

test('flattenTraceContent 与 truncateTraceText 处理嵌套内容块和长文本', () => {
  assert.equal(flattenTraceContent('text'), 'text')
  assert.equal(flattenTraceContent([{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }]), 'A\nB')
  assert.equal(flattenTraceContent({ type: 'text', content: [{ type: 'text', text: 'C' }] }), 'C')
  assert.equal(flattenTraceContent(undefined), '')
  const truncated = truncateTraceText('豆'.repeat(100), 50)
  assert.ok(truncated.endsWith('[truncated]'))
  assert.ok(truncated.length <= 50)
  assert.equal(truncateTraceText('短', 50), '短')
  assert.match(fnv1aHash('同一个提示词'), /^[0-9a-f]{8}$/)
  assert.equal(fnv1aHash('同一个提示词'), fnv1aHash('同一个提示词'))
  assert.notEqual(fnv1aHash('a'), fnv1aHash('b'))
})

test('applyTraceEvent：助手文本按 message id 去重，工具调用与结果合并', () => {
  const run = createTraceStore().createRun({ label: '任务', prompt: '读文件' })
  applyTraceEvent(run, { type: 'system', subtype: 'init', session_id: 's-1' })
  applyTraceEvent(run, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '流式片段' } } })
  applyTraceEvent(run, { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: '草稿' }] } })
  applyTraceEvent(run, { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: '完整答复' }] } })
  applyTraceEvent(run, {
    type: 'assistant',
    message: { id: 'm1:tool_use:c1', content: [{ type: 'tool_use', id: 'c1', name: 'read_file', input: { path: 'a.txt' }, input_status: 'available' }] },
  })
  applyTraceEvent(run, {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: false, content: [{ type: 'text', text: 'hello' }], content_status: 'available' }] },
  })
  applyTraceEvent(run, {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'unknown-tool', is_error: true, content: 'boom', content_status: 'available' }] },
  })
  applyTraceEvent(run, {
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: 's-1',
    log_id: 'log-1',
    result: { type: 'text', content: '最终答复' },
    permission_denials: [{ tool_name: 'bash', tool_use_id: 'c2', prompt: 'rm -rf' }],
  })

  assert.equal(run.sessionId, 's-1')
  assert.equal(run.logId, 'log-1')
  assert.equal(run.status, 'completed')
  assert.equal(run.finalText, '最终答复')
  assert.equal(run.permissionDenials.length, 1)
  assert.equal(run.permissionDenials[0].toolName, 'bash')
  const assistants = run.events.filter(event => event.kind === 'assistant')
  assert.equal(assistants.length, 1)
  assert.equal(assistants[0].text, '完整答复')
  const tools = run.events.filter(event => event.kind === 'tool')
  assert.equal(tools.length, 2)
  assert.equal(tools[0].name, 'read_file')
  assert.equal(tools[0].status, 'completed')
  assert.match(tools[0].input, /a\.txt/)
  assert.equal(tools[0].result.text, 'hello')
  assert.equal(tools[1].id, 'unknown-tool')
  assert.equal(tools[1].status, 'failed')
  assert.equal(tools[1].result.isError, true)
})

test('applyTraceEvent：无逐事件输出时回退读取 result.tool_calls 快照', () => {
  const run = createTraceStore().createRun()
  applyTraceEvent(run, {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'done',
    tool_calls: [
      { id: 't1', name: 'search', input: { q: 'x' }, input_status: 'available', result: { is_error: false, content: 'hit' }, result_status: 'available' },
      { id: 't2', name: 'read_file', input_status: 'unavailable', result_status: 'unavailable' },
    ],
  })
  const tools = run.events.filter(event => event.kind === 'tool')
  assert.equal(tools.length, 2)
  assert.equal(tools[0].name, 'search')
  assert.equal(tools[0].status, 'completed')
  assert.equal(tools[0].result.text, 'hit')
  assert.equal(tools[1].name, 'read_file')
  assert.equal(tools[1].status, 'running')
  assert.equal(tools[1].input, undefined)
})

test('applyTraceEvent：错误 result 标记 error 状态，事件超上限时截断并记录标记', () => {
  const store = createTraceStore({ maxEvents: 2 })
  const run = store.createRun()
  for (let index = 0; index < 5; index += 1) {
    applyTraceEvent(run, { type: 'assistant', message: { id: `m${index}`, content: [{ type: 'text', text: `第${index}段` }] } }, { maxEvents: 2 })
  }
  assert.equal(run.events.length, 2)
  assert.equal(run.eventsTruncated, true)
  // 已有工具条目即使在事件上限之后仍可更新
  const run2 = store.createRun()
  applyTraceEvent(run2, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'late', content: 'ok', content_status: 'available' }] } })
  assert.equal(run2.events[0].status, 'completed')
  applyTraceEvent(run2, { type: 'result', subtype: 'error_max_turns', is_error: true, result: '超时' })
  assert.equal(run2.status, 'error')
  assert.equal(run2.stopReason, 'error')
})

test('createTraceStore：运行数超上限时先淘汰最老的已结束运行，并支持过滤与收尾', () => {
  const store = createTraceStore({ maxRuns: 2 })
  const a = store.createRun({ id: 'a', label: 'A', cwd: '/a', prompt: 'p1', startedAt: 1 })
  const b = store.createRun({ id: 'b', label: 'B', cwd: '/b', prompt: 'p2', startedAt: 2 })
  store.finish('a', { ok: true, stopReason: 'completed', text: 'done' })
  const c = store.createRun({ id: 'c', label: 'C', cwd: '/a', prompt: 'p3', startedAt: 3 })
  assert.equal(store.size(), 2)
  assert.equal(store.getRun('a'), undefined)
  assert.ok(store.getRun('b'))
  assert.ok(store.getRun('c'))
  assert.deepEqual(store.listSummaries({ label: 'C' }).map(item => item.id), ['c'])
  assert.deepEqual(store.listSummaries({ cwd: '/a' }).map(item => item.id), ['c'])
  assert.deepEqual(store.listSummaries({ promptHash: fnv1aHash('p2') }).map(item => item.id), ['b'])
  assert.equal(store.summarizeRun(c).status, 'running')

  store.finish('c', { stopReason: 'aborted' })
  assert.equal(c.status, 'aborted')
  store.finish('b', { ok: false, stopReason: 'error', diagnostic: '炸了' })
  assert.equal(b.status, 'error')
  assert.equal(b.diagnostic, '炸了')
  assert.ok(b.endedAt > 0)
  // 已结束运行超过上限时，不会误删 running 之外的最新项
  const d = store.createRun({ id: 'd', label: 'D', startedAt: 4 })
  assert.equal(store.size(), 2)
  assert.ok(store.getRun('d'))
  assert.equal(store.getRun('b'), undefined)
})

test('provider + 假 CLI stream-tools：调用链按事件顺序落库并随任务收尾', async () => {
  const store = createTraceStore()
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
    traceStore: store,
    env: { ...process.env, FAKE_DOUBAO_MODE: 'stream-tools' },
  })
  const run = await provider.start({
    cwd: process.cwd(),
    label: '读取文件并列出目录',
    prompt: [{ type: 'text', text: '帮我读文件' }],
    parent: { session: { id: 'parent-session-1' } },
  })
  const result = await run.result
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: '完成。' }])

  const trace = store.getRun(run.id)
  assert.ok(trace)
  assert.equal(trace.parentSessionId, 'parent-session-1')
  assert.equal(trace.label, '读取文件并列出目录')
  assert.equal(trace.cwd, process.cwd())
  assert.equal(trace.promptHash, fnv1aHash('帮我读文件'))
  assert.equal(trace.sessionId, 'fake-session')
  assert.equal(trace.logId, 'log-1')
  assert.equal(trace.status, 'completed')
  assert.equal(trace.finalText, '完成。')
  assert.deepEqual(trace.events.map(event => event.kind === 'tool' ? `tool:${event.name}:${event.status}` : event.kind), [
    'assistant',
    'tool:read_file:completed',
    'tool:bash:failed',
    'assistant',
  ])
  assert.equal(trace.events[1].result.text, 'hello')
  assert.equal(trace.events[2].result.isError, true)
  const summary = store.summarizeRun(trace)
  assert.equal(summary.toolCount, 2)
  assert.equal(summary.assistantCount, 2)
  assert.ok(summary.durationMs >= 0)
  await run.dispose()
})

test('provider：错误结果也会收尾为 error，并保留 diagnostic', async () => {
  const store = createTraceStore()
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
    traceStore: store,
    env: { ...process.env, FAKE_DOUBAO_MODE: 'error' },
  })
  const run = await provider.start({ cwd: process.cwd(), label: '错误任务', prompt: [{ type: 'text', text: '触发错误' }] })
  const result = await run.result
  assert.equal(result.stopReason, 'error')
  const trace = store.getRun(run.id)
  assert.equal(trace.status, 'error')
  assert.equal(trace.finalText, '超出最大轮数')
  assert.match(trace.diagnostic, /超出最大轮数/)
  await run.dispose()
})