/**
 * 单元测试：调用链查询路由（/runs、/runs/:id）与 apply 的 traceStore 接线。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  apply,
  createRoutesHandler,
  createTraceStore,
  fnv1aHash,
  ROUTE_PREFIX,
} from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fakeCli = path.join(here, 'fake-doubao.mjs')
chmodSync(fakeCli, 0o755)

function mockResponse() {
  return {
    statusCode: undefined,
    headers: undefined,
    body: '',
    headersSent: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
      this.headersSent = true
    },
    end(chunk) {
      this.body += chunk ? String(chunk) : ''
    },
    json() {
      return JSON.parse(this.body)
    },
  }
}

async function invoke(handler, { method = 'GET', url = `${ROUTE_PREFIX}/runs` } = {}) {
  const res = mockResponse()
  await handler({ method, url }, res)
  return { status: res.statusCode, headers: res.headers, data: res.json() }
}

function seedStore() {
  const store = createTraceStore({ maxRuns: 10 })
  const first = store.createRun({ id: 'run-1', label: '读取文件', cwd: '/work/a', prompt: '帮我读文件', startedAt: 1000 })
  store.observe('run-1', { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'c1', name: 'read_file', input: { path: 'a.txt' }, input_status: 'available' }] } })
  store.observe('run-1', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'hello', content_status: 'available' }] } })
  store.observe('run-1', { type: 'result', subtype: 'success', is_error: false, result: '完成' })
  store.finish('run-1', { ok: true, stopReason: 'completed', text: '完成' })

  const second = store.createRun({ id: 'run-2', label: '运行测试', cwd: '/work/b', prompt: '跑测试', startedAt: 2000 })
  store.observe('run-2', { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: '处理中' }] } })
  return { store, first, second }
}

test('GET /runs：按开始时间倒序返回摘要，支持 label/cwd/promptHash/status/limit 过滤', async () => {
  const { store } = seedStore()
  const handler = createRoutesHandler(() => ({}), { traceStore: store })

  const all = await invoke(handler)
  assert.equal(all.status, 200)
  assert.equal(all.data.ok, true)
  assert.deepEqual(all.data.runs.map(run => run.id), ['run-2', 'run-1'])
  assert.equal(all.data.runs[1].toolCount, 1)
  assert.equal(all.data.runs[1].promptHash, fnv1aHash('帮我读文件'))
  assert.equal(all.data.runs[0].events, undefined, '摘要不应包含完整事件列表')
  assert.match(all.headers['Content-Type'], /application\/json/)

  const byLabel = await invoke(handler, { url: `${ROUTE_PREFIX}/runs?label=${encodeURIComponent('读取文件')}` })
  assert.deepEqual(byLabel.data.runs.map(run => run.id), ['run-1'])

  const byCwd = await invoke(handler, { url: `${ROUTE_PREFIX}/runs?cwd=${encodeURIComponent('/work/b')}` })
  assert.deepEqual(byCwd.data.runs.map(run => run.id), ['run-2'])

  const byHash = await invoke(handler, { url: `${ROUTE_PREFIX}/runs?promptHash=${fnv1aHash('帮我读文件')}` })
  assert.deepEqual(byHash.data.runs.map(run => run.id), ['run-1'])

  const byStatus = await invoke(handler, { url: `${ROUTE_PREFIX}/runs?status=running` })
  assert.deepEqual(byStatus.data.runs.map(run => run.id), ['run-2'])

  const limited = await invoke(handler, { url: `${ROUTE_PREFIX}/runs?limit=1` })
  assert.deepEqual(limited.data.runs.map(run => run.id), ['run-2'])
})

test('GET /runs/:id：返回完整调用链，不存在返回 404，非法方法返回 405', async () => {
  const { store } = seedStore()
  const handler = createRoutesHandler(() => ({}), { traceStore: store })

  const detail = await invoke(handler, { url: `${ROUTE_PREFIX}/runs/run-1` })
  assert.equal(detail.status, 200)
  assert.equal(detail.data.ok, true)
  assert.equal(detail.data.run.id, 'run-1')
  assert.equal(detail.data.run.events.length, 1)
  assert.equal(detail.data.run.events[0].name, 'read_file')
  assert.equal(detail.data.run.events[0].result.text, 'hello')

  const missing = await invoke(handler, { url: `${ROUTE_PREFIX}/runs/does-not-exist` })
  assert.equal(missing.status, 404)
  assert.equal(missing.data.ok, false)
  assert.match(missing.data.error, /未找到/)

  const post = await invoke(handler, { method: 'POST', url: `${ROUTE_PREFIX}/runs` })
  assert.equal(post.status, 405)
  const postDetail = await invoke(handler, { method: 'POST', url: `${ROUTE_PREFIX}/runs/run-1` })
  assert.equal(postDetail.status, 405)
})

test('没有 traceStore 时 /runs 返回空列表而不是报错', async () => {
  const handler = createRoutesHandler(() => ({}))
  const result = await invoke(handler)
  assert.equal(result.status, 200)
  assert.deepEqual(result.data, { ok: true, runs: [] })
  const detail = await invoke(handler, { url: `${ROUTE_PREFIX}/runs/anything` })
  assert.equal(detail.status, 404)
})

test('apply 接线：同一次运行可通过注册的 webServer 路由查询到调用链', async () => {
  const registeredRoutes = []
  let provider
  const ctx = {
    subagents: {
      registerProvider(candidate) {
        provider = candidate
        return () => {}
      },
    },
    on() {},
    inject(deps, callback) {
      if (deps.includes('webServer')) {
        callback({
          webServer: { register: route => { registeredRoutes.push(route); return () => {} } },
          effect(fn) { return fn() },
        })
      } else if (deps.includes('settings')) {
        callback({ settings: undefined, effect: () => {} })
      }
    },
  }

  const previousMode = process.env.FAKE_DOUBAO_MODE
  process.env.FAKE_DOUBAO_MODE = 'stream-tools'
  try {
    apply(ctx, { cliPath: fakeCli })
    assert.equal(registeredRoutes.length, 1)
    const handler = registeredRoutes[0].handler

    const run = await provider.start({
      cwd: process.cwd(),
      label: '端到端任务',
      prompt: [{ type: 'text', text: '端到端提示词' }],
      parent: { session: { id: 'session-xyz' } },
    })
    const result = await run.result
    assert.equal(result.stopReason, 'completed')

    const list = await invoke(handler, {
      url: `${ROUTE_PREFIX}/runs?label=${encodeURIComponent('端到端任务')}&cwd=${encodeURIComponent(process.cwd())}&promptHash=${fnv1aHash('端到端提示词')}`,
    })
    assert.equal(list.status, 200)
    assert.equal(list.data.runs.length, 1)
    assert.equal(list.data.runs[0].id, run.id)
    assert.equal(list.data.runs[0].status, 'completed')
    assert.equal(list.data.runs[0].toolCount, 2)
    assert.equal(list.data.runs[0].parentSessionId, 'session-xyz')

    const detail = await invoke(handler, { url: `${ROUTE_PREFIX}/runs/${run.id}` })
    assert.equal(detail.status, 200)
    assert.deepEqual(detail.data.run.events.map(event => event.name).filter(Boolean), ['read_file', 'bash'])
    await run.dispose()
  } finally {
    if (previousMode === undefined) delete process.env.FAKE_DOUBAO_MODE
    else process.env.FAKE_DOUBAO_MODE = previousMode
  }
})