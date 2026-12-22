/**
 * 豆包 CLI 子进程调用封装。
 *
 * 只使用 Node 内置模块：以 argv 数组直接 spawn，不经过 shell；任务提示词通过
 * stdin 交给 `doubao -p -`，避免暴露在进程参数里，也避免命令行长度限制。
 */

import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** 豆包 CLI 对 -p 输入的上限是 262144 个 Unicode 码点；留出安全余量。 */
export const MAX_PROMPT_CODEPOINTS = 262_000

/**
 * 从一段文本流中切分出完整的 JSON 对象（按花括号配对、忽略字符串内括号）。
 * 用于逐行/分片解析豆包 CLI 的 stream-json 输出；畸形对象直接丢弃。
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

const DIAGNOSTIC_MAX_BYTES = 4_096
const DIAGNOSTIC_SUFFIX = '\n[diagnostic truncated]'
const KILL_GRACE_MS = 2_000
const FORCE_SETTLE_MS = 4_500

function isExecutableFile(candidate) {
  try {
    const stat = statSync(candidate)
    if (!stat.isFile()) return false
    accessSync(candidate, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 把配置里的 cliPath 解析为可执行文件。DSH 作为 GUI 进程启动时，PATH 可能
 * 不含 Homebrew 目录；这里补查常见安装位置。找不到时仍返回原值，由 spawn
 * 的 error 事件给出可操作的诊断。
 * @param {string} cliPath
 * @returns {string}
 */
export function resolveCliPath(cliPath) {
  if (typeof cliPath !== 'string' || cliPath.trim() === '') return 'doubao'
  let value = cliPath.trim()
  if (value === '~') value = homedir()
  else if (value.startsWith('~/')) value = path.join(homedir(), value.slice(2))
  if (value.includes('/') || value.includes('\\')) return value

  const dirs = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(homedir(), '.local', 'bin'),
    path.join(homedir(), 'bin'),
  ]
  const seen = new Set()
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue
    seen.add(dir)
    const candidate = path.join(dir, value)
    if (isExecutableFile(candidate)) return candidate
  }
  return value
}

/**
 * 组装 CLI 参数。提示词来自 stdin，所以 `-p` 的值为 `-`。
 * @param {ReturnType<import('./config.js').normalizeConfig>} config
 * @param {string} cwd
 * @returns {string[]}
 */
export function buildDoubaoArgs(config, cwd) {
  const args = ['-C', cwd, '-p', '-']
  if (config.model !== '') args.push('--model', config.model)
  if (config.effort !== '') args.push('--effort', config.effort)
  args.push('--permission-mode', config.permissionMode)
  args.push('--output-format', 'stream-json')
  if (config.extraArgs.length > 0) args.push(...config.extraArgs)
  return args
}

/**
 * 按 UTF-8 字节限制诊断文本，保证不切断多字节字符。
 * @param {string} text
 * @param {number} [maxBytes]
 * @returns {string}
 */
export function truncateDiagnostic(text, maxBytes = DIAGNOSTIC_MAX_BYTES) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  const bytes = Buffer.from(value, 'utf8')
  if (bytes.length <= maxBytes) return value
  const suffix = Buffer.from(DIAGNOSTIC_SUFFIX, 'utf8')
  let prefix = Math.max(0, maxBytes - suffix.length)
  while (prefix > 0 && (bytes[prefix] & 0b1100_0000) === 0b1000_0000) prefix -= 1
  return `${bytes.subarray(0, prefix).toString('utf8')}${DIAGNOSTIC_SUFFIX}`
}

function blockText(block) {
  if (typeof block === 'string') return block
  if (!block || typeof block !== 'object') return ''
  if (typeof block.text === 'string') return block.text
  if (typeof block.content === 'string') return block.content
  if (Array.isArray(block.content)) return block.content.map(blockText).join('')
  try {
    return JSON.stringify(block)
  } catch {
    return ''
  }
}

function resultText(result) {
  if (typeof result === 'string') return result
  if (Array.isArray(result)) return result.map(blockText).join('')
  if (result && typeof result === 'object') {
    if (typeof result.content === 'string') return result.content
    if (Array.isArray(result.content)) return result.content.map(blockText).join('')
    if (typeof result.text === 'string') return result.text
    if (result.result !== undefined) return resultText(result.result)
  }
  return ''
}

