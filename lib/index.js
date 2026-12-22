/**
 * dsh-subagent-doubao Host 插件入口：注册名为 doubao 的外部子智能体 provider，
 * 并直接注册模型工具 `subagent_doubao`（见 tool.js）。
 *
 * 每次运行会被旁路记录成真实 one-shot 子会话（见 transcript.js），
 * 在 DSH 会话面板「子智能体」分栏里表现为可点击的标准子智能体条目。
 *
 * 配置 schema 通过导出的 schemastery `Config` 暴露给 DSH 设置服务（顶层字段均为
 * volatile）。设置页保存后宿主会发 `loader/volatile-update`，这里重新创建并注册
 * provider 让新配置即时生效。
 */

import { Config, normalizeConfig } from './config.js'
import { createDoubaoProvider } from './provider.js'
import { registerModelsRoute } from './routes.js'
import { createDoubaoSubagentTool, TOOL_NAME } from './tool.js'

export const name = 'subagent-doubao'
export const inject = ['subagents']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [rawConfig]
 */
export function apply(ctx, rawConfig = {}) {
  let currentConfig = normalizeConfig(rawConfig)
  // 每次运行从 provider 传回工具：runId → 真实 one-shot 子会话 id/创建时间。
  // 热更新 provider 时复用同一份登记表。
  const recordings = new Map()
  const warn = message => ctx.logger?.warn?.(`[subagent-doubao] ${message}`)
  const onSessionStatus = (sessionId, running) => {
    try {
      if (typeof ctx.emit === 'function') ctx.emit('api-session/status', sessionId, running)
    } catch {
      // 状态推送失败不影响子智能体执行。
    }
  }

  let provider = createDoubaoProvider(currentConfig, { recordings, onSessionStatus })
  let handle = ctx.subagents.registerProvider(provider)

  // 设置页写入的是 volatile 字段：宿主只发事件而不重载插件，由这里热更新 provider。
  if (typeof ctx.on === 'function') {
    ctx.on('loader/volatile-update', () => {
      try {
        const nextConfig = normalizeConfig(rawConfig)
        const nextProvider = createDoubaoProvider(nextConfig, { recordings, onSessionStatus })
        if (typeof handle === 'function') handle()
        try {
          handle = ctx.subagents.registerProvider(nextProvider)
          provider = nextProvider
          currentConfig = nextConfig
        } catch (error) {
          // 注册失败时恢复旧 provider，避免子智能体完全不可用。
          handle = ctx.subagents.registerProvider(provider)
          throw error
        }
      } catch (error) {
        warn(`应用配置更新失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  // tools 是可选服务：自己注册 subagent_doubao（不再依赖 dsh-tool-subagent 行）。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], (tctx) => {
      const tools = tctx.tools
      if (tools === undefined || typeof tools.register !== 'function') return
      try {
        const definition = createDoubaoSubagentTool({
          ctx,
          subagents: ctx.subagents,
          getConfig: () => currentConfig,
          getMaxActiveSubagents: () => {
            try {
              return ctx.subagents?.maxActiveSubagents
            } catch {
              return undefined
            }
          },
          recordings,
          warn,
        })
        tctx.effect(() => tools.register(definition))
      } catch (error) {
        warn(`注册 ${TOOL_NAME} 工具失败：${error instanceof Error ? error.message : String(error)}`)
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
        warn(`settings.configure 失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  // webServer 是可选服务：注册设置页模型下拉使用的 GET /models 路由。
  // 每次请求都从 rawConfig 重新归一化（兼容 volatile 活引用与保存后的热更新），
  // 不缓存旧 cliPath；webServer 不存在或注册失败都不影响 provider 主功能。
  registerModelsRoute(
    ctx,
    () => normalizeConfig(rawConfig),
    warn,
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
  drainJsonObjects,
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
  openSubagentTranscript,
} from './transcript.js'
export {
  buildSettlementMessage,
  createDoubaoSubagentTool,
  createToolGuidance,
  TOOL_NAME,
  TOOL_OUTPUT_SCHEMA,
  TOOL_PARAMETERS,
} from './tool.js'