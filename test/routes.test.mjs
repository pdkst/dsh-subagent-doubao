/**
 * 单元测试：Host 路由（仅 /models）与 apply 的 webServer 接线。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  apply,
  createRoutesHandler,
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

async function invoke(handler, { method = 'GET', url = `${ROUTE_PREFIX}/models` } = {}) {
  const res = mockResponse()
  await handler({ method, url }, res)
  return { status: res.statusCode, headers: res.headers, data: res.json() }
}

test('GET /models 返回模型目录，非 GET 返回 405', async () => {
  const handler = createRoutesHandler(() => ({ cliPath: fakeCli }))
  const result = await invoke(handler)
  assert.equal(result.status, 200)
  assert.equal(result.data.ok, true)
  assert.deepEqual(result.data.models.map(model => model.id), ['9', 'seed-2-2-preview', 'seed-lite'])
  assert.match(result.headers['Content-Type'], /application\/json/)

  const post = await invoke(handler, { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(post.data.ok, false)
})

test('未知路由（含已移除的 /runs）返回 404 JSON', async () => {
  const handler = createRoutesHandler(() => ({ cliPath: fakeCli }))
  const runs = await invoke(handler, { url: `${ROUTE_PREFIX}/runs` })
  assert.equal(runs.status, 404)
  assert.equal(runs.data.ok, false)
  const other = await invoke(handler, { url: '/anything/else' })
  assert.equal(other.status, 404)
})

test('配置读取抛错时 /models 返回 500 JSON', async () => {
  const handler = createRoutesHandler(() => { throw new Error('配置损坏') })
  const result = await invoke(handler)
  assert.equal(result.status, 500)
  assert.equal(result.data.ok, false)
  assert.match(result.data.error, /配置损坏/)
})

test('apply 在 webServer 上注册 /plugin/dsh-subagent-doubao 前缀路由，且不再注册 runs 路由', () => {
  const registeredRoutes = []
  const ctx = {
    logger: { warn() {} },
    subagents: {
      registerProvider() { return () => {} },
      get maxActiveSubagents() { return 4 },
    },
    on() {},
    inject(deps, callback) {
      if (deps.includes('webServer')) {
        callback({
          webServer: { register: route => { registeredRoutes.push(route); return () => {} } },
          effect(fn) { return fn() },
        })
      } else if (deps.includes('tools')) {
        const definitions = []
        callback({
          tools: { register(definition) { definitions.push(definition); return () => {} } },
          effect(fn) { return fn() },
        })
        ctx.tools = definitions
      } else if (deps.includes('settings')) {
        callback({ settings: undefined, effect: () => {} })
      }
    },
  }
  apply(ctx, { cliPath: fakeCli })
  assert.equal(registeredRoutes.length, 1)
  assert.equal(registeredRoutes[0].path, ROUTE_PREFIX)
  assert.equal(registeredRoutes[0].kind, 'prefix')
  assert.equal(typeof registeredRoutes[0].handler, 'function')
  assert.equal(ctx.tools.length, 1)
  assert.equal(ctx.tools[0].name, 'subagent_doubao')
})