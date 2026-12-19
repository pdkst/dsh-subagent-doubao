import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../lib/config.js'
import {
  buildDoubaoArgs,
  parseDoubaoOutput,
  truncateDiagnostic,
  resolveCliPath,
} from '../lib/cli.js'

test('组装 CLI 参数：提示词走 stdin，-C 指向调用方工作目录', () => {
  const config = normalizeConfig({
    model: 'seed-2-2-preview',
    effort: 'high',
    permissionMode: 'ask_risky',
    extraArgs: ['--foo', 'bar'],
  })
  assert.deepEqual(buildDoubaoArgs(config, '/tmp/work space'), [
    '-C',
    '/tmp/work space',
    '-p',
    '-',
    '--model',
    'seed-2-2-preview',
    '--effort',
    'high',
    '--permission-mode',
    'ask_risky',
    '--output-format',
    'stream-json',
    '--foo',
    'bar',
  ])
})

test('显式留空模型和 effort 时只带必需参数', () => {
  const config = normalizeConfig({ model: '', effort: '' })
  assert.deepEqual(buildDoubaoArgs(config, '/work'), [
    '-C',
    '/work',
    '-p',
    '-',
    '--permission-mode',
    'always_allow',
    '--output-format',
    'stream-json',
  ])
})

test('解析成功 JSON，包括嵌套的文本内容', () => {
  assert.deepEqual(
    parseDoubaoOutput(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: { type: 'text', content: 'OK' },
    })),
    { ok: true, text: 'OK' },
  )
  assert.deepEqual(
    parseDoubaoOutput(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: { type: 'text', content: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }] },
    })),
    { ok: true, text: 'AB' },
  )
})

test('解析 stream-json 多行输出中的最后一个 result', () => {
  const lines = [
    JSON.stringify({ type: 'init', session_id: 's1' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '中间' }] } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '最终答复' }),
  ].join('\n')
  assert.deepEqual(parseDoubaoOutput(lines), { ok: true, text: '最终答复' })
})

test('CLI 错误结果保留可读诊断，不把错误文本当成功答复', () => {
  const parsed = parseDoubaoOutput(JSON.stringify({
    type: 'result',
    subtype: 'error_max_turns',
    is_error: true,
    result: { type: 'text', content: '超出最大轮数' },
  }))
  assert.equal(parsed.ok, false)
  assert.equal(parsed.text, '超出最大轮数')
  assert.match(parsed.diagnostic, /超出最大轮数/)
})

test('空输出和不可解析输出返回错误诊断', () => {
  assert.equal(parseDoubaoOutput('').ok, false)
  const garbage = parseDoubaoOutput('not json')
  assert.equal(garbage.ok, false)
  assert.match(garbage.diagnostic, /无法解析/)
})

test('诊断文本按 UTF-8 字节截断且不切断多字节字符', () => {
  const text = '豆'.repeat(2_000) + '尾部'
  const truncated = truncateDiagnostic(text, 200)
  assert.ok(Buffer.byteLength(truncated, 'utf8') <= 200)
  assert.ok(truncated.endsWith('[diagnostic truncated]'))
  assert.ok(!truncated.includes('\uFFFD'))
  assert.equal(truncateDiagnostic('短文本', 200), '短文本')
})

test('resolveCliPath 能解析显式路径、~ 路径与 PATH 中的命令', () => {
  assert.equal(resolveCliPath('/opt/homebrew/bin/doubao'), '/opt/homebrew/bin/doubao')
  assert.ok(resolveCliPath('~').startsWith('/'))
  const resolved = resolveCliPath('doubao')
  assert.ok(resolved === 'doubao' || resolved.endsWith('/doubao'))
  assert.equal(resolveCliPath(''), 'doubao')
})
