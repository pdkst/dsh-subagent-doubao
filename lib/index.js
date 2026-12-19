/**
 * dsh-subagent-doubao Host 插件入口：注册名为 doubao 的外部子智能体 provider。
 * 模型侧的 `subagent_doubao` 工具由同 bundle 的 dsh-tool-subagent 行暴露。
 */

import { normalizeConfig } from './config.js'
import { createDoubaoProvider } from './provider.js'

export const name = 'subagent-doubao'
export const inject = ['subagents']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [rawConfig]
 */
export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)
  const provider = createDoubaoProvider(config)
  ctx.subagents.registerProvider(provider)
}

export {
  DEFAULT_CONFIG,
  EFFORT_IDS,
  PERMISSION_MODES,
  normalizeConfig,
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
