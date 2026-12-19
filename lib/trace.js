/**
 * 豆包 CLI 调用链（trace）存储与 stream-json 事件归并。
 *
 * 豆包 `--output-format stream-json` 按行输出类似 Anthropic Messages 的事件：
 *  - system / init
 *  - stream_event / content_block_delta（流式文本增量）
 *  - assistant，content 里可能是 text，也可能是 tool_use
 *  - user，content 里是 tool_result
 *  - result，最终结果
 *
 * 这里只保留适合在 DSH 对话里查看的精简时间线：助手文本、工具调用（名称、
 * 入参、状态、结果）以及任务级元数据。每条运行与字段都有上限，避免长期运行
 * 的 DSH 进程内存无限增长。所有归并函数都容错：任何畸形事件都被忽略，不影响
 * 子智能体本身的执行与结果解析。
 *
 * @module dsh-subagent-doubao/trace
 */

import { randomUUID } from 'node:crypto'

/** 内存中最多保留的调用链运行数。 */
export const MAX_TRACE_RUNS = 50
/** 单次运行最多保留的时间线事件数（助手文本 + 工具调用）。 */
export const MAX_TRACE_EVENTS = 100
/** 单个输入/结果/文本字段保留的最大字符数。 */
export const MAX_TRACE_FIELD_CHARS = 24_000
/** 提示词预览最多保留的字符数（用于界面展示与模糊匹配）。 */
export const MAX_PROMPT_PREVIEW_CHARS = 2_000

const TRACE_TRUNCATED_SUFFIX = '\n[truncated]'

/** 32 位 FNV-1a 哈希，输出 8 位十六进制。Client 半区有同实现，用于按提示词匹配运行。 */
export function fnv1aHash(text) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** 按字符数截断文本，附带截断标记。 */
export function truncateTraceText(text, maxChars = MAX_TRACE_FIELD_CHARS) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  if (value.length <= maxChars) return value
  return value.slice(0, Math.max(0, maxChars - TRACE_TRUNCATED_SUFFIX.length)) + TRACE_TRUNCATED_SUFFIX
}

/** 把任意 JSON 值转成适合展示的字符串（对象/数组格式化，字符串原样）。 */
export function stringifyTraceValue(value, maxChars = MAX_TRACE_FIELD_CHARS) {
  if (value === undefined) return undefined
  if (typeof value === 'string') return truncateTraceText(value, maxChars)
  try {
    const text = JSON.stringify(value, null, 2)
    return truncateTraceText(text === undefined ? String(value) : text, maxChars)
  } catch {
    return truncateTraceText(String(value), maxChars)
  }
}

/**
 * 把豆包内容块数组压平成文本；兼容字符串、单文本块与嵌套 content。
 * @param {unknown} content
 * @returns {string}
 */
export function flattenTraceContent(content) {
  if (content === undefined || content === null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(item => flattenTraceContent(item)).filter(part => part !== '').join('\n')
  }
  if (typeof content === 'object') {
    if (typeof content.text === 'string') return content.text
    if (content.content !== undefined) return flattenTraceContent(content.content)
  }
  return ''
}

/**
 * 从流式 stdout 缓冲区里切出完整的 JSON 对象，支持换行或空格分隔、字符串内
 * 含花括号等情况。返回已解析对象与尚未闭合的剩余文本。
 * @param {string} buffer
 * @param {{ flush?: boolean }} [options]
 * @returns {{ values: unknown[], rest: string }}
 */
export function drainJsonObjects(buffer, options = {}) {
  const text = typeof buffer === 'string' ? buffer : String(buffer ?? '')
  const flush = options.flush === true
  const values = []
  let start = -1
  let depth = 0
  let inString = false
  let escape = false

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    if (start === -1) {
      if (ch === '{') {
        start = index
        depth = 1
        inString = false
        escape = false
      }
      continue
    }
    if (inString) {
      if (escape) escape = false
      else if (ch === '\\') escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        const chunk = text.slice(start, index + 1)
        try {
          values.push(JSON.parse(chunk))
        } catch {
          // 畸形对象直接丢弃，不影响后续事件。
        }
        start = -1
      }
    }
  }

  let rest = ''
  if (start !== -1 && !flush) rest = text.slice(start)
  return { values, rest }
}

