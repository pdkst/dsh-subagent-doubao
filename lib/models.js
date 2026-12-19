/**
 * 豆包 CLI 模型目录读取：执行 `doubao model list --json` 并解析结果事件。
 *
 * 设置页的模型下拉不内置任何模型 ID（用户指定默认值除外），选项全部来自这里
 * 实时拉取的当前账号模型列表。只使用 Node 内置模块，spawn 不经过 shell；
 * stdout/stderr 捕获有上限，超时会终止整个进程组，避免异常输出或挂起拖垮 Host。
 *
 * @module dsh-subagent-doubao/models
 */

import { spawn } from 'node:child_process'
import { resolveCliPath, truncateDiagnostic } from './cli.js'

/** `model list` 正常应很快返回；30 秒未结束视为异常。 */
export const MODEL_LIST_TIMEOUT_MS = 30_000

const STDOUT_MAX_BYTES = 256 * 1024
const STDERR_MAX_BYTES = 8 * 1024
const KILL_GRACE_MS = 2_000

/**
 * 从命令输出中找最后一个 `type === "result"` 的 JSON 事件。
 * CLI 可能在结果前后打印非 JSON 日志，逐行解析并以最后一个 result 为准。
 * @param {string} text
 * @returns {Record<string, unknown> | undefined}
 */
export function findResultEvent(text) {
  let found
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed[0] !== '{') continue
    try {
      const value = JSON.parse(trimmed)
      if (value !== null && typeof value === 'object' && value.type === 'result') {
        found = value
      }
    } catch {
      // 非 JSON 行（日志/提示）直接跳过。
    }
  }
  return found
}

/**
 * 解析 result 事件里的模型列表。兼容 `payload.result.models` 与
 * `payload.models` 两种位置；跳过没有合法 id 的条目。
 * @param {Record<string, unknown>} payload
 * @returns {Array<{id:string,name:string,isDefault:boolean,efforts:string[],defaultEffort?:string}>}
 */
export function parseModelList(payload) {
  const result = payload && typeof payload === 'object' ? payload.result : undefined
  const list = Array.isArray(result?.models)
    ? result.models
    : Array.isArray(payload?.models)
      ? payload.models
      : []

  const models = []
  for (const item of list) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const rawId = item.id
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (id === '') continue

    const rawName = typeof item.name === 'string' ? item.name.trim() : ''
    const name = rawName !== '' ? rawName : id

    const efforts = Array.isArray(item.efforts)
      ? item.efforts
        .filter(level => typeof level === 'string' && level.trim() !== '')
        .map(level => level.trim())
      : []
    const defaultEffort = typeof item.default_effort === 'string'
      && efforts.includes(item.default_effort.trim())
      ? item.default_effort.trim()
      : undefined

    models.push({ id, name, isDefault: item.is_default === true, efforts, defaultEffort })
  }
  return models
}

function errorTextOf(error) {
  if (typeof error === 'string' && error.trim() !== '') return error.trim()
  if (error && typeof error === 'object') {
    if (typeof error.message === 'string' && error.message.trim() !== '') return error.message.trim()
    try {
      const text = JSON.stringify(error)
      if (text !== '{}') return text
    } catch {
      // 循环引用等无法序列化时走兜底。
    }
  }
  return ''
}

function payloadErrors(payload) {
  const errors = payload?.errors
  if (Array.isArray(errors)) {
    const text = errors.map(errorTextOf).filter(Boolean).join('；')
    if (text !== '') return truncateDiagnostic(text, 1_000)
  }
  const message = errorTextOf(payload?.error) || errorTextOf(payload?.message)
  return message
}

function lastNonEmptyLine(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index].trim() !== '') return lines[index].trim()
  }
  return ''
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
 * 执行一次 `doubao model list --json`，始终 resolve，不抛异常。
 * @param {string} cliPath 已解析的可执行文件路径/命令名。
 * @param {{timeoutMs?:number, env?:NodeJS.ProcessEnv}} [options]
 * @returns {Promise<{code:number|null, signal:string|null, stdout:string, stderr:string, error?:Error, timedOut:boolean}>}
 */
