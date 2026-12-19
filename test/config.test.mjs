import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'

test('默认配置使用 doubao provider、always_allow 和 900 秒超时', () => {
  const config = normalizeConfig()
  assert.equal(config.providerName, DEFAULT_CONFIG.providerName)
  assert.equal(config.cliPath, 'doubao')
  assert.equal(config.model, '')
  assert.equal(config.effort, '')
  assert.equal(config.permissionMode, 'always_allow')
  assert.equal(config.timeoutSeconds, 900)
  assert.deepEqual(config.extraArgs, [])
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