function normalizeStatus(value, fallback = 'unavailable') {
  return typeof value === 'string' && value !== '' ? value : fallback
}

function findTool(run, id) {
  for (const event of run.events) {
    if (event.kind === 'tool' && event.id === id) return event
  }
  return undefined
}

function pushEvent(run, event, maxEvents) {
  if (run.events.length >= maxEvents) {
    run.eventsTruncated = true
    return undefined
  }
  run.events.push(event)
  return event
}

function ingestToolUse(run, block, event, maxEvents) {
  const id = typeof block.id === 'string' ? block.id : ''
  if (id === '') return
  let tool = findTool(run, id)
  if (tool === undefined) {
    tool = pushEvent(run, {
      kind: 'tool',
      id,
      name: typeof block.name === 'string' && block.name !== '' ? block.name : 'unknown',
      threadId: typeof event.thread_id === 'string' ? event.thread_id : undefined,
      input: undefined,
      inputStatus: 'unavailable',
      result: undefined,
      resultStatus: 'unavailable',
      status: 'running',
      calledAt: Date.now(),
    }, maxEvents)
    if (tool === undefined) return
  }
  if (typeof block.name === 'string' && block.name !== '') tool.name = block.name
  if (typeof event.thread_id === 'string' && tool.threadId === undefined) tool.threadId = event.thread_id
  if (block.input !== undefined) {
    tool.input = stringifyTraceValue(block.input)
    tool.inputStatus = normalizeStatus(block.input_status, 'available')
  } else if (typeof block.input_status === 'string') {
    tool.inputStatus = block.input_status
  }
}

function ingestToolResult(run, block, event, maxEvents) {
  const id = typeof block.tool_use_id === 'string' ? block.tool_use_id : ''
  if (id === '') return
  let tool = findTool(run, id)
  if (tool === undefined) {
    tool = pushEvent(run, {
      kind: 'tool',
      id,
      name: 'unknown',
      threadId: typeof event.thread_id === 'string' ? event.thread_id : undefined,
      input: undefined,
      inputStatus: 'unavailable',
      result: undefined,
      resultStatus: 'unavailable',
      status: 'running',
      calledAt: Date.now(),
    }, maxEvents)
    if (tool === undefined) return
  }
  const resultStatus = normalizeStatus(block.content_status, 'available')
  const flattened = flattenTraceContent(block.content)
  tool.resultStatus = resultStatus
  tool.result = {
    isError: block.is_error === true,
    text: resultStatus === 'unavailable' ? undefined : truncateTraceText(flattened),
    contentStatus: resultStatus,
  }
  tool.status = block.is_error === true ? 'failed' : 'completed'
  tool.finishedAt = Date.now()
}

/**
 * 把一个 stream-json 事件归并进运行记录。
 * @param {ReturnType<ReturnType<typeof createTraceStore>['createRun']>} run
 * @param {unknown} event
 * @param {{ maxEvents?: number }} [options]
 */