function runModelList(cliPath, options = {}) {
  const timeoutMs = options.timeoutMs ?? MODEL_LIST_TIMEOUT_MS
  const env = options.env ?? process.env

  return new Promise(resolve => {
    let child
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let timeoutTimer
    let killTimer
    let forceTimer

    function finish(outcome) {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      clearTimeout(killTimer)
      clearTimeout(forceTimer)
      resolve(outcome)
    }

    function kill() {
      signalProcess(child, 'SIGTERM')
      killTimer = setTimeout(() => signalProcess(child, 'SIGKILL'), KILL_GRACE_MS)
      killTimer.unref?.()
    }

    try {
      child = spawn(cliPath, ['model', 'list', '--json'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      finish({ code: null, signal: null, stdout, stderr, error, timedOut: false })
      return
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      if (Buffer.byteLength(stdout, 'utf8') < STDOUT_MAX_BYTES) {
        stdout += chunk
        if (Buffer.byteLength(stdout, 'utf8') > STDOUT_MAX_BYTES) {
          stdout = truncateDiagnostic(stdout, STDOUT_MAX_BYTES)
        }
      }
    })
    child.stderr.on('data', chunk => {
      if (Buffer.byteLength(stderr, 'utf8') < STDERR_MAX_BYTES) {
        stderr += chunk
        if (Buffer.byteLength(stderr, 'utf8') > STDERR_MAX_BYTES) {
          stderr = truncateDiagnostic(stderr, STDERR_MAX_BYTES)
        }
      }
    })
    child.on('error', error => {
      finish({ code: null, signal: null, stdout, stderr, error, timedOut })
    })
    child.on('close', (code, signal) => {
      finish({ code, signal, stdout, stderr, timedOut })
    })

    timeoutTimer = setTimeout(() => {
      if (settled) return
      timedOut = true
      kill()
      // 即使 SIGTERM/SIGKILL 后 close 仍未触发，也兜底 resolve，避免请求挂起。
      forceTimer = setTimeout(() => {
        finish({ code: null, signal: 'SIGKILL', stdout, stderr, timedOut: true })
      }, KILL_GRACE_MS + 1_500)
      forceTimer.unref?.()
    }, timeoutMs)
    timeoutTimer.unref?.()
  })
}

/**
 * 拉取豆包模型列表。
 *
 * 入参可以是归一化配置对象（读取 `cliPath`），也可以直接传 cliPath 字符串。
 * 成功返回 `{ models, error: '' }`；任何失败都返回空数组与限长、可操作的错误，
 * 不抛异常，便于 HTTP 路由直接转成 JSON。
 *
 * @param {string | {cliPath?:string}} [cliPathOrConfig]
 * @param {{timeoutMs?:number, env?:NodeJS.ProcessEnv}} [options]
 * @returns {Promise<{models:Array<object>, error:string}>}
 */
export async function fetchDoubaoModels(cliPathOrConfig, options = {}) {
  const rawPath = typeof cliPathOrConfig === 'string'
    ? cliPathOrConfig
    : cliPathOrConfig && typeof cliPathOrConfig === 'object'
      ? cliPathOrConfig.cliPath
      : undefined
  const cliPath = resolveCliPath(rawPath)

  let run
  try {
    run = await runModelList(cliPath, options)
  } catch (error) {
    return {
      models: [],
      error: `读取豆包模型列表失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (run.error !== undefined) {
    if (run.error?.code === 'ENOENT') {
      return {
        models: [],
        error: `找不到豆包 CLI 可执行文件（${cliPath}）。请确认已安装并登录 doubao，或在设置页 / profile 中填写正确的命令路径 cliPath。`,
      }
    }
    return {
      models: [],
      error: `无法启动豆包 CLI（${cliPath}）：${run.error instanceof Error ? run.error.message : String(run.error)}`,
    }
  }

  if (run.timedOut) {
    const seconds = (options.timeoutMs ?? MODEL_LIST_TIMEOUT_MS) / 1000
    const label = Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)
    return { models: [], error: `读取豆包模型列表超时（${label} 秒），进程已终止；请确认豆包 CLI 可正常运行后重试。` }
  }

  const payload = findResultEvent(run.stdout) ?? findResultEvent(run.stderr)

  if (payload !== undefined) {
    if (payload.is_error === true) {
      const detail = payloadErrors(payload) || '豆包 CLI 返回了失败结果'
      const exitSuffix = run.code !== 0 ? `（退出码 ${run.code}）` : ''
      return { models: [], error: `${detail}${exitSuffix}` }
    }
    const models = parseModelList(payload)
    if (models.length > 0) return { models, error: '' }
    return { models: [], error: '豆包 CLI 返回了空的模型列表；请确认当前账号可用模型后重试。' }
  }

  const stderrLine = lastNonEmptyLine(run.stderr)
  const stdoutExcerpt = truncateDiagnostic(run.stdout.trim(), 300)
  const detail = stderrLine !== ''
    ? truncateDiagnostic(stderrLine, 300)
    : stdoutExcerpt
  const exitInfo = run.code !== null && run.code !== 0
    ? `豆包 CLI 异常退出（exit=${run.code}${run.signal ? `, signal=${run.signal}` : ''}）`
    : `未解析到模型列表结果（exit=${run.code ?? 'null'}）`
  return {
    models: [],
    error: `${exitInfo}${detail ? `：${detail}` : '；请确认 doubao 已登录且支持 model list --json'}`,
  }
}
