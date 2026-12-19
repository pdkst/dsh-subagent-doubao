/**
 * 豆包子智能体配置的默认值、schemastery schema 与校验。
 *
 * DSH 设置服务只会把 schema 里标了 `.volatile()` 的顶层字段投影成可编辑项，
 * 设置页通过 `configForms` 读取与写入这些字段；运行时 Loader 传进来的 volatile
 * 字段可能是活引用 `{ get(): value }`，读取前需要先解包。
 *
 * 归一化层仍然保留：单测/手工调用 apply 传入的普通对象，以及设置页写入的边界值，
 * 都在这里校验；非法值直接抛错，让插件激活或保存失败而不是悄悄带着错误配置运行。
 *
 * @module dsh-subagent-doubao/config
 */

import z from '@deepseek-ai/schemastery'

export const DEFAULT_CONFIG = Object.freeze({
  providerName: 'doubao',
  cliPath: 'doubao',
  model: 'seed-2-2-preview',
  effort: 'high',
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

/** 设置页可选的 effort 值：空字符串表示跟随模型默认档位。 */
export const EFFORT_OPTIONS = Object.freeze(['', ...EFFORT_IDS])

/** 数值字段的取值范围（schema 与设置页表单共用，归一化仍保留宽松的正数校验）。 */
export const CONFIG_LIMITS = Object.freeze({
  timeoutSeconds: Object.freeze({ min: 10, max: 3600 }),
})

/** 设置命名空间回退值（Loader 缺失 entry 时使用）。 */
export const SETTINGS_NAMESPACE_FALLBACK = 'dsh-subagent-doubao'

const EFFORTS = new Set(EFFORT_IDS)
const MODES = new Set(PERMISSION_MODES)

const timeout = CONFIG_LIMITS.timeoutSeconds

/**
 * 把字段标记为 volatile。schemastery 3.18.3+ 有 `.volatile()`；旧版本上退化为
 * 原样返回（宿主不支持 volatile 表单时也不会因此崩溃）。
 * @template T
 * @param {T} schema - 字段 schema。
 * @returns {T}
 */
export function asVolatile(schema) {
  return typeof schema?.volatile === 'function' ? schema.volatile() : schema
}

/**
 * 解开单层 volatile 活引用 `{ get(): T }`。
 * @param {unknown} value - 可能是活引用的值。
 * @returns {unknown}
 */
export function unwrapVolatile(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function' && !Array.isArray(value)) {
    return value.get()
  }
  return value
}

/**
 * 递归解开配置里的所有 volatile 活引用，得到普通可序列化对象。
 * @param {unknown} value - 原始值。
 * @returns {unknown}
 */
export function unwrapVolatileDeep(value) {
  if (value === null || typeof value !== 'object') return value
  if (typeof value.get === 'function' && !Array.isArray(value)) return unwrapVolatileDeep(value.get())
  if (Array.isArray(value)) return value.map(entry => unwrapVolatileDeep(entry))
  const source = value
  const out = {}
  for (const key of Object.keys(source)) out[key] = unwrapVolatileDeep(source[key])
  return out
}

/**
 * DSH 插件配置 schema。顶层字段全部标记 volatile，设置页才能读写它们。
 * 每个字段都带中文 description，设置表单会把它渲染成说明文字。
 */
export const Config = z.object({
  providerName: asVolatile(z.string().default(DEFAULT_CONFIG.providerName).description(
    '注册到 DSH 的 SubagentProvider 名称，也是 subagent_doubao 工具使用的 provider。一般无需修改；不能包含空白字符。',
  )),
  cliPath: asVolatile(z.string().default(DEFAULT_CONFIG.cliPath).description(
    '豆包 CLI 可执行文件的路径或命令名，默认 doubao。DSH 以 GUI 启动时 PATH 可能缺少 Homebrew，插件会自动补查 /opt/homebrew/bin、/usr/local/bin、~/.local/bin；仍找不到时请填写绝对路径。',
  )),
  model: asVolatile(z.string().default(DEFAULT_CONFIG.model).description(
    `传给 --model 的模型 ID，默认 ${DEFAULT_CONFIG.model}。可用值见 doubao model list --json；留空则不传 --model，使用豆包 CLI 当前账号的默认模型。`,
  )),
  effort: asVolatile(z.union(EFFORT_OPTIONS.map(level => z.const(level))).default(DEFAULT_CONFIG.effort).description(
    `推理强度，默认 ${DEFAULT_CONFIG.effort}。可选 none / minimal / low / medium / high / xhigh / max，留空则跟随模型自己的默认档位。`,
  )),
  permissionMode: asVolatile(z.union(PERMISSION_MODES.map(mode => z.const(mode))).default(DEFAULT_CONFIG.permissionMode).description(
    '传给 --permission-mode 的工具审批模式：ask_always = 每次询问；ask_risky = 仅风险操作询问；always_allow = 全部放行（默认）。非交互任务里需要豆包读写文件或执行命令时通常保持 always_allow。',
  )),
  timeoutSeconds: asVolatile(z.number().step(1).min(timeout.min).max(timeout.max).default(DEFAULT_CONFIG.timeoutSeconds).description(
    `单次豆包任务超时时间（秒），范围 ${timeout.min}–${timeout.max}，默认 ${DEFAULT_CONFIG.timeoutSeconds}。超时后终止 CLI 进程组并让子智能体以 error 结束。`,
  )),
  extraArgs: asVolatile(z.array(z.string()).default(DEFAULT_CONFIG.extraArgs).description(
    '追加给 doubao 命令的额外参数（高级用法），每个数组元素是一个独立 argv。不要用它重复指定 --output-format 或 -C。',
  )),
})

/**
 * 当前 Loader 条目的设置命名空间：`ctx.fiber.entry.options.id`，退化时用包名。
 * @param {any} ctx - 插件上下文。
 * @returns {string}
 */
export function settingsNamespaceOf(ctx) {
  const id = ctx?.fiber?.entry?.options?.id
  return typeof id === 'string' && id !== '' ? id : SETTINGS_NAMESPACE_FALLBACK
}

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
 * 归一化并校验插件配置。配置对象里的 volatile 活引用会先被递归解开。
 * @param {Record<string, unknown>} [raw] Loader 传入的原始 config。
 * @returns {typeof DEFAULT_CONFIG} 只读的完整配置。
 */
export function normalizeConfig(raw) {
  const input = configObject(unwrapVolatileDeep(raw))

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
      `subagent-doubao: effort 必须是以下值之一：${EFFORT_OPTIONS.join(', ')}`,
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