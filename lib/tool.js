/**
 * 模型可见的 `subagent_doubao` 工具：由本插件直接注册（不再挂官方
 * dsh-tool-subagent 行）。
 *
 * 为什么不直接用官方工具：官方工具以 delivery='parent' 启动外部 provider，
 * SubagentManager 会向父会话写一条 `mode: 'external'` 的 v3 catalog 记录，
 * 而 DSH 客户端把 external 条目当作不可点击的叶子，无法打开调用记录。
 *
 * 这里改为：
 *   1. 以 delivery='caller' 启动豆包 provider（不写 external catalog，也
 *      不自动发结果通知，但仍受 SubagentManager 的容量、生命周期和清理管理）；
 *   2. 等 provider 把这次运行录成真实 one-shot 子会话后，向父会话写入
 *      `version: 1, mode: 'one-shot'` 的 catalog 记录——客户端会把它渲染成
 *      可点击的子智能体条目，点开即标准只读子会话；
 *   3. 自己向父会话投递与官方文案一致的 subagent-settled 通知。
 *
 * 工具 schema、描述与 guidance 对齐官方 dsh-tool-subagent（非继承上下文、
 * 不可续聊的外部一次性后端）。
 *
 * @module dsh-subagent-doubao/tool
 */

import { randomUUID } from 'node:crypto'
import { MAX_PROMPT_CODEPOINTS } from './cli.js'

export const TOOL_NAME = 'subagent_doubao'

const AGENT_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
const ROOT_AGENT_NAME = 'lead'
const SUMMARY_MAX_CHARS = 120

const TOOL_DESCRIPTION = 'Delegate a self-contained task to a subagent (a separate agent that works in its own context) '
  + 'to offload focused, independent work — research, a scoped '
  + 'implementation, an analysis — so it does not consume this conversation\'s context. The subagent '
  + 'returns its result, not its intermediate steps. This tool starts an independently managed subagent and '
  + 'immediately returns its name. If you are still online when it finishes, the runtime automatically delivers '
  + 'its completion notice. The notice includes the final answer unless the child sent you a message just before '
  + 'finishing. This backend does not accept follow-up messages.'

const PROMPT_DESCRIPTION = 'The complete, self-contained task for the subagent. It does not share this '
  + 'conversation\'s context, so include everything it needs.'

export const TOOL_PARAMETERS = Object.freeze({
  type: 'object',
  properties: {
    description: {
      type: 'string',
      description: 'A short (3-5 word) description of the delegated task, for display. '
        + "Use the language of the user's current request.",
    },
    name: {
      type: 'string',
      description: 'Optional short name for the subagent, unique among the subagents you create: lower-case letters, '
        + 'digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.',
    },
    prompt: {
      type: 'string',
      description: PROMPT_DESCRIPTION,
    },
  },
  required: ['description', 'prompt'],
})

export const TOOL_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', const: 'activation' },
    name: { type: 'string' },
  },
  required: ['kind', 'name'],
})

