/**
 * Host HTTP 路由：设置页模型列表。
 *
 * GET /plugin/dsh-subagent-doubao/models
 *   每次请求都按当前配置实时执行 `doubao model list --json`（不缓存旧 cliPath），
 *   返回 `{ ok, models, error }`。沿用 webServer 默认鉴权，不绕过 auth。
 *
 * 调用记录不再走插件自定义路由：每次运行都会记录成真实 one-shot 子会话，
 * 在 DSH 会话面板「子智能体」分栏点击查看。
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
 * 创建路由 handler：只分发 /models。
 * @param {() => import('./config.js').DEFAULT_CONFIG} getConfig
 *   每次请求调用的活配置读取函数（内部做 normalizeConfig，兼容 volatile 活引用与热更新）。
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createRoutesHandler(getConfig) {
  return async function routesHandler(req, res) {
    let url
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      sendJson(res, 400, { ok: false, error: '无效的请求地址' })
      return
    }
    const pathname = url.pathname.replace(/\/+$/, '') || ROUTE_PREFIX

    try {
      if (pathname === `${ROUTE_PREFIX}/models`) {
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
        return
      }

      sendJson(res, 404, { ok: false, error: '未知路由' })
    } catch (error) {
      // 任何意外都返回 JSON，避免请求挂起或让 webServer 打出未处理异常。
      try {
        sendJson(res, 500, {
          ok: false,
          error: `路由请求处理失败：${errorMessage(error)}`,
        })
      } catch {
        // 响应已无法写出时忽略。
      }
    }
  }
}

/**
 * 兼容旧导出：仅处理模型列表路由的 handler。
 * @param {() => import('./config.js').DEFAULT_CONFIG} getConfig
 */
export function createModelsRouteHandler(getConfig) {
  return createRoutesHandler(getConfig)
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
  const handler = createRoutesHandler(getConfig)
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