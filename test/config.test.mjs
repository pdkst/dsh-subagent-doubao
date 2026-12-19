import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Config,
  DEFAULT_CONFIG,
  EFFORT_IDS,
  PERMISSION_MODES,
  normalizeConfig,
  unwrapVolatileDeep,
} from '../lib/config.js'

test('默认配置使用指定默认值并保持冻结', () => {
  const config = normalizeConfig()
  assert.equal(config.providerName, 'doubao')
  assert.equal(config.cliPath, 'doubao')
  assert.equal(config.model, 'seed-2-2-preview')
  assert.equal(config.effort, 'high')
  assert.equal(config.permissionMode, 'always_allow')
  assert.equal(config.timeoutSeconds, 900)
  assert.deepEqual(config.extraArgs, [])
  assert.equal(config.providerName, DEFAULT_CONFIG.providerName)
  assert.equal(config.cliPath, DEFAULT_CONFIG.cliPath)
  assert.equal(config.model, DEFAULT_CONFIG.model)
  assert.equal(config.effort, DEFAULT_CONFIG.effort)
  assert.equal(config.permissionMode, DEFAULT_CONFIG.permissionMode)
  assert.equal(config.timeoutSeconds, DEFAULT_CONFIG.timeoutSeconds)
  assert.deepEqual(config.extraArgs, DEFAULT_CONFIG.extraArgs)
  assert.ok(Object.isFrozen(config))
  assert.ok(Object.isFrozen(config.extraArgs))
})

test('归一化字符串并保留额外参数', () => {
  const config = normalizeConfig({
    providerName: ' my-doubao ',
    cliPath: ' /opt/homebrew/bin/doubao ',
    model: ' seed-2-2-preview ',
    effort: ' high ',
    permissionMode: 'ask_risky',
    timeoutSeconds: 120,
    extraArgs: ['--foo', 'bar'],
  })
  assert.equal(config.providerName, 'my-doubao')
  assert.equal(config.cliPath, '/opt/homebrew/bin/doubao')
  assert.equal(config.model, 'seed-2-2-preview')
  assert.equal(config.effort, 'high')
  assert.equal(config.permissionMode, 'ask_risky')
  assert.equal(config.timeoutSeconds, 120)
  assert.deepEqual(config.extraArgs, ['--foo', 'bar'])
})

test('拒绝非法 effort、permissionMode、超时与额外参数', () => {
  assert.throws(() => normalizeConfig({ effort: 'extreme' }), /effort/)
  assert.throws(() => normalizeConfig({ permissionMode: 'yolo' }), /permissionMode/)
  assert.throws(() => normalizeConfig({ timeoutSeconds: 0 }), /timeoutSeconds/)
  assert.throws(() => normalizeConfig({ timeoutSeconds: -1 }), /timeoutSeconds/)
  assert.throws(() => normalizeConfig({ timeoutSeconds: 'abc' }), /timeoutSeconds/)
  assert.throws(() => normalizeConfig({ extraArgs: '--foo' }), /extraArgs/)
  assert.throws(() => normalizeConfig({ extraArgs: [1] }), /extraArgs\[0\]/)
  assert.throws(() => normalizeConfig({ providerName: 'bad name' }), /providerName/)
  assert.throws(() => normalizeConfig({ cliPath: 42 }), /cliPath/)
  assert.throws(() => normalizeConfig([]), /config/)
})

test('支持显式留空 model 与 effort 以跟随模型默认', () => {
  const config = normalizeConfig({ model: '  ', effort: '' })
  assert.equal(config.model, '')
  assert.equal(config.effort, '')
})

test('normalizeConfig 能解包 volatile 活引用', () => {
  const raw = {
    providerName: { get: () => ' doubao-2 ' },
    cliPath: { get: () => ' /usr/local/bin/doubao ' },
    model: { get: () => ' seed-lite ' },
    effort: { get: () => 'medium' },
    permissionMode: { get: () => 'ask_always' },
    timeoutSeconds: { get: () => 300 },
    extraArgs: { get: () => [{ get: () => '--foo' }, { get: () => 'bar' }] },
  }
  assert.deepEqual(unwrapVolatileDeep(raw), {
    providerName: ' doubao-2 ',
    cliPath: ' /usr/local/bin/doubao ',
    model: ' seed-lite ',
    effort: 'medium',
    permissionMode: 'ask_always',
    timeoutSeconds: 300,
    extraArgs: ['--foo', 'bar'],
  })
  const config = normalizeConfig(raw)
  assert.equal(config.providerName, 'doubao-2')
  assert.equal(config.cliPath, '/usr/local/bin/doubao')
  assert.equal(config.model, 'seed-lite')
  assert.equal(config.effort, 'medium')
  assert.equal(config.permissionMode, 'ask_always')
  assert.equal(config.timeoutSeconds, 300)
  assert.deepEqual(config.extraArgs, ['--foo', 'bar'])
  assert.ok(Object.isFrozen(config))
})

test('Config schema 字段齐全、全部 volatile 且默认值与 DEFAULT_CONFIG 一致', () => {
  const fields = ['providerName', 'cliPath', 'model', 'effort', 'permissionMode', 'timeoutSeconds', 'extraArgs']
  assert.deepEqual(Object.keys(Config.dict).sort(), [...fields].sort())
  for (const key of fields) {
    assert.equal(Config.dict[key].meta.volatile, true, `${key} 必须是 volatile`)
    assert.equal(typeof Config.dict[key].meta.description, 'string')
    assert.ok(Config.dict[key].meta.description.length > 0, `${key} 必须有说明`)
  }
  const resolved = Config({})
  for (const key of fields) {
    assert.equal(typeof resolved[key].get, 'function', `${key} 默认值应是 volatile 活引用`)
  }
  const defaults = unwrapVolatileDeep(resolved)
  assert.equal(defaults.providerName, 'doubao')
  assert.equal(defaults.cliPath, 'doubao')
  assert.equal(defaults.model, 'seed-2-2-preview')
  assert.equal(defaults.effort, 'high')
  assert.equal(defaults.permissionMode, 'always_allow')
  assert.equal(defaults.timeoutSeconds, 900)
  assert.deepEqual(defaults.extraArgs, [])
})

test('Config schema 校验 effort、permissionMode、timeoutSeconds 与 extraArgs 范围', () => {
  assert.equal(Config({ model: 'seed-lite' }).model.get(), 'seed-lite')
  assert.equal(Config({ effort: '' }).effort.get(), '')
  for (const id of EFFORT_IDS) {
    assert.equal(Config({ effort: id }).effort.get(), id)
  }
  for (const mode of PERMISSION_MODES) {
    assert.equal(Config({ permissionMode: mode }).permissionMode.get(), mode)
  }
  assert.throws(() => Config({ effort: 'extreme' }), /effort|expected/)
  assert.throws(() => Config({ permissionMode: 'yolo' }), /permissionMode|expected/)
  assert.throws(() => Config({ timeoutSeconds: 5 }), /timeoutSeconds|>= 10/)
  assert.throws(() => Config({ timeoutSeconds: 4000 }), /timeoutSeconds|<= 3600/)
  const args = Config({ extraArgs: ['--foo', 'bar'] }).extraArgs.get()
  assert.deepEqual(args, ['--foo', 'bar'])
  assert.throws(() => Config({ extraArgs: [1] }), /extraArgs|string/)
})