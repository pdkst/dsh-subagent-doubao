/**
 * 豆包 CLI 外部 SubagentProvider。
 *
 * 这里刻意不声明 continuable：豆包 CLI 是一次性外部执行（类似 Codex / Claude
 * Code 后端），由 DSH SubagentManager 负责命名、准入、结果通知和清理。
 */

import { randomUUID } from 'node:crypto'
import {
  buildDoubaoArgs,
  MAX_PROMPT_CODEPOINTS,
  resolveCliPath,
  startDoubaoTask,
  truncateDiagnostic,
} from './cli.js'
import { normalizeConfig } from './config.js'
import { createTraceStore } from './trace.js'

export const NO_START_CAPABILITIES = Object.freeze({
  agentOptions: false,
  agentPreset: false,
  outputSchema: false,
  depthLimit: false,
})

/**
 * 把 DSH 的 ContentBlock[] 任务转成给 CLI 的纯文本提示词。
 * @param {readonly unknown[]} blocks
 * @returns {string}
 */
export function promptToText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .map(block => {
      if (typeof block === 'string') return block
      if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
        return block.text
      }
      try {
        return JSON.stringify(block)
      } catch {
        return ''
      }
    })
    .filter(part => typeof part === 'string' && part !== '')
    .join('\n\n')
}

function toSubagentResult(outcome) {
  const output = outcome.text === '' ? [] : [{ type: 'text', text: outcome.text }]
  if (outcome.stopReason === 'completed') {
    return { output, stopReason: 'completed' }
  }
  const diagnostic = outcome.diagnostic === undefined
    ? undefined
    : truncateDiagnostic(outcome.diagnostic)
  return {
    output,
    stopReason: outcome.stopReason === 'aborted' ? 'aborted' : 'error',
    ...diagnostic === undefined ? {} : { diagnostic },
  }
}

/**
 * 创建一个可注册到 ctx.subagents 的 provider。
 * @param {Record<string, unknown>} [rawConfig]
 * @param {{ env?: NodeJS.ProcessEnv, traceStore?: ReturnType<typeof createTraceStore> }} [options]
 */
export function createDoubaoProvider(rawConfig, options = {}) {
  const config = normalizeConfig(rawConfig)
  const cliPath = resolveCliPath(config.cliPath)
  const env = options.env ?? process.env
  const traceStore = options.traceStore ?? createTraceStore()

  return {
    name: config.providerName,
    capabilities: NO_START_CAPABILITIES,
    inheritsParentContext: false,
    traceStore,

    async start(request) {
      if (!request || typeof request !== 'object') {
        throw new TypeError('subagent-doubao: start request 必须是对象')
      }
      if (request.signal?.aborted) {
        throw new Error('豆包子智能体启动前已被取消')
      }
      const cwd = request.cwd
      if (typeof cwd !== 'string' || cwd === '') {
        throw new Error('豆包子智能体缺少工作目录')
      }
      const prompt = promptToText(request.prompt)
      if (prompt.trim() === '') {
        throw new Error('豆包子智能体需要非空任务提示词')
      }
      const codePoints = [...prompt].length
      if (codePoints > MAX_PROMPT_CODEPOINTS) {
        throw new Error(
          `豆包子智能体提示词过长：${codePoints} 个 Unicode 码点，超过上限 ${MAX_PROMPT_CODEPOINTS}`,
        )
      }

      const args = buildDoubaoArgs(config, cwd)
      const runId = randomUUID()
      const parentSessionId = typeof request.parent?.session?.id === 'string'
        ? request.parent.session.id
        : typeof request.parent?.id === 'string' ? request.parent.id : ''
      traceStore.createRun({
        id: runId,
        parentSessionId,
        label: typeof request.label === 'string' ? request.label : '',
        cwd,
        model: config.model,
        effort: config.effort,
        prompt,
      })
      const task = startDoubaoTask({
        cliPath,
        args,
        cwd,
        prompt,
        timeoutMs: config.timeoutSeconds * 1000,
        signal: request.signal,
        env,
        onEvent: event => traceStore.observe(runId, event),
      })
      const result = task.result
        .then(outcome => {
          traceStore.finish(runId, {
            ok: outcome.ok,
            stopReason: outcome.stopReason,
            text: outcome.text,
            diagnostic: outcome.diagnostic,
          })
          return toSubagentResult(outcome)
        })
        .catch(error => {
          const diagnostic = truncateDiagnostic(
            `豆包子智能体执行异常：${error instanceof Error ? error.message : String(error)}`,
          )
          traceStore.finish(runId, { ok: false, stopReason: 'error', diagnostic })
          return {
            output: [],
            stopReason: 'error',
            diagnostic,
          }
        })

      return {
        id: runId,
        result,
        dispose: task.dispose,
      }
    },
  }
}
