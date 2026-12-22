/**
 * 把一次豆包子智能体运行记录成真实的 DSH 子会话（one-shot）。
 *
 * 豆包 CLI 负责自己的工具循环，这里只做「翻译」：先向 sessionData 申请一个
 * 真实子会话（header.origin = 'subagent'、parentSession = 父会话），把豆包
 * stream-json 事件实时写成标准会话事件（user/message、assistant/message、
 * tool/call、tool/result、step/turn 边界）。这样 DSH 会话面板的「子智能体」
 * 分栏会出现一个可点击的 one-shot 子条目，点开后就是只读的标准子会话视图，
 * 与 DSH 其他本地子智能体保持一致。
 *
 * 录音是尽力而为的旁路：任何一步失败都不能影响豆包任务本身。缺少 sessions /
 * sessionData 服务（例如纯单测环境）时 openSubagentTranscript 返回 null。
 *
 * @module dsh-subagent-doubao/transcript
 */

import { randomUUID } from 'node:crypto'

function resolveService(ctx, name) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name)
      if (value !== undefined) return value
    }
  } catch {
    // 服务未注入时 ctx.get 可能抛错，继续尝试属性读取。
  }
  try {
    return ctx[name]
  } catch {
    return undefined
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toArgumentsString(raw) {
  if (typeof raw === 'string') return raw
  try {
    const text = JSON.stringify(raw ?? {})
    return typeof text === 'string' ? text : '{}'
  } catch {
    return '{}'
  }
}

function toolResultTextBlocks(block) {
  const out = []
  const push = (value) => {
    if (typeof value === 'string' && value !== '') out.push({ type: 'text', text: value })
  }
  const walk = (value) => {
    if (typeof value === 'string') {
      push(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (!isRecord(value)) return
    if (value.type === 'text' && typeof value.text === 'string') {
      push(value.text)
      return
    }
    if (typeof value.text === 'string') {
      push(value.text)
      return
    }
    if (Array.isArray(value.content) || typeof value.content === 'string') {
      walk(value.content)
      return
    }
    // 其余块（图片、资源等）保留为 JSON 文本，至少让只读视图能看到内容。
    try {
      const json = JSON.stringify(value)
      if (typeof json === 'string') push(json)
    } catch {
      // 无法序列化的块直接忽略。
    }
  }
  walk(block?.content)
  const truncated = block?.content_status === 'truncated' || block?.is_truncated === true
  if (truncated) out.push({ type: 'text', text: '[工具输出过大，已被豆包 CLI 截断]' })
  return out
}

function assistantMessageBlocks(message) {
  const content = Array.isArray(message?.content)
    ? message.content
    : typeof message?.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : []
  const blocks = []
  for (const item of content) {
    if (typeof item === 'string') {
      if (item !== '') blocks.push({ type: 'text', text: item })
      continue
    }
    if (!isRecord(item)) continue
    if (item.type === 'text' && typeof item.text === 'string') {
      if (item.text !== '') blocks.push({ type: 'text', text: item.text })
      continue
    }
    if (item.type === 'reasoning' || item.type === 'thinking') {
      const text = typeof item.text === 'string'
        ? item.text
        : typeof item.thinking === 'string' ? item.thinking : ''
      if (text !== '') blocks.push({ type: 'reasoning', text })
      continue
    }
    if (item.type === 'tool_use' || item.type === 'tool_call') {
      const id = typeof item.id === 'string' && item.id !== ''
        ? item.id
        : typeof item.tool_use_id === 'string' && item.tool_use_id !== ''
          ? item.tool_use_id
          : `call-${randomUUID()}`
      const name = typeof item.name === 'string' && item.name !== '' ? item.name : 'unknown'
      blocks.push({
        type: 'tool-call',
        id,
        name,
        arguments: toArgumentsString(item.input ?? item.arguments),
      })
    }
  }
  return blocks
}

function userToolResultBlocks(message) {
  const content = Array.isArray(message?.content)
    ? message.content
    : typeof message?.content === 'string'
      ? [{ type: 'tool_result', tool_use_id: '', content: message.content }]
      : []
  const results = []
  for (const item of content) {
    if (!isRecord(item) || item.type !== 'tool_result') continue
    const callId = typeof item.tool_use_id === 'string' && item.tool_use_id !== ''
      ? item.tool_use_id
      : typeof item.tool_call_id === 'string' ? item.tool_call_id : ''
    if (callId === '') continue
    results.push({ callId, isError: item.is_error === true, content: toolResultTextBlocks(item) })
  }
  return results
}

/**
 * 在父会话所属的 DSH 主机上打开一个真实 one-shot 子会话。
 * 任何失败都返回 null，不向调用方抛错。
 *
 * @param {{
 *   parent: any,
 *   prompt: string,
 *   label?: string,
 *   model?: string,
 *   providerName?: string,
 * }} options
 * @returns {Promise<null | {
 *   sessionId: string,
 *   createdAt: number,
 *   observe: (event: unknown) => void,
 *   finish: (outcome: { stopReason?: string, text?: string, diagnostic?: string }) => Promise<void>,
 * }>}
 */
export async function openSubagentTranscript(options) {
  const parent = options?.parent
  const parentSession = parent?.session
  if (!parentSession || typeof parentSession !== 'object' || typeof parentSession.append !== 'function') {
    return null
  }
  if (typeof parentSession.id !== 'string' || parentSession.id === '') return null

  const ctx = parent.ctx
  const sessionData = resolveService(ctx, 'sessionData')
  const sessions = resolveService(ctx, 'sessions')
  if (!sessionData || typeof sessionData.create !== 'function') return null
  if (!sessions || typeof sessions.prepare !== 'function' || typeof sessions.enter !== 'function'
    || typeof sessions.announce !== 'function') {
    return null
  }

  const providerName = typeof options.providerName === 'string' && options.providerName !== ''
    ? options.providerName
    : 'doubao'
  const modelName = typeof options.model === 'string' && options.model !== ''
    ? options.model
    : 'doubao-default'
  const label = typeof options.label === 'string' ? options.label.trim() : ''
  const promptText = typeof options.prompt === 'string' ? options.prompt : ''

  const sessionId = randomUUID()
  const parentDepth = typeof parentSession.header?.delegationDepth === 'number'
    ? parentSession.header.delegationDepth
    : 0
  const meta = {
    origin: 'subagent',
    parentSession: parentSession.id,
    delegationDepth: parentDepth + 1,
  }
  const cwd = parentSession.header?.cwd
  if (typeof cwd === 'string' && cwd !== '') meta.cwd = cwd

  let data
  try {
    data = await sessionData.create(sessionId, meta)
  } catch {
    return null
  }

  let session
  let detach
  const rollback = async () => {
    try {
      await data.close?.()
    } catch {
      // 忽略清理失败。
    }
    try {
      if (typeof detach === 'function') detach()
    } catch {
      // 忽略清理失败。
    }
  }

  try {
    session = sessions.prepare(data, { mode: 'create' })
    detach = sessions.enter(session)
    sessions.announce(session)
  } catch {
    await rollback()
    return null
  }

  const createdAt = typeof session.header?.createdAt === 'number' ? session.header.createdAt : Date.now()
  let failed = false
  const append = (type, payload, appendOptions) => {
    if (failed) return undefined
    try {
      return appendOptions === undefined
        ? session.append(type, payload)
        : session.append(type, payload, appendOptions)
    } catch {
      failed = true
      return undefined
    }
  }

  try {
    const descriptor = { version: 3, mode: 'one-shot', provider: providerName }
    if (label !== '') descriptor.label = label
    session.append('subagent/descriptor', descriptor)
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('user/message', {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: promptText }],
      source: { kind: 'user' },
    }, { surfaceOp: 'append' })
  } catch {
    await rollback()
    return null
  }

  let turn = 1
  let step = 1
  let stepOpen = true
  let stepHasAssistant = false
  let sawAssistantText = false
  let partCounter = 0
  /** @type {{ id: string, blocks: any[] }[]} */
  let assistantParts = []
  /** @type {Map<string, { seq: number, turn: number, step: number }>} */
  const callInfo = new Map()
  let finished = false

  const closeStep = () => {
    if (!stepOpen) return
    append('step/end', { turn, step })
    stepOpen = false
  }
  const openNextStep = () => {
    step += 1
    append('step/start', { turn, step })
    stepOpen = true
    stepHasAssistant = false
  }

  const appendAssistantMessage = (blocks) => {
    const message = {
      id: randomUUID(),
      role: 'assistant',
      content: blocks,
      source: { kind: 'model', provider: providerName, model: modelName },
    }
    const event = append('assistant/message', {
      turn,
      step,
      message,
      stream: [],
    }, { surfaceOp: 'append' })
    stepHasAssistant = true
    if (blocks.some(block => block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')) {
      sawAssistantText = true
    }
    for (const block of blocks) {
      if (block.type !== 'tool-call') continue
      const callEvent = append('tool/call', {
        turn,
        step,
        callId: block.id,
        name: block.name,
        arguments: block.arguments,
      })
      if (callEvent && typeof callEvent.seq === 'number') {
        callInfo.set(block.id, { seq: callEvent.seq, turn, step })
      }
    }
    return event
  }

  const flushAssistantStep = () => {
    if (assistantParts.length === 0) return
    const parts = assistantParts
    assistantParts = []
    const blocks = parts.flatMap(part => part.blocks)
    if (blocks.length === 0) return
    if (stepHasAssistant) {
      closeStep()
      openNextStep()
    }
    appendAssistantMessage(blocks)
  }

  const handleAssistantEvent = (event) => {
    const message = event.message
    if (!isRecord(message)) return
    const id = typeof message.id === 'string' && message.id !== ''
      ? message.id
      : `assistant-${partCounter += 1}`
    const blocks = assistantMessageBlocks(message)
    if (blocks.length === 0) return
    const existing = assistantParts.find(part => part.id === id)
    if (existing !== undefined) existing.blocks = blocks
    else assistantParts.push({ id, blocks })
  }

  const handleUserEvent = (event) => {
    const results = userToolResultBlocks(event.message)
    if (results.length === 0) return
    for (const result of results) {
      const info = callInfo.get(result.callId)
      if (info === undefined) continue
      callInfo.delete(result.callId)
      append('tool/result', {
        turn: info.turn,
        step: info.step,
        message: {
          id: randomUUID(),
          role: 'tool',
          content: result.content,
          source: { kind: 'tool', callId: result.callId },
          toolCallId: result.callId,
          isError: result.isError,
        },
      }, { surfaceOp: 'append', sourceEventSeqs: [info.seq] })
    }
  }

  const observe = (event) => {
    if (finished || failed) return
    if (!isRecord(event)) return
    try {
      if (event.type === 'assistant') {
        handleAssistantEvent(event)
      } else if (event.type === 'user') {
        // 工具结果到达前先把当前步骤的助手消息定稿。
        flushAssistantStep()
        handleUserEvent(event)
      } else if (event.type === 'result') {
        flushAssistantStep()
      }
    } catch {
      failed = true
    }
  }

  const finish = async (outcome) => {
    if (finished) return
    finished = true
    if (!failed) {
      try {
        flushAssistantStep()
        const text = typeof outcome?.text === 'string' ? outcome.text : ''
        const stopReason = typeof outcome?.stopReason === 'string' ? outcome.stopReason : 'error'
        if (stopReason === 'completed' && !sawAssistantText && text.trim() !== '') {
          if (stepHasAssistant) {
            closeStep()
            openNextStep()
          }
          appendAssistantMessage([{ type: 'text', text }])
        }
        closeStep()
        let reason
        if (stopReason === 'completed') {
          reason = { kind: 'completed' }
        } else if (stopReason === 'aborted') {
          reason = { kind: 'aborted', reason: { kind: 'parent' } }
        } else {
          const diagnostic = typeof outcome?.diagnostic === 'string' && outcome.diagnostic !== ''
            ? outcome.diagnostic
            : text.trim() !== '' ? text : '豆包子智能体执行失败'
          reason = { kind: 'error', error: { code: 'UNKNOWN', message: diagnostic } }
        }
        append('turn/end', { turn, reason })
      } catch {
        failed = true
      }
    }
    try {
      if (typeof sessions.flush === 'function') await sessions.flush(session)
    } catch {
      // 刷盘失败不影响任务结果。
    }
    try {
      await data.close?.()
    } catch {
      // 关闭失败不影响任务结果。
    }
    try {
      if (typeof detach === 'function') detach()
    } catch {
      // 忽略回收失败。
    }
  }

  return { sessionId, createdAt, observe, finish }
}