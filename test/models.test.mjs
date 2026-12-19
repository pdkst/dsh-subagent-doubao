/**
 * 单元测试：模型列表解析、fetchDoubaoModels 对假 CLI 的成功/失败/超时处理，
 * 以及 webServer 路由 handler 与 apply 注册（含配置热更新读取）。
 * 不访问网络、不使用真实 ~/.dsh profile。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  apply,
  createModelsRouteHandler,
  fetchDoubaoModels,
  findResultEvent,
  parseModelList,
  ROUTE_PREFIX,
} from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fakeCli = path.join(here, 'fake-doubao.mjs')
chmodSync(fakeCli, 0o755)

function envFor(modelMode, options = {}) {
  return {
    ...options,
    env: {
      ...process.env,
      ...(modelMode ? { FAKE_DOUBAO_MODEL_MODE: modelMode } : {}),
      ...(options.env ?? {}),
    },
  }
}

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

async function invokeHandler(handler, { method = 'GET', url = `${ROUTE_PREFIX}/models` } = {}) {
  const req = { method, url }
  const res = mockResponse()
  await handler(req, res)
  return { status: res.statusCode, headers: res.headers, data: res.json() }
}

test('parseModelList：过滤无效项、name 回退 id、efforts/defaultEffort 规范化', () => {
  const payload = {
    result: {
      models: [
        null,
        { id: '   ', name: '空白 id' },
        { id: 42, name: '数字 id' },
        { id: 'm1' },
        {
          id: 'm2',
          name: ' M2 ',
          is_default: 1,
          efforts: ['low', ' ', 3, 'high'],
          default_effort: 'high',
        },
        {
          id: 'm3',
          efforts: ['low'],
          default_effort: 'max', // 不在 efforts 中，应丢弃
        },
      ],
    },
  }
  const models = parseModelList(payload)
  assert.deepEqual(models, [
    { id: 'm1', name: 'm1', isDefault: false, efforts: [], defaultEffort: undefined },
    { id: 'm2', name: 'M2', isDefault: false, efforts: ['low', 'high'], defaultEffort: 'high' },
    { id: 'm3', name: 'm3', isDefault: false, efforts: ['low'], defaultEffort: undefined },
  ])
  // is_default 必须严格等于 true。
  assert.equal(parseModelList({ result: { models: [{ id: 'a', is_default: true }] } })[0].isDefault, true)
  // 兼容 payload.models 顶层位置。
  assert.deepEqual(
    parseModelList({ models: [{ id: 'top', name: 'Top' }] }).map(m => m.id),
    ['top'],
  )
  assert.deepEqual(parseModelList(undefined), [])
})

test('findResultEvent：跳过日志行并取最后一个 result 事件', () => {
  const text = [
    'some preamble',
    JSON.stringify({ type: 'result', is_error: false, result: { models: [{ id: 'first' }] } }),
    JSON.stringify({ type: 'log', message: 'middle' }),
    JSON.stringify({ type: 'result', is_error: true, errors: ['last'] }),
  ].join('\n')
  const event = findResultEvent(text)
  assert.equal(event.is_error, true)
  assert.deepEqual(event.errors, ['last'])
  assert.equal(findResultEvent('no json\n{"type":"other"}'), undefined)
})

test('fetchDoubaoModels：从假 CLI 成功解析模型目录', async () => {
  const { models, error } = await fetchDoubaoModels({ cliPath: fakeCli }, envFor())
  assert.equal(error, '')
  assert.ok(models.length >= 2)
  const ids = models.map(m => m.id)
  assert.ok(ids.includes('seed-2-2-preview'))
  assert.ok(ids.includes('9'))
  const auto = models.find(m => m.id === '9')
  assert.equal(auto.name, 'Auto')
  assert.equal(auto.isDefault, true)
  assert.deepEqual(auto.efforts, ['low', 'medium', 'high'])
  assert.equal(auto.defaultEffort, 'medium')
  const seed = models.find(m => m.id === 'seed-2-2-preview')
  assert.equal(seed.defaultEffort, 'high')
})

test('fetchDoubaoModels：is_error + errors 返回可读错误', async () => {
  const { models, error } = await fetchDoubaoModels(fakeCli, envFor('models-error'))
  assert.deepEqual(models, [])
  assert.match(error, /模型服务暂时不可用/)
})

test('fetchDoubaoModels：空模型列表返回明确错误', async () => {
  const { models, error } = await fetchDoubaoModels(fakeCli, envFor('models-empty'))
  assert.deepEqual(models, [])
  assert.match(error, /空的模型列表/)
})

test('fetchDoubaoModels：非零退出且无 result 时带 stderr 摘要', async () => {
  const { models, error } = await fetchDoubaoModels(fakeCli, envFor('models-exit-1'))
  assert.deepEqual(models, [])
  assert.match(error, /exit=1/)
  assert.match(error, /model list boom/)
})

test('fetchDoubaoModels：无法解析的输出返回诊断', async () => {
  const { models, error } = await fetchDoubaoModels(fakeCli, envFor('garbage'))
  assert.deepEqual(models, [])
  assert.match(error, /异常退出|未解析|model list garbage/)
})

test('fetchDoubaoModels：超时终止进程并返回超时错误', async () => {
  const started = Date.now()
  const { models, error } = await fetchDoubaoModels(
    fakeCli,
    envFor('sleep', { timeoutMs: 400 }),
  )
  const elapsed = Date.now() - started
  assert.deepEqual(models, [])
  assert.match(error, /超时/)
  // SIGTERM 后应很快结束；兜底定时器是最后手段，这里远小于兜底 3.5s。
  assert.ok(elapsed < 3000, `耗时过长：${elapsed}ms`)
})

test('fetchDoubaoModels：CLI 不存在时给出安装/路径提示', async () => {
  const { models, error } = await fetchDoubaoModels(
    { cliPath: '/definitely/not/a/doubao-cli-models' },
    {},
  )
  assert.deepEqual(models, [])
  assert.match(error, /找不到豆包 CLI/)
  assert.match(error, /cliPath/)
})

test('路由 GET /models 成功返回 {ok:true,models}', async () => {
  const handler = createModelsRouteHandler(() => ({ cliPath: fakeCli }))
  const { status, data, headers } = await invokeHandler(handler)
  assert.equal(status, 200)
  assert.match(headers['Content-Type'], /application\/json/)
  assert.equal(headers['Cache-Control'], 'no-store')
  assert.equal(data.ok, true)
  assert.ok(Array.isArray(data.models))
  assert.ok(data.models.some(m => m.id === 'seed-2-2-preview'))
  assert.equal(data.error, '')
})

test('路由 GET /models 失败返回 502 与 {ok:false,error}', async () => {
  const handler = createModelsRouteHandler(() => ({ cliPath: '/definitely/not/a/doubao-cli-models' }))
  const { status, data } = await invokeHandler(handler)
  assert.equal(status, 502)
  assert.equal(data.ok, false)
  assert.deepEqual(data.models, [])
  assert.match(data.error, /找不到豆包 CLI/)
})

test('路由拒绝非 GET 与未知路径', async () => {
  const handler = createModelsRouteHandler(() => ({ cliPath: fakeCli }))
  const post = await invokeHandler(handler, { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(post.data.ok, false)
  const notFound = await invokeHandler(handler, { url: `${ROUTE_PREFIX}/nope` })
  assert.equal(notFound.status, 404)
  assert.equal(notFound.data.ok, false)
})

test('配置读取抛错时路由返回 500 JSON 而不是挂起', async () => {
  const handler = createModelsRouteHandler(() => {
    throw new Error('bad volatile config')
  })
  const { status, data } = await invokeHandler(handler)
  assert.equal(status, 500)
  assert.equal(data.ok, false)
  assert.match(data.error, /bad volatile config/)
})

test('apply 通过可选 webServer 注册前缀路由，且每次请求读取最新配置', async () => {
  const registered = []
  const rawConfig = { cliPath: fakeCli }
  const ctx = {
    subagents: { registerProvider: () => () => {} },
    on() {},
    inject(deps, callback) {
      if (deps.includes('webServer')) {
        callback({
          webServer: { register: route => { registered.push(route); return () => {} } },
          effect(fn) { return fn() },
        })
      } else if (deps.includes('settings')) {
        callback({ settings: undefined, effect: () => {} })
      }
    },
  }

  apply(ctx, rawConfig)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].kind, 'prefix')
  assert.equal(registered[0].path, ROUTE_PREFIX)
  assert.equal(typeof registered[0].handler, 'function')

  const ok = await invokeHandler(registered[0].handler)
  assert.equal(ok.status, 200)
  assert.ok(ok.data.models.some(m => m.id === 'seed-2-2-preview'))

  // 模拟 volatile-update 后 cliPath 热更新：同一 rawConfig 被原地更新，
  // 路由不应缓存旧路径。
  rawConfig.cliPath = '/definitely/not/a/doubao-cli-after-update'
  const failed = await invokeHandler(registered[0].handler)
  assert.equal(failed.status, 502)
  assert.match(failed.data.error, /找不到豆包 CLI/)
})

test('没有 webServer / inject 的最小 ctx 下 apply 仍正常注册 provider', () => {
  let registered = 0
  const ctx = {
    subagents: { registerProvider: () => { registered += 1; return () => {} } },
  }
  assert.doesNotThrow(() => apply(ctx, { cliPath: fakeCli }))
  assert.equal(registered, 1)
})