function parseResultObject(object) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) return undefined
  if (object.type !== 'result') return undefined

  const text = resultText(object.result)
  const isError = object.is_error === true
    || (typeof object.subtype === 'string' && object.subtype !== 'success')
  if (isError) {
    const errorMessage = typeof object.error === 'string'
      ? object.error
      : typeof object.error?.message === 'string'
        ? object.error.message
        : typeof object.message === 'string'
          ? object.message
          : ''
    const diagnostic = text || errorMessage
      || `豆包 CLI 返回失败结果（subtype=${String(object.subtype ?? 'unknown')}）`
    return { ok: false, text, diagnostic }
  }
  return { ok: true, text }
}

/**
 * 解析 `--output-format json` 的 stdout。也兼容 stream-json：逐行寻找最后一个
 * `type === "result"` 的对象。
 * @param {string} stdout
 * @returns {ReturnType<typeof parseResultObject> & {diagnostic?: string}}
 */
export function parseDoubaoOutput(stdout) {
  const raw = typeof stdout === 'string' ? stdout.trim() : ''
  if (raw === '') {
    return { ok: false, text: '', diagnostic: '豆包 CLI 没有输出最终结果' }
  }

  const candidates = [raw]
  try {
    const whole = JSON.parse(raw)
    candidates.push(whole)
  } catch {
    // 不是单个 JSON；继续按行解析。
  }
  for (const line of raw.split(/\r?\n/).map(item => item.trim()).filter(Boolean)) {
    try {
      candidates.push(JSON.parse(line))
    } catch {
      // 忽略非 JSON 行（例如 CLI 偶尔打印的提示）。
    }
  }

  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index]
    if (Array.isArray(candidate)) {
      for (let inner = candidate.length - 1; inner >= 0; inner -= 1) {
        const parsed = parseResultObject(candidate[inner])
        if (parsed !== undefined) return parsed
      }
      continue
    }
    const parsed = parseResultObject(candidate)
    if (parsed !== undefined) return parsed
  }

  const excerpt = raw.length > 300 ? `${raw.slice(0, 300)}…` : raw
  return {
    ok: false,
    text: '',
    diagnostic: `豆包 CLI 返回了无法解析的结果（期望 type=result 的 JSON）：${excerpt}`,
  }
}

function lastNonEmptyLine(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index].trim() !== '') return lines[index].trim()
  }
  return ''
}

function timeoutDiagnostic(timeoutMs) {
  const seconds = timeoutMs / 1000
  const label = Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)
  return `豆包 CLI 任务超时（${label} 秒），进程已终止；可在 profile 的 dsh-subagent-doubao 配置中调大 timeoutSeconds 后重试。`
}

function signalProcess(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  try {
    if (process.platform !== 'win32' && child.pid !== undefined) {
      process.kill(-child.pid, signal)
    } else {
      child.kill(signal)
    }
  } catch {
    try {
      child.kill(signal)
    } catch {
      // 进程已退出或无法再接收信号。
    }
  }
}

/**
 * 启动一次豆包 CLI 任务，并返回可取消、可等待的结果句柄。
 * result 永远不 reject：正常完成、失败、超时、取消都通过 stopReason 表达。
 * @param {{
 *   cliPath: string,
 *   args: string[],
 *   cwd: string,
 *   prompt: string,
 *   timeoutMs: number,
 *   signal?: AbortSignal,
 *   env?: NodeJS.ProcessEnv,
 *   onEvent?: (event: unknown) => void,
 * }} options
 *   onEvent 在 stdout 上每解析出一个完整 JSON 事件就回调一次（用于记录只读子会话）；
 *   回调抛错会被吞掉，不影响任务本身与结果解析。
 * @returns {{result: Promise<{ok:boolean,text:string,stopReason:'completed'|'error'|'aborted',diagnostic?:string}>, dispose: () => Promise<void>}}
 */
