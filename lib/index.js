/**
 * dsh-subagent-doubao Host 插件入口：注册名为 doubao 的外部子智能体 provider。
 * 模型侧的 `subagent_doubao` 工具由同 bundle 的 dsh-tool-subagent 行暴露。
 *
 * 配置 schema 通过导出的 schemastery `Config` 暴露给 DSH 设置服务（顶层字段均为
 * volatile）。设置页保存后宿主会发 `loader/volatile-update`，这里重新创建并注册
 * provider 让新配置即时生效。
 */

import { Config, normalizeConfig } from './config.js'
import { createDoubaoProvider } from './provider.js'
import { registerModelsRoute } from './routes.js'
import { createTraceStore } from './trace.js'

export const name = 'subagent-doubao'
export const inject = ['subagents']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [rawConfig]
 */
export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)
  // 调用链存储：provider 写入、HTTP 路由读取；热更新 provider 时复用同一份存储。
  const traceStore = createTraceStore()
  let provider = createDoubaoProvider(config, { traceStore })
  let handle = ctx.subagents.registerProvider(provider)

  // 设置页写入的是 volatile 字段：宿主只发事件而不重载插件，由这里热更新 provider。
  if (typeof ctx.on === 'function') {
    ctx.on('loader/volatile-update', () => {
      try {
        const nextConfig = normalizeConfig(rawConfig)
        const nextProvider = createDoubaoProvider(nextConfig, { traceStore })
        if (typeof handle === 'function') handle()
        try {
          handle = ctx.subagents.registerProvider(nextProvider)
          provider = nextProvider
        } catch (error) {
          // 注册失败时恢复旧 provider，避免子智能体完全不可用。
          handle = ctx.subagents.registerProvider(provider)
          throw error
        }
      } catch (error) {
        ctx.logger?.warn?.(`[subagent-doubao] 应用配置更新失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  // settings 是可选服务：显式声明不启用宿主的自动设置页（本插件自带 lib/client.js 设置页），
  // 仅保留设置命名空间；没有 settings 服务时插件照常工作。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['settings'], (sctx) => {
      const settings = sctx.settings
      if (settings === undefined || typeof settings.configure !== 'function') return
      try {
        sctx.effect(() => settings.configure({ auto: false }, ctx.fiber))
      } catch (error) {
        ctx.logger?.warn?.(`[subagent-doubao] settings.configure 失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  // webServer 是可选服务：注册设置页模型下拉使用的 GET /models 路由。
  // 每次请求都从 rawConfig 重新归一化（兼容 volatile 活引用与保存后的热更新），
  // 不缓存旧 cliPath；webServer 不存在或注册失败都不影响 provider 主功能。
  registerModelsRoute(
    ctx,
    () => normalizeConfig(rawConfig),
    message => ctx.logger?.warn?.(`[subagent-doubao] ${message}`),
    { traceStore },
  )
}

export { Config } from './config.js'
export {
  CONFIG_LIMITS,
  DEFAULT_CONFIG,
  EFFORT_IDS,
  EFFORT_OPTIONS,
  PERMISSION_MODES,
  SETTINGS_NAMESPACE_FALLBACK,
  normalizeConfig,
  settingsNamespaceOf,
} from './config.js'
export {
  buildDoubaoArgs,
  MAX_PROMPT_CODEPOINTS,
  parseDoubaoOutput,
  resolveCliPath,
  startDoubaoTask,
  truncateDiagnostic,
} from './cli.js'
export {
  createDoubaoProvider,
  NO_START_CAPABILITIES,
  promptToText,
} from './provider.js'
export {
  fetchDoubaoModels,
  findResultEvent,
  parseModelList,
  MODEL_LIST_TIMEOUT_MS,
} from './models.js'
export {
  createModelsRouteHandler,
  createRoutesHandler,
  registerModelsRoute,
  ROUTE_PREFIX,
} from './routes.js'
export {
  applyTraceEvent,
  createTraceStore,
  drainJsonObjects,
  flattenTraceContent,
  fnv1aHash,
  MAX_PROMPT_PREVIEW_CHARS,
  MAX_TRACE_EVENTS,
  MAX_TRACE_FIELD_CHARS,
  MAX_TRACE_RUNS,
  truncateTraceText,
} from './trace.js'