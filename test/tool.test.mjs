/**
 * 单元测试：插件自带的 subagent_doubao 工具（delivery=caller + one-shot catalog + 结算通知）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildSettlementMessage,
  createDoubaoProvider,
  createDoubaoSubagentTool,
} from '../lib/index.js'
import { createFakeHost } from './fake-host.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const fakeCli = path.join(here, 'fake-doubao.mjs')
chmodSync(fakeCli, 0o755)

function waitFor(predicate, timeoutMs = 2000) {
  const startedAt = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (predicate()) { resolve(undefined); return }
      } catch (error) {
        reject(error)
        return
      }
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error('waitFor timeout'))
        return
      }
      setTimeout(tick, 10)
    }
    tick()
  })
}

/** 模拟 SubagentManager.startExternal（delivery=caller）：直接调用 provider.start。 */
function createFakeSubagents(provider, calls = []) {
  return {
    maxActiveSubagents: 4,
    async startActivation(spec) {
      calls.push(spec)
      const run = await provider.start({
        cwd: spec.parent.session.header.cwd,
        prompt: spec.prompt,
        parent: spec.parent,
        label: spec.label,
        signal: spec.signal,
      })
      return {
        childId: run.id,
        name: run.id,
        result: run.result,
        dispose: () => run.dispose(),
      }
    },
  }
}

function setupTool({ mode = 'stream-tools', providerOptions = {}, parentStatus = 'idle', config = { providerName: 'doubao' } } = {}) {
  const host = createFakeHost()
  host.parent.status = parentStatus
  const recordings = new Map()
  const provider = createDoubaoProvider(
    { cliPath: fakeCli, timeoutSeconds: 30, model: 'seed-2-2-preview' },
    {
      env: { ...process.env, FAKE_DOUBAO_MODE: mode },
      recordings,
      ...providerOptions,
    },
  )
  const calls = []
  const subagents = createFakeSubagents(provider, calls)
  host.ctx.subagents = subagents
  const warnings = []
  const tool = createDoubaoSubagentTool({
    ctx: host.ctx,
    subagents,
    getConfig: () => config,
    getMaxActiveSubagents: () => subagents.maxActiveSubagents,
    recordings,
    warn: message => warnings.push(message),
  })
  const exec = { agent: host.parent, signal: new AbortController().signal }
  return { host, provider, recordings, calls, tool, warnings, exec }
}

test('工具契约：与官方 subagent 工具对齐的 schema、guidance 与输出渲染', () => {
  const { tool } = setupTool()
  assert.equal(tool.name, 'subagent_doubao')
  assert.equal(tool.host, 'independent')
  assert.equal(tool.guidance.section, 'tool:subagent')
  assert.equal(tool.guidance.order, 'TOOL_SUBAGENT')
  assert.match(tool.guidance.text(['subagent', 'subagent_doubao']), /`subagent` or `subagent_doubao`/)
  assert.match(tool.guidance.text(['subagent_doubao']), /concurrency limit of all the subagents is 4/)
  assert.deepEqual(tool.parameters.required, ['description', 'prompt'])
  assert.deepEqual(Object.keys(tool.parameters.properties), ['description', 'name', 'prompt'])
  assert.equal(tool.output.schema.additionalProperties, false)
  assert.deepEqual(tool.output.schema.required, ['kind', 'name'])
  const value = { kind: 'activation', name: 'agent-1' }
  assert.deepEqual(tool.output.render({}, value), [{ type: 'text', text: 'started subagent agent-1' }])
  assert.deepEqual(tool.output.presentationMeta({}, value), value)
  assert.equal(tool.isConcurrencySafe(), true)
})

test('工具执行：以 caller 方式启动豆包，写 one-shot catalog，完成后向父会话投递结算通知', async () => {
  const { host, tool, calls, recordings, warnings } = setupTool()
  const value = await tool.execute({ description: '读取文件', prompt: '帮我读文件' }, { agent: host.parent, signal: new AbortController().signal })
  assert.deepEqual(value, { kind: 'activation', name: 'agent-1' })

  // 启动参数：caller 交付、不传 name（caller 模式不接受命名）
  assert.equal(calls.length, 1)
  assert.equal(calls[0].delivery, 'caller')
  assert.equal(calls[0].provider, 'doubao')
  assert.equal(calls[0].parent, host.parent)
  assert.deepEqual(calls[0].prompt, [{ type: 'text', text: '帮我读文件' }])
  assert.equal('name' in calls[0], false)

  // 父会话目录写入 v1 one-shot，childId 指向真实子会话
  const catalogEvents = host.parent.session.events.filter(event => event.type === 'subagent/catalog')
  assert.equal(catalogEvents.length, 1)
  const sessionId = host.sessions[0].id
  assert.deepEqual(catalogEvents[0].data, {
    version: 1,
    childId: sessionId,
    childCreatedAt: 1700000000000,
    mode: 'one-shot',
    label: '读取文件',
  })
  assert.ok(host.eventsBySession.has(sessionId))
  assert.equal(recordings.size, 0, '工具消费后应删除登记')

  // 结果返回后投递官方文案的 subagent-settled 通知
  await waitFor(() => host.parent.follows.length === 1)
  const notice = host.parent.follows[0]
  assert.equal(notice.role, 'user')
  assert.deepEqual(notice.source, {
    kind: 'subagent-settled',
    form: 'notice',
    summary: 'Background subagent agent-1 finished. It cannot receive follow-up messages.',
    stopReason: 'completed',
    senderSessionId: sessionId,
  })
  assert.deepEqual(notice.content, [
    { type: 'text', text: 'Background subagent agent-1 finished. It cannot receive follow-up messages.' },
    { type: 'text', text: 'Its closing message:' },
    { type: 'text', text: '完成。' },
  ])
  assert.deepEqual(warnings, [])
})