export function applyTraceEvent(run, event, options = {}) {
  if (!run || typeof run !== 'object' || !event || typeof event !== 'object' || Array.isArray(event)) return
  const maxEvents = Number.isInteger(options.maxEvents) ? options.maxEvents : MAX_TRACE_EVENTS
  run.updatedAt = Date.now()

  if (typeof event.session_id === 'string' && event.session_id !== '') run.sessionId = event.session_id

  if (event.type === 'system') return

  if (event.type === 'assistant') {
    const message = event.message
    if (!message || typeof message !== 'object') return
    const messageId = typeof message.id === 'string' ? message.id : ''
    const blocks = Array.isArray(message.content) ? message.content : []
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') {
        let existing
        for (const item of run.events) {
          if (item.kind === 'assistant' && messageId !== '' && item.id === messageId) {
            existing = item
            break
          }
        }
        if (existing !== undefined) {
          existing.text = truncateTraceText(block.text)
          existing.updatedAt = Date.now()
        } else if (block.text !== '') {
          pushEvent(run, {
            kind: 'assistant',
            id: messageId,
            text: truncateTraceText(block.text),
            at: Date.now(),
          }, maxEvents)
        }
      } else if (block.type === 'tool_use') {
        ingestToolUse(run, block, event, maxEvents)
      }
    }
    return
  }

  if (event.type === 'user') {
    const blocks = event.message && Array.isArray(event.message.content) ? event.message.content : []
    for (const block of blocks) {
      if (block && typeof block === 'object' && block.type === 'tool_result') {
        ingestToolResult(run, block, event, maxEvents)
      }
    }
    return
  }

  if (event.type === 'result') {
    if (event.tool_calls_truncated === true) run.traceTruncated = true
    const isError = event.is_error === true
      || (typeof event.subtype === 'string' && event.subtype !== 'success')
    run.status = isError ? 'error' : 'completed'
    run.stopReason = isError ? 'error' : 'completed'
    const text = flattenTraceContent(event.result)
    if (text !== '') run.finalText = truncateTraceText(text)
    if (typeof event.log_id === 'string') run.logId = event.log_id
    if (Array.isArray(event.permission_denials)) {
      run.permissionDenials = event.permission_denials
        .filter(item => item && typeof item === 'object')
        .slice(0, 50)
        .map(item => ({
          toolName: typeof item.tool_name === 'string' ? item.tool_name : '',
          toolUseId: typeof item.tool_use_id === 'string' ? item.tool_use_id : undefined,
          prompt: typeof item.prompt === 'string' ? truncateTraceText(item.prompt, 1_000) : undefined,
        }))
    }
    // 兼容 --output-format json 的 result.tool_calls 快照（没有逐事件输出时）。
    if (Array.isArray(event.tool_calls)) {
      for (const record of event.tool_calls) {
        if (!record || typeof record !== 'object' || typeof record.id !== 'string') continue
        ingestToolUse(run, {
          id: record.id,
          name: typeof record.name === 'string' ? record.name : 'unknown',
          input: record.input,
          input_status: record.input_status,
        }, { thread_id: record.thread_id }, maxEvents)
        if (record.result && typeof record.result === 'object') {
          ingestToolResult(run, {
            tool_use_id: record.id,
            is_error: record.result.is_error === true,
            content: record.result.content,
            content_status: record.result_status,
          }, { thread_id: record.thread_id }, maxEvents)
        }
      }
    }
  }
}

function summarizeRun(run) {
  let toolCount = 0
  let assistantCount = 0
  for (const event of run.events) {
    if (event.kind === 'tool') toolCount += 1
    else if (event.kind === 'assistant') assistantCount += 1
  }
  return {
    id: run.id,
    parentSessionId: run.parentSessionId,
    label: run.label,
    cwd: run.cwd,
    model: run.model,
    effort: run.effort,
    status: run.status,
    stopReason: run.stopReason,
    sessionId: run.sessionId,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    updatedAt: run.updatedAt,
    durationMs: Math.max(0, (run.endedAt ?? run.updatedAt) - run.startedAt),
    promptPreview: run.promptPreview,
    promptLength: run.promptLength,
    promptHash: run.promptHash,
    toolCount,
    assistantCount,
    eventsTruncated: run.eventsTruncated === true || run.traceTruncated === true,
    permissionDenials: run.permissionDenials.length,
    diagnostic: run.diagnostic,
  }
}

/**
 * 创建有界的内存调用链存储。
 * @param {{ maxRuns?: number, maxEvents?: number }} [options]
 */
