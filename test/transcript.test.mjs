/**
 * 单元测试：把豆包运行实时翻译成真实 one-shot 子会话事件。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createDoubaoProvider } from '../lib/index.js'
import { createFakeHost } from './fake-host.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const fakeCli = path.join(here, 'fake-doubao.mjs')
chmodSync(fakeCli, 0o755)

function providerWith(host, mode, extra = {}) {
  const recordings = new Map()
  const statuses = []
  const provider = createDoubaoProvider({
    cliPath: fakeCli,
    timeoutSeconds: 30,
    model: 'seed-2-2-preview',
    ...extra,
  }, {
    env: { ...process.env, FAKE_DOUBAO_MODE: mode },
    recordings,
    onSessionStatus: (sessionId, running) => statuses.push([sessionId, running]),
  })
  return { provider, recordings, statuses }
}

function startRequest(host, prompt = '帮我读文件', label = '读取文件') {
  return {
    cwd: process.cwd(),
    prompt: [{ type: 'text', text: prompt }],
    label,
    parent: host.parent,
  }
}

test('stream-tools：实时记录 descriptor、用户消息、助手文本、工具调用与结果、多步骤与完成回合', async () => {
  const host = createFakeHost()
  const { provider, recordings, statuses } = providerWith(host, 'stream-tools')
  const run = await provider.start(startRequest(host))

  const recording = recordings.get(run.id)
  assert.ok(recording, 'provider 应把 runId 登记到 recordings')
  const result = await run.result
  assert.equal(result.stopReason, 'completed')
  assert.equal(result.output[0].text, '完成。')

  assert.equal(host.sessions.length, 1)
  const session = host.sessions[0]
  assert.equal(session.id, recording.sessionId)
  assert.equal(session.header.origin, 'subagent')
  assert.equal(session.header.parentSession, 'parent-1')
  assert.equal(session.header.delegationDepth, 1)
  assert.equal(session.header.cwd, process.cwd())
  assert.equal(host.announced[0], recording.sessionId)
  assert.equal(recording.createdAt, 1700000000000)

  const events = host.eventsBySession.get(recording.sessionId)
  assert.deepEqual(events.map(event => event.type), [
    'subagent/descriptor',
    'turn/start',
    'step/start',
    'user/message',
    'assistant/message',
    'tool/call',
    'tool/result',
    'step/end',
    'step/start',
    'assistant/message',
    'tool/call',
    'tool/result',
    'step/end',
    'step/start',
    'assistant/message',
    'step/end',
    'turn/end',
  ])

  assert.deepEqual(events[0].data, {
    version: 3,
    mode: 'one-shot',
    provider: 'doubao',
    label: '读取文件',
  })
  assert.deepEqual(events[1].data, { turn: 1 })
  assert.deepEqual(events[2].data, { turn: 1, step: 1 })

  const promptEvent = events[3]
  assert.equal(promptEvent.opts.surfaceOp, 'append')
  assert.equal(promptEvent.data.role, 'user')
  assert.deepEqual(promptEvent.data.content, [{ type: 'text', text: '帮我读文件' }])
  assert.deepEqual(promptEvent.data.source, { kind: 'user' })
  assert.equal(typeof promptEvent.data.id, 'string')

  // 第 1 步：文本 + read_file 工具调用（同一步骤内合并）
  const assistant1 = events[4]
  assert.equal(assistant1.opts.surfaceOp, 'append')
  assert.deepEqual(assistant1.data.turn, 1)
  assert.deepEqual(assistant1.data.step, 1)
  assert.deepEqual(assistant1.data.stream, [])
  assert.deepEqual(assistant1.data.message.source, { kind: 'model', provider: 'doubao', model: 'seed-2-2-preview' })
  assert.deepEqual(assistant1.data.message.content, [
    { type: 'text', text: '我先读取文件，然后运行命令。' },
    { type: 'tool-call', id: 'call-1', name: 'read_file', arguments: '{"path":"/tmp/a.txt"}' },
  ])

  const call1 = events[5]
  assert.deepEqual(call1.data, {
    turn: 1,
    step: 1,
    callId: 'call-1',
    name: 'read_file',
    arguments: '{"path":"/tmp/a.txt"}',
  })

  const result1 = events[6]
  assert.equal(result1.opts.surfaceOp, 'append')
  assert.deepEqual(result1.opts.sourceEventSeqs, [call1.seq])
  assert.equal(result1.data.turn, 1)
  assert.equal(result1.data.step, 1)
  assert.equal(result1.data.message.role, 'tool')
  assert.equal(result1.data.message.toolCallId, 'call-1')
  assert.equal(result1.data.message.isError, false)
  assert.deepEqual(result1.data.message.source, { kind: 'tool', callId: 'call-1' })
  assert.deepEqual(result1.data.message.content, [{ type: 'text', text: 'hello' }])

  // 第 2 步：bash 工具调用与错误结果
  assert.deepEqual(events[7].data, { turn: 1, step: 1 })
  assert.deepEqual(events[8].data, { turn: 1, step: 2 })
  const assistant2 = events[9]
  assert.equal(assistant2.data.step, 2)
  assert.deepEqual(assistant2.data.message.content, [
    { type: 'tool-call', id: 'call-2', name: 'bash', arguments: '{"command":"ls"}' },
  ])
  const call2 = events[10]
  const result2 = events[11]
  assert.equal(call2.data.step, 2)
  assert.equal(result2.data.message.toolCallId, 'call-2')
  assert.equal(result2.data.message.isError, true)
  assert.deepEqual(result2.data.message.content, [{ type: 'text', text: 'boom' }])

  // 第 3 步：最终答复
  assert.deepEqual(events[12].data, { turn: 1, step: 2 })
  assert.deepEqual(events[13].data, { turn: 1, step: 3 })
  assert.deepEqual(events[14].data.message.content, [{ type: 'text', text: '完成。' }])
  assert.deepEqual(events[15].data, { turn: 1, step: 3 })
  assert.deepEqual(events[16].data, { turn: 1, reason: { kind: 'completed' } })

  // 收尾：flush → close → detach；状态先 true 后 false
  assert.equal(host.flushCount, 1)
  assert.equal(host.closeCount, 1)
  assert.equal(host.detachCount, 1)
  assert.deepEqual(statuses, [
    [recording.sessionId, true],
    [recording.sessionId, false],
  ])
  await run.dispose()
})

test('只有最终 result 事件（无流式助手事件）时补一条助手消息', async () => {
  const host = createFakeHost()
  const { provider, recordings } = providerWith(host, 'success')
  const run = await provider.start(startRequest(host, '总结目录', '总结目录'))
  const result = await run.result
  assert.equal(result.stopReason, 'completed')

  const sessionId = recordings.get(run.id).sessionId
  const events = host.eventsBySession.get(sessionId)
  const assistant = events.find(event => event.type === 'assistant/message')
  assert.ok(assistant)
  assert.deepEqual(assistant.data.message.content, [{ type: 'text', text: '豆包回复：总结目录' }])
  assert.deepEqual(events.at(-1), {
    ...events.at(-1),
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'completed' } },
  })
  await run.dispose()
})

test('失败运行：turn/end 记录 error 诊断，不把错误文本伪装成助手回复', async () => {
  const host = createFakeHost()
  const { provider, recordings } = providerWith(host, 'error')
  const run = await provider.start(startRequest(host, '触发错误'))
  const result = await run.result
  assert.equal(result.stopReason, 'error')

  const sessionId = recordings.get(run.id).sessionId
  const events = host.eventsBySession.get(sessionId)
  assert.equal(events.some(event => event.type === 'assistant/message'), false)
  const turnEnd = events.at(-1)
  assert.equal(turnEnd.type, 'turn/end')
  assert.equal(turnEnd.data.reason.kind, 'error')
  assert.match(turnEnd.data.reason.error.message, /超出最大轮数/)
  assert.equal(typeof turnEnd.data.reason.error.code, 'string')
  await run.dispose()
})

test('取消运行：turn/end 记录 aborted + parent 原因', async () => {
  const host = createFakeHost()
  const { provider, recordings } = providerWith(host, 'sleep')
  const controller = new AbortController()
  const run = await provider.start({ ...startRequest(host, '取消测试'), signal: controller.signal })
  await new Promise(resolve => setTimeout(resolve, 80))
  controller.abort()
  const result = await run.result
  assert.equal(result.stopReason, 'aborted')

  const sessionId = recordings.get(run.id).sessionId
  const events = host.eventsBySession.get(sessionId)
  assert.deepEqual(events.at(-1).data, {
    turn: 1,
    reason: { kind: 'aborted', reason: { kind: 'parent' } },
  })
  await run.dispose()
})

test('缺少 sessionData/sessions 服务时不创建子会话，也不登记 recordings，任务照常完成', async () => {
  const recordings = new Map()
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
    env: { ...process.env, FAKE_DOUBAO_MODE: 'success' },
    recordings,
  })
  const run = await provider.start({
    cwd: process.cwd(),
    prompt: [{ type: 'text', text: '无宿主' }],
    parent: { id: 'p', session: { id: 'p', append() {}, header: {} } },
  })
  const result = await run.result
  assert.equal(result.stopReason, 'completed')
  assert.equal(recordings.has(run.id), false)
  await run.dispose()
})

test('录音中途 append 抛错不影响豆包任务结果', async () => {
  const host = createFakeHost({ failAppendAfter: 4 })
  const { provider, recordings } = providerWith(host, 'stream-tools')
  const run = await provider.start(startRequest(host, '容错'))
  const result = await run.result
  assert.equal(result.stopReason, 'completed')
  assert.equal(result.output[0].text, '完成。')
  const sessionId = recordings.get(run.id).sessionId
  assert.equal(host.eventsBySession.get(sessionId).length, 4)
  assert.equal(host.closeCount, 1)
  assert.equal(host.detachCount, 1)
  await run.dispose()
})

test('sessionData.create 失败时退回无录音模式', async () => {
  const host = createFakeHost()
  host.services.sessionData.create = async () => { throw new Error('disk full') }
  const { provider, recordings } = providerWith(host, 'success')
  const run = await provider.start(startRequest(host, '创建失败'))
  const result = await run.result
  assert.equal(result.stopReason, 'completed')
  assert.equal(recordings.has(run.id), false)
  assert.equal(host.sessions.length, 0)
  await run.dispose()
})