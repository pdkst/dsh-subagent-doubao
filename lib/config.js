/**
 * 豆包子智能体配置的默认值与校验。
 *
 * 配置是注入到 DSH Host 的普通对象；没有额外运行时依赖，因此这里手写校验，
 * 而不是引入 schemastery。校验失败会在插件激活时直接抛错。
 */

export const DEFAULT_CONFIG = Object.freeze({
  providerName: 'doubao',
  cliPath: 'doubao',
  model: '',
  effort: '',
  permissionMode: 'always_allow',
  timeoutSeconds: 900,
  extraArgs: Object.freeze([]),
})

export const EFFORT_IDS = Object.freeze([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
])

export const PERMISSION_MODES = Object.freeze([
  'ask_always',
  'ask_risky',
  'always_allow',
])

const EFFORTS = new Set(EFFORT_IDS)
const MODES = new Set(PERMISSION_MODES)

function configObject(raw) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('subagent-doubao: config 必须是对象')
  }
  return raw
}

function stringValue(raw, key, fallback) {
  const value = raw[key]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') {
    throw new TypeError(`subagent-doubao: ${key} 必须是字符串`)
  }
  return value.trim()
}

/**
 * 归一化并校验插件配置。
 * @param {Record<string, unknown>} [raw] Loader 传入的原始 config。
 * @returns {typeof DEFAULT_CONFIG} 只读的完整配置。
 */
export function normalizeConfig(raw) {
  const input = configObject(raw)

  let providerName = stringValue(input, 'providerName', DEFAULT_CONFIG.providerName)
  if (providerName === '') providerName = DEFAULT_CONFIG.providerName
  if (!/^\S+$/.test(providerName)) {
    throw new TypeError('subagent-doubao: providerName 不能包含空白字符')
  }

  let cliPath = stringValue(input, 'cliPath', DEFAULT_CONFIG.cliPath)
  if (cliPath === '') cliPath = DEFAULT_CONFIG.cliPath

  const model = stringValue(input, 'model', DEFAULT_CONFIG.model)
  const effort = stringValue(input, 'effort', DEFAULT_CONFIG.effort)
  if (effort !== '' && !EFFORTS.has(effort)) {
    throw new TypeError(
      `subagent-doubao: effort 必须是以下值之一：${EFFORT_IDS.join(', ')}`,
    )
  }

  const permissionMode = stringValue(
    input,
    'permissionMode',
    DEFAULT_CONFIG.permissionMode,
  )
  if (!MODES.has(permissionMode)) {
    throw new TypeError(
      `subagent-doubao: permissionMode 必须是以下值之一：${PERMISSION_MODES.join(', ')}`,
    )
  }

  const timeoutValue = input.timeoutSeconds ?? DEFAULT_CONFIG.timeoutSeconds
  const timeoutSeconds = Number(timeoutValue)
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new TypeError('subagent-doubao: timeoutSeconds 必须是正数')
  }

  const extraValue = input.extraArgs ?? DEFAULT_CONFIG.extraArgs
  if (!Array.isArray(extraValue)) {
    throw new TypeError('subagent-doubao: extraArgs 必须是字符串数组')
  }
  const extraArgs = extraValue.map((item, index) => {
    if (typeof item !== 'string') {
      throw new TypeError(`subagent-doubao: extraArgs[${index}] 必须是字符串`)
    }
    return item
  })

  return Object.freeze({
    providerName,
    cliPath,
    model,
    effort,
    permissionMode,
    timeoutSeconds,
    extraArgs: Object.freeze(extraArgs),
  })
}