export function startDoubaoTask(options) {
  const { cliPath, args, cwd, prompt, timeoutMs, signal, env = process.env, onEvent } = options

  let child
  let stdout = ''
  let eventBuffer = ''
  let stderrTail = ''
  let aborted = false
  let timedOut = false
  let settled = false
  let timeoutTimer
  let killTimer
  let forceTimer
  let resolveResult

  const result = new Promise(resolve => {
    resolveResult = resolve
  })
  const exit = Promise.withResolvers()

  const abortedOutcome = () => ({
    ok: false,
    text: '',
    stopReason: 'aborted',
    diagnostic: '豆包 CLI 任务已取消',
  })
  const timeoutOutcome = () => ({
    ok: false,
    text: '',
    stopReason: 'error',
    diagnostic: timeoutDiagnostic(timeoutMs),
  })

  function finish(outcome) {
    if (settled) return
    settled = true
    clearTimeout(timeoutTimer)
    clearTimeout(killTimer)
    clearTimeout(forceTimer)
    signal?.removeEventListener('abort', onAbort)
    resolveResult(outcome)
    exit.resolve()
  }

  function forceOutcome() {
    if (aborted) return abortedOutcome()
    if (timedOut) return timeoutOutcome()
    return {
      ok: false,
      text: '',
      stopReason: 'error',
      diagnostic: '豆包 CLI 进程未能正常退出，已强制结束',
    }
  }

  function terminate() {
    signalProcess(child, 'SIGTERM')
    if (killTimer === undefined) {
      killTimer = setTimeout(() => signalProcess(child, 'SIGKILL'), KILL_GRACE_MS)
      killTimer.unref?.()
    }
    if (forceTimer === undefined) {
      forceTimer = setTimeout(() => finish(forceOutcome()), FORCE_SETTLE_MS)
      forceTimer.unref?.()
    }
  }

  function onAbort() {
    if (settled) return
    aborted = true
    terminate()
  }

  try {
    child = spawn(cliPath, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
  } catch (error) {
    finish({
      ok: false,
      text: '',
      stopReason: 'error',
      diagnostic: `无法启动豆包 CLI（${cliPath}）：${error instanceof Error ? error.message : String(error)}`,
    })
    return { result, dispose: async () => exit.promise }
  }

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  function emitEvents(values) {
    if (typeof onEvent !== 'function') return
    for (const value of values) {
      try {
        onEvent(value)
      } catch {
        // 子会话记录失败不能影响子智能体任务本身。
      }
    }
  }

  child.stdout.on('data', chunk => {
    stdout += chunk
    if (typeof onEvent === 'function') {
      const parsed = drainJsonObjects(eventBuffer + chunk, { flush: false })
      eventBuffer = parsed.rest
      emitEvents(parsed.values)
    }
  })
  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + chunk).slice(-4_096)
  })
  child.stdin.on('error', () => {
    // CLI 可能因参数错误提前退出，此时写入 stdin 会 EPIPE；真正的失败原因由 close/error 给出。
  })
  child.stdin.end(prompt, 'utf8')

  child.on('error', error => {
    if (settled) return
    const code = error?.code === 'ENOENT' ? 'CLI_NOT_FOUND' : 'SPAWN_ERROR'
    const diagnostic = code === 'CLI_NOT_FOUND'
      ? `找不到豆包 CLI 可执行文件（${cliPath}）。请确认已安装并登录 doubao，或在 profile 的 dsh-subagent-doubao 配置中设置 cliPath。`
      : `无法启动豆包 CLI（${cliPath}）：${error instanceof Error ? error.message : String(error)}`
    finish({ ok: false, text: '', stopReason: 'error', diagnostic })
  })

  child.on('close', (code, closeSignal) => {
    if (settled) return
    if (aborted) {
      finish(abortedOutcome())
      return
    }
    if (timedOut) {
      finish(timeoutOutcome())
      return
    }

    if (typeof onEvent === 'function' && eventBuffer !== '') {
      const pending = drainJsonObjects(eventBuffer, { flush: true })
      eventBuffer = ''
      emitEvents(pending.values)
    }
    const parsed = parseDoubaoOutput(stdout)
    if (code === 0 && closeSignal === null && parsed.ok) {
      finish({ ok: true, text: parsed.text, stopReason: 'completed' })
      return
    }

    let diagnostic = parsed.ok
      ? `豆包 CLI 异常退出（exit=${code ?? 'null'}${closeSignal ? `, signal=${closeSignal}` : ''}）`
      : parsed.diagnostic
    if (!parsed.ok && code !== 0) {
      const exitLine = `豆包 CLI 异常退出（exit=${code ?? 'null'}${closeSignal ? `, signal=${closeSignal}` : ''}）`
      diagnostic = diagnostic ? `${exitLine}：${diagnostic}` : exitLine
    }
    const tail = lastNonEmptyLine(stderrTail)
    if (!parsed.ok && diagnostic.includes('无法解析') && tail !== '') {
      diagnostic += `；stderr 最近一行：${tail.slice(0, 300)}`
    }
    finish({ ok: false, text: parsed.text ?? '', stopReason: 'error', diagnostic })
  })

  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) onAbort()

  timeoutTimer = setTimeout(() => {
    if (settled) return
    timedOut = true
    terminate()
  }, timeoutMs)
  timeoutTimer.unref?.()

  async function dispose() {
    if (!settled) {
      aborted = true
      terminate()
    }
    await exit.promise
  }

  return { result, dispose }
}