export function createToolGuidance(getMaxActiveSubagents) {
  return {
    section: 'tool:subagent',
    order: 'TOOL_SUBAGENT',
    retirement: 'The subagent delegation tools are no longer available. Their instructions no longer apply.',
    text: (available) => {
      let maxActive
      try {
        maxActive = typeof getMaxActiveSubagents === 'function' ? getMaxActiveSubagents() : undefined
      } catch {
        maxActive = undefined
      }
      const limit = typeof maxActive === 'number' && Number.isFinite(maxActive) ? String(maxActive) : 'configured'
      return `Start independent delegations with ${available.map(name => `\`${name}\``).join(' or ')} together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is ${limit}. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.`
    },
  }
}

function isAgentName(value) {
  return typeof value === 'string' && AGENT_NAME_PATTERN.test(value) && value !== ROOT_AGENT_NAME
}

function boundSummary(summary) {
  return summary.length <= SUMMARY_MAX_CHARS
    ? summary
    : `${summary.slice(0, SUMMARY_MAX_CHARS - 1)}…`
}

/**
 * 与官方 createSettlementMessage（continuable=false）一致的模型可见结算通知。
 * @param {{ childSessionId: string, childName: string, result: any }} input
 * @returns {{ id: string, role: 'user', content: any[], source: Record<string, unknown> }}
 */
export function buildSettlementMessage(input) {
  const { childSessionId, childName, result } = input
  const stopReason = typeof result?.stopReason === 'string' ? result.stopReason : 'error'
  const subject = `Background subagent ${childName}`
  let summary
  switch (stopReason) {
    case 'completed':
      summary = `${subject} finished. It cannot receive follow-up messages.`
      break
    case 'aborted':
      summary = `${subject} was stopped before it finished.`
      break
    case 'error':
      summary = `${subject} failed before it finished.`
      break
    default:
      summary = `${subject} ended abnormally (${String(stopReason)}) before it finished.`
      break
  }
  const closingText = Array.isArray(result?.output)
    ? result.output.flatMap(block =>
        block && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0
          ? [{ type: 'text', text: block.text }]
          : [])
    : []
  const content = [
    { type: 'text', text: summary },
    closingText.length === 0
      ? { type: 'text', text: 'It left no closing message.' }
      : { type: 'text', text: 'Its closing message:' },
    ...closingText,
  ]
  if (typeof result?.diagnostic === 'string' && result.diagnostic !== '') {
    content.push({ type: 'text', text: result.diagnostic })
  }
  return {
    id: randomUUID(),
    role: 'user',
    content,
    source: {
      kind: 'subagent-settled',
      form: 'notice',
      summary: boundSummary(summary),
      stopReason,
      senderSessionId: childSessionId,
    },
  }
}

function deliverSettlement({ ctx, parent, childSessionId, childName, result, warn }) {
  try {
    if (!parent || typeof parent !== 'object') return
    const agents = typeof ctx?.get === 'function' ? ctx.get('agents') : ctx?.agents
    if (agents && typeof agents.get === 'function' && agents.get(parent.id) !== parent) return
    const message = buildSettlementMessage({ childSessionId, childName, result })
    if (parent.status === 'idle' && typeof parent.followup === 'function') {
      parent.followup(message)
    } else if (typeof parent.steer === 'function') {
      parent.steer(message)
    } else if (typeof parent.followup === 'function') {
      parent.followup(message)
    }
  } catch (error) {
    warn(`向父会话投递豆包子智能体完成通知失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function sessionKeyOf(parent) {
  if (typeof parent?.session?.id === 'string' && parent.session.id !== '') return parent.session.id
  if (typeof parent?.id === 'string' && parent.id !== '') return parent.id
  return 'unknown'
}

async function readCatalogNames(parent) {
  const names = new Set()
  try {
    if (typeof parent?.session?.readEvents !== 'function') return names
    const events = await parent.session.readEvents(0)
    if (!Array.isArray(events)) return names
    for (const event of events) {
      if (event && event.type === 'subagent/catalog' && event.data && typeof event.data.name === 'string') {
        names.add(event.data.name)
      }
    }
  } catch {
    // 读不到历史记录时只依赖内存登记。
  }
  return names
}

/**
 * 构造 `subagent_doubao` 的 ToolDefinition（可直接交给 ctx.tools.register）。
 * @param {{
 *   ctx?: any,
 *   subagents?: any,
 *   getConfig?: () => { providerName?: string },
 *   getMaxActiveSubagents?: () => number,
 *   recordings?: Map<string, { sessionId: string, createdAt: number }>,
 *   warn?: (message: string) => void,
 * }} [options]
 */
export function createDoubaoSubagentTool(options = {}) {
  const boundCtx = options.ctx
  const recordings = options.recordings instanceof Map ? options.recordings : new Map()
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => ({})
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  /** @type {Map<string, Set<string>>} */
  const usedNamesBySession = new Map()

  return {
    name: TOOL_NAME,
    host: 'independent',
    guidance: createToolGuidance(options.getMaxActiveSubagents),
    description: TOOL_DESCRIPTION,
    parameters: TOOL_PARAMETERS,
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: `started subagent ${value.name}` }],
      presentationMeta: (_args, value) => ({ kind: value.kind, name: value.name }),
    },
    isConcurrencySafe: () => true,

    async execute(args, exec) {
      const parent = exec?.agent
      if (!parent) {
        throw new Error('subagent_doubao 需要调用方 Agent 上下文（exec.agent 为空）')
      }
      const ctx = boundCtx ?? exec?.ctx
      const subagents = options.subagents ?? ctx?.subagents
      if (!subagents || typeof subagents.startActivation !== 'function') {
        throw new Error('subagent_doubao 依赖的 subagents 服务不可用')
      }

      const description = typeof args?.description === 'string' ? args.description.trim() : ''
      if (description === '') {
        throw new Error('description 不能为空')
      }
      const prompt = typeof args?.prompt === 'string' ? args.prompt : ''
      if (prompt.trim() === '') {
        throw new Error('prompt 不能为空')
      }
      const codePoints = [...prompt].length
      if (codePoints > MAX_PROMPT_CODEPOINTS) {
        throw new Error(`豆包子智能体提示词过长：${codePoints} 个 Unicode 码点，超过上限 ${MAX_PROMPT_CODEPOINTS}`)
      }

      const key = sessionKeyOf(parent)
      let used = usedNamesBySession.get(key)
      if (used === undefined) {
        used = new Set()
        usedNamesBySession.set(key, used)
      }
      const committed = await readCatalogNames(parent)
      const taken = new Set([...committed, ...used])
      let chosenName
      if (args?.name === undefined) {
        let ordinal = 1
        while (taken.has(`agent-${ordinal}`)) ordinal += 1
        chosenName = `agent-${ordinal}`
      } else {
        if (!isAgentName(args.name)) {
          throw new Error(`agent name ${JSON.stringify(args.name)} is invalid; use 1-32 lower-case letters, digits, or hyphens starting with a letter, other than "${ROOT_AGENT_NAME}"`)
        }
        if (taken.has(args.name)) {
          throw new Error(`agent name ${JSON.stringify(args.name)} is already in use among this session's subagents`)
        }
        chosenName = args.name
      }
      used.add(chosenName)

      const config = getConfig() ?? {}
      const providerName = typeof config.providerName === 'string' && config.providerName !== ''
        ? config.providerName
        : 'doubao'
      const signal = exec?.signal ?? new AbortController().signal

      let started
      try {
        started = await subagents.startActivation({
          provider: providerName,
          delivery: 'caller',
          parent,
          prompt: [{ type: 'text', text: prompt }],
          label: description,
          signal,
        })
      } catch (error) {
        used.delete(chosenName)
        throw error
      }

      const recording = recordings.get(started.childId)
      recordings.delete(started.childId)
      const childSessionId = recording && typeof recording.sessionId === 'string'
        ? recording.sessionId
        : undefined

      try {
        if (childSessionId !== undefined) {
          parent.session.append('subagent/catalog', {
            version: 1,
            childId: childSessionId,
            childCreatedAt: recording.createdAt,
            mode: 'one-shot',
            label: description,
          })
        } else if (typeof started.childId === 'string' && started.childId !== '') {
          // 录音不可用（缺少 sessionData/sessions 服务）时退回官方 external 条目，至少让面板有记录。
          parent.session.append('subagent/catalog', {
            version: 3,
            childId: started.childId,
            childCreatedAt: Date.now(),
            mode: 'external',
            label: description,
            name: chosenName,
          })
        }
      } catch (error) {
        warn(`写入子智能体目录失败：${error instanceof Error ? error.message : String(error)}`)
      }

      const settlementChildId = childSessionId ?? started.childId
      void Promise.resolve(started.result).then(result => {
        deliverSettlement({ ctx, parent, childSessionId: settlementChildId, childName: chosenName, result, warn })
      }).catch(error => {
        warn(`等待豆包子智能体结果失败：${error instanceof Error ? error.message : String(error)}`)
      })

      return { kind: 'activation', name: chosenName }
    },
  }
}