test('父会话运行中时用 steer 投递结算通知', async () => {
  const { host, tool } = setupTool({ parentStatus: 'running' })
  await tool.execute({ description: '后台任务', prompt: '后台执行' }, { agent: host.parent, signal: new AbortController().signal })
  await waitFor(() => host.parent.steers.length === 1)
  assert.equal(host.parent.follows.length, 0)
  assert.equal(host.parent.steers[0].source.kind, 'subagent-settled')
})

test('命名规则：显式名称校验、重名拒绝、缺省自动递增并避开 catalog 中已有名称', async () => {
  const { host, tool, exec } = setupTool()
  host.parent.session.events.push({
    type: 'subagent/catalog',
    data: { version: 3, childId: 'other', childCreatedAt: 1, mode: 'continuable', label: 'x', name: 'agent-1' },
    seq: 0,
  })

  const first = await tool.execute({ description: 'A', prompt: '任务A' }, exec)
  assert.equal(first.name, 'agent-2')
  const second = await tool.execute({ description: 'B', prompt: '任务B', name: 'worker-1' }, exec)
  assert.equal(second.name, 'worker-1')
  await assert.rejects(() => tool.execute({ description: 'C', prompt: '任务C', name: 'worker-1' }, exec), /already in use/)
  await assert.rejects(() => tool.execute({ description: 'C', prompt: '任务C', name: 'Agent' }, exec), /invalid/)
  await assert.rejects(() => tool.execute({ description: 'C', prompt: '任务C', name: 'lead' }, exec), /invalid/)
  await assert.rejects(() => tool.execute({ description: 'C', prompt: '任务C', name: 'a'.repeat(33) }, exec), /invalid/)
  await assert.rejects(() => tool.execute({ description: '  ', prompt: '任务' }, exec), /description/)
  await assert.rejects(() => tool.execute({ description: '任务', prompt: '  ' }, exec), /prompt/)
  await assert.rejects(() => tool.execute({ description: '任务', prompt: '豆'.repeat(262_001) }, exec), /提示词过长/)
  // 失败不占用名字
  const third = await tool.execute({ description: 'D', prompt: '任务D' }, exec)
  assert.equal(third.name, 'agent-3')
})

test('录音不可用时退回 external v3 catalog 条目，通知仍会投递', async () => {
  const host = createFakeHost()
  const recordings = new Map() // 故意为空：模拟无 sessionData/sessions 服务或录音失败
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
    env: { ...process.env, FAKE_DOUBAO_MODE: 'success' },
    recordings,
  })
  const subagents = createFakeSubagents(provider)
  host.ctx.subagents = subagents
  const tool = createDoubaoSubagentTool({
    ctx: host.ctx,
    subagents,
    getConfig: () => ({ providerName: 'doubao' }),
    recordings: new Map(), // 工具侧登记表为空，模拟 provider 未产出录音记录
  })
  const value = await tool.execute({ description: '回退任务', prompt: '回退' }, { agent: host.parent, signal: new AbortController().signal })
  assert.equal(value.name, 'agent-1')

  const catalog = host.parent.session.events.find(event => event.type === 'subagent/catalog')
  assert.ok(catalog)
  assert.equal(catalog.data.version, 3)
  assert.equal(catalog.data.mode, 'external')
  assert.equal(catalog.data.label, '回退任务')
  assert.equal(catalog.data.name, 'agent-1')
  assert.equal(typeof catalog.data.childId, 'string')
  assert.equal(host.sessions.length, 1, 'provider 自身仍会尝试录子会话，只是工具未拿到登记')

  await waitFor(() => host.parent.follows.length === 1)
  const notice = host.parent.follows[0]
  assert.equal(notice.source.senderSessionId, catalog.data.childId)
  assert.equal(notice.content[2].text, '豆包回复：回退')
})

test('失败运行：结算通知写明失败并附带诊断', async () => {
  const { host, tool } = setupTool({ mode: 'error' })
  await tool.execute({ description: '失败任务', prompt: '触发错误' }, { agent: host.parent, signal: new AbortController().signal })
  await waitFor(() => host.parent.follows.length === 1)
  const notice = host.parent.follows[0]
  assert.equal(notice.source.summary, 'Background subagent agent-1 failed before it finished.')
  assert.equal(notice.source.stopReason, 'error')
  assert.match(notice.content[0].text, /failed before it finished/)
  assert.match(notice.content.at(-1).text, /超出最大轮数/)
})

test('buildSettlementMessage：空输出提示与 summary 长度上限', () => {
  const empty = buildSettlementMessage({
    childSessionId: 'child-1',
    childName: 'agent-1',
    result: { output: [], stopReason: 'completed' },
  })
  assert.equal(empty.content[1].text, 'It left no closing message.')
  assert.equal(empty.source.summary.length <= 120, true)

  const aborted = buildSettlementMessage({
    childSessionId: 'child-1',
    childName: 'agent-1',
    result: { output: [{ type: 'text', text: '半截' }], stopReason: 'aborted' },
  })
  assert.equal(aborted.source.summary, 'Background subagent agent-1 was stopped before it finished.')
  assert.equal(aborted.source.stopReason, 'aborted')

  const unknown = buildSettlementMessage({
    childSessionId: 'child-1',
    childName: 'agent-1',
    result: { output: [], stopReason: 'max-tokens' },
  })
  assert.match(unknown.source.summary, /ended abnormally \(max-tokens\)/)
  assert.equal(unknown.source.summary.length <= 120, true)
})