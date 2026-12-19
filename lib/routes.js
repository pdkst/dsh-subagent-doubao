/**
 * Host HTTP 路由：给设置页提供动态模型列表。
 *
 * GET /plugin/dsh-subagent-doubao/models
 *   每次请求都按当前配置实时执行 `doubao model list --json`（不缓存旧 cliPath），
 *   返回 `{ ok, models, error }`。沿用 webServer 默认鉴权，不绕过 auth。
 *
 * webServer 是可选服务：未注册时插件 provider 等其余功能不受影响。
 *
 * @module dsh-subagent-doubao/routes
 */

import { fetchDoubaoModels } from './models.js'

/** 路由前缀（与 Client 半区请求路径保持一致）。 */
export const ROUTE_PREFIX = '/plugin/dsh-subagent-doubao'

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(res, status, payload) {
  if (res.headersSent) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 创建路由 handler。
 * @param {() => import('./config.js').DEFAULT_CONFIG} getConfig
 *   每次请求调用的活配置读取函数（内部做 normalizeConfig，兼容 volatile 活引用与热更新）。
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createModelsRouteHandler(getConfig) {
  return async function modelsRouteHandler(req, res) {
    let pathname = ROUTE_PREFIX
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      pathname = url.pathname.replace(/\/+$/, '') || ROUTE_PREFIX

      if (pathname !== `${ROUTE_PREFIX}/models`) {
        sendJson(res, 404, { ok: false, models: [], error: '未知路由' })
        return
      }

      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, models: [], error: '仅支持 GET 请求' })
        return
      }

      let config
      try {
        config = typeof getConfig === 'function' ? getConfig() : undefined
      } catch (error) {
        sendJson(res, 500, {
          ok: false,
          models: [],
          error: `当前插件配置无效，无法读取模型列表：${errorMessage(error)}`,
        })
        return
      }

      const result = await fetchDoubaoModels(config ?? {})
      sendJson(res, result.error === '' ? 200 : 502, {
        ok: result.error === '',
        models: result.models,
        error: result.error,
      })
    } catch (error) {
      // 任何意外都返回 JSON，避免请求挂起或让 webServer 打出未处理异常。
      try {
        sendJson(res, 500, {
          ok: false,
          models: [],
          error: `模型列表请求处理失败：${errorMessage(error)}`,
        })
      } catch {
        // 响应已无法写出时忽略。
      }
    }
  }
}

/**
 * 在可选 webServer 服务上注册路由，兼容 ctx.inject 与 ctx.get 两种获取方式。
 * 返回注册句柄（通常由 cordis effect 自动回收）；webServer 不存在时返回 undefined。
 *
 * @param {any} ctx 插件上下文。
 * @param {() => unknown} getConfig 活配置读取函数。
 * @param {(message: string) => void} [warn] 可选日志。
 * @returns {unknown}
 */
export function registerModelsRoute(ctx, getConfig, warn) {
  const handler = createModelsRouteHandler(getConfig)
  const register = (webServer) => {
    if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') {
      return undefined
    }
    return webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler })
  }

  try {
    if (typeof ctx?.inject === 'function') {
      ctx.inject(['webServer'], (sub) => {
        try {
          sub.effect(() => register(sub.webServer))
        } catch (error) {
          warn?.(`webServer 路由注册失败：${errorMessage(error)}`)
        }
      })
      return undefined
    }
    if (typeof ctx?.get === 'function') {
      let webServer
      try {
        webServer = ctx.get('webServer')
      } catch {
        webServer = undefined
      }
      if (webServer !== undefined) {
        if (typeof ctx.effect === 'function') {
          let handle
          ctx.effect(() => {
            handle = register(webServer)
            return () => {
              if (typeof handle === 'function') {
                try { handle() } catch { /* 忽略注销失败 */ }
              }
            }
          })
          return handle
        }
        return register(webServer)
      }
    }
  } catch (error) {
    warn?.(`webServer 路由注册失败：${errorMessage(error)}`)
  }
  return undefined
}