export function createTraceStore(options = {}) {
  const maxRuns = Number.isInteger(options.maxRuns) && options.maxRuns > 0 ? options.maxRuns : MAX_TRACE_RUNS
  const maxEvents = Number.isInteger(options.maxEvents) && options.maxEvents > 0 ? options.maxEvents : MAX_TRACE_EVENTS
  /** @type {Map<string, any>} */
  const runs = new Map()

  function evictIfNeeded() {
    if (runs.size <= maxRuns) return
    // 先淘汰最老的已结束运行；都还在跑时淘汰最老的。
    for (const [id, run] of runs) {
      if (runs.size <= maxRuns) break
      if (run.status !== 'running') runs.delete(id)
    }
    for (const id of runs.keys()) {
      if (runs.size <= maxRuns) break
      runs.delete(id)
    }
  }

  function createRun(meta = {}) {
    const id = typeof meta.id === 'string' && meta.id !== '' ? meta.id : randomUUID()
    const prompt = typeof meta.prompt === 'string' ? meta.prompt : ''
    const now = Number.isFinite(meta.startedAt) ? meta.startedAt : Date.now()
    const run = {
      id,
      parentSessionId: typeof meta.parentSessionId === 'string' ? meta.parentSessionId : '',
      label: typeof meta.label === 'string' ? meta.label : '',
      cwd: typeof meta.cwd === 'string' ? meta.cwd : '',
      model: typeof meta.model === 'string' ? meta.model : '',
      effort: typeof meta.effort === 'string' ? meta.effort : '',
      promptPreview: truncateTraceText(prompt, MAX_PROMPT_PREVIEW_CHARS),
      promptLength: [...prompt].length,
      promptHash: fnv1aHash(prompt),
      sessionId: undefined,
      logId: undefined,
      status: 'running',
      stopReason: undefined,
      finalText: '',
      diagnostic: undefined,
      startedAt: now,
      endedAt: null,
      updatedAt: now,
      events: [],
      eventsTruncated: false,
      traceTruncated: false,
      permissionDenials: [],
    }
    runs.set(id, run)
    evictIfNeeded()
    return run
  }

  function observe(id, event) {
    const run = runs.get(id)
    if (run === undefined) return
    applyTraceEvent(run, event, { maxEvents })
  }

  function finish(id, patch = {}) {
    const run = runs.get(id)
    if (run === undefined) return undefined
    const now = Date.now()
    run.endedAt = now
    run.updatedAt = now
    const stopReason = typeof patch.stopReason === 'string' ? patch.stopReason : run.stopReason
    if (stopReason !== undefined) run.stopReason = stopReason
    if (stopReason === 'aborted') run.status = 'aborted'
    else if (stopReason === 'error' || patch.ok === false) {
      if (run.status !== 'error') run.status = 'error'
    } else if (run.status === 'running' || run.status === null) run.status = 'completed'
    if (typeof patch.text === 'string' && patch.text !== '' && run.finalText === '') {
      run.finalText = truncateTraceText(patch.text)
    }
    if (typeof patch.diagnostic === 'string' && patch.diagnostic !== '') {
      run.diagnostic = truncateTraceText(patch.diagnostic, 4_096)
    }
    return run
  }

  function getRun(id) {
    return runs.get(id)
  }

  function listRuns(filter = {}) {
    const limit = Number.isInteger(filter.limit) && filter.limit > 0 ? Math.min(filter.limit, 200) : 50
    const result = []
    for (const run of runs.values()) {
      if (filter.label !== undefined && run.label !== filter.label) continue
      if (filter.cwd !== undefined && run.cwd !== filter.cwd) continue
      if (filter.promptHash !== undefined && run.promptHash !== filter.promptHash) continue
      if (filter.status !== undefined && run.status !== filter.status) continue
      if (filter.parentSessionId !== undefined && run.parentSessionId !== filter.parentSessionId) continue
      result.push(run)
    }
    result.sort((a, b) => b.startedAt - a.startedAt)
    return result.slice(0, limit)
  }

  function listSummaries(filter = {}) {
    return listRuns(filter).map(summarizeRun)
  }

  function clear() {
    runs.clear()
  }

  return { createRun, observe, finish, getRun, listRuns, listSummaries, summarizeRun, clear, size: () => runs.size }
}