/**
 * 豆包 CLI 外部 SubagentProvider。
 *
 * 这里刻意不声明 continuable：豆包 CLI 是一次性外部执行（类似 Codex / Claude
 * Code 后端），由 DSH SubagentManager 负责准入、容量、结果交付与清理。
 * 每次运行还会旁路记录成一个真实 one-shot 子会话（见 transcript.js），
 * 供会话面板「子智能体」分栏点击查看调用过程。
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
import { openSubagentTranscript } from './transcript.js'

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
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   recordings?: Map<string, { sessionId: string, createdAt: number }>,
 *   onSessionStatus?: (sessionId: string, running: boolean) => void,
 * }} [options]
 */
export function createDoubaoProvider(rawConfig, options = {}) {
  const config = normalizeConfig(rawConfig)
  const cliPath = resolveCliPath(config.cliPath)
  const env = options.env ?? process.env
  const recordings = options.recordings instanceof Map ? options.recordings : new Map()
  const onSessionStatus = typeof options.onSessionStatus === 'function' ? options.onSessionStatus : undefined

  return {
    name: config.providerName,
    capabilities: NO_START_CAPABILITIES,
    inheritsParentContext: false,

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

      let transcript = null
      try {
        transcript = await openSubagentTranscript({
          parent: request.parent,
          prompt,
          label: typeof request.label === 'string' ? request.label : '',
          providerName: config.providerName,
          model: config.model,
        })
      } catch {
        transcript = null
      }
      if (transcript !== null) {
        // 工具调用在 startActivation 返回后凭 runId 取回子会话 id 写 catalog。
        recordings.set(runId, {
          sessionId: transcript.sessionId,
          createdAt: transcript.createdAt,
        })
        try {
          onSessionStatus?.(transcript.sessionId, true)
        } catch {
          // 状态通知失败不影响任务。
        }
      }

      const task = startDoubaoTask({
        cliPath,
        args,
        cwd,
        prompt,
        timeoutMs: config.timeoutSeconds * 1000,
        signal: request.signal,
        env,
        onEvent: event => {
          try {
            transcript?.observe(event)
          } catch {
            // 记录失败不影响豆包任务本身。
          }
        },
      })

      const finalize = async outcome => {
        if (transcript !== null) {
          try {
            await transcript.finish(outcome)
          } catch {
            // 收尾失败不影响任务结果。
          }
          try {
            onSessionStatus?.(transcript.sessionId, false)
          } catch {
            // 忽略状态通知失败。
          }
        }
        return toSubagentResult(outcome)
      }

      const result = task.result
        .then(outcome => finalize(outcome))
        .catch(error => {
          const diagnostic = truncateDiagnostic(
            `豆包子智能体执行异常：${error instanceof Error ? error.message : String(error)}`,
          )
          return finalize({ ok: false, text: '', stopReason: 'error', diagnostic })
        })
        .finally(() => {
          // 工具通常会在 startActivation 返回后立刻消费；这里兜底清理未被消费的登记。
          const timer = setTimeout(() => { recordings.delete(runId) }, 60_000)
          timer.unref?.()
        })

      return {
        id: runId,
        result,
        dispose: task.dispose,
      }
    },
  }
}