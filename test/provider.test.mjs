import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  apply,
  createDoubaoProvider,
  normalizeConfig,
  promptToText,
} from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fakeCli = path.join(here, 'fake-doubao.mjs')
chmodSync(fakeCli, 0o755)

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'dsh-subagent-doubao-'))
}

function request(prompt, signal) {
  return {
    cwd: process.cwd(),
    prompt: [{ type: 'text', text: prompt }],
    signal,
  }
}

test('promptToText 只拼接文本块，并把非文本块序列化兜底', () => {
  assert.equal(promptToText([
    { type: 'text', text: '第一段' },
    { type: 'text', text: '第二段' },
  ]), '第一段\n\n第二段')
  assert.equal(promptToText(['plain']), 'plain')
  assert.match(promptToText([{ type: 'image', data: 'x' }]), /"type":"image"/)
  assert.equal(promptToText(undefined), '')
})

test('provider 注册契约：外部一次性、无宿主能力、未继承上下文', async () => {
  let registered
  const ctx = {
    subagents: {
      registerProvider(provider) {
        registered = provider
        return () => {}
      },
    },
  }
  apply(ctx, { cliPath: fakeCli, timeoutSeconds: 30 })
  assert.equal(registered.name, 'doubao')
  assert.equal(registered.continuable, undefined)
  assert.equal(typeof registered.start, 'function')
  assert.equal(registered.inheritsParentContext, false)
  assert.deepEqual(registered.capabilities, {
    agentOptions: false,
    agentPreset: false,
    outputSchema: false,
    depthLimit: false,
  })
})

test('真实子进程：把 prompt 写入 stdin，并把 CLI 最终答复映射为 SubagentResult', async () => {
  const dir = tempDir()
  try {
    const capture = path.join(dir, 'capture.json')
    const provider = createDoubaoProvider({
      cliPath: fakeCli,
      model: 'seed-2-2-preview',
      effort: 'high',
      permissionMode: 'ask_risky',
      timeoutSeconds: 30,
      extraArgs: ['--extra', 'value'],
    }, { env: { ...process.env, FAKE_DOUBAO_CAPTURE: capture } })

    const run = await provider.start(request('帮我总结这个目录'))
    assert.match(run.id, /^[0-9a-f-]{36}$/)
    const result = await run.result
    assert.deepEqual(result, {
      output: [{ type: 'text', text: '豆包回复：帮我总结这个目录' }],
      stopReason: 'completed',
    })
    const observed = JSON.parse(readFileSync(capture, 'utf8'))
    assert.equal(observed.prompt, '帮我总结这个目录')
    assert.deepEqual(observed.args, [
      '-C', process.cwd(), '-p', '-',
      '--model', 'seed-2-2-preview',
      '--effort', 'high',
      '--permission-mode', 'ask_risky',
      '--output-format', 'stream-json',
      '--extra', 'value',
    ])
    await run.dispose()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI 返回错误结果时映射为 error + diagnostic', async () => {
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
    env: { ...process.env, FAKE_DOUBAO_MODE: 'error' },
  })
  const run = await provider.start(request('触发错误'))
  const result = await run.result
  assert.equal(result.stopReason, 'error')
  assert.equal(result.output[0].text, '超出最大轮数')
  assert.match(result.diagnostic, /超出最大轮数/)
  assert.match(result.diagnostic, /exit=1/)
  await run.dispose()
})

test('CLI 退出码非零时即使 stdout 看起来成功也按失败处理', async () => {
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
    env: { ...process.env, FAKE_DOUBAO_MODE: 'success-exit-1' },
  })
  const run = await provider.start(request('exit code'))
  const result = await run.result
  assert.equal(result.stopReason, 'error')
  assert.match(result.diagnostic, /exit=1/)
  await run.dispose()
})

test('找不到 CLI 时给出可操作诊断而不是抛出未捕获异常', async () => {
  const provider = createDoubaoProvider({
    cliPath: '/definitely/not/a/doubao-cli',
    timeoutSeconds: 30,
  })
  const run = await provider.start(request('he'))
  const result = await run.result
  assert.equal(result.stopReason, 'error')
  assert.match(result.diagnostic, /找不到豆包 CLI/)
  assert.match(result.diagnostic, /cliPath/)
  await run.dispose()
})

test('不可解析输出与空输出都给出 diagnostic', async () => {
  for (const mode of ['garbage', 'empty']) {
    const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
      env: { ...process.env, FAKE_DOUBAO_MODE: mode },
    })
    const run = await provider.start(request('无效输出'))
    const result = await run.result
    assert.equal(result.stopReason, 'error')
    assert.ok(result.diagnostic.length > 0)
    await run.dispose()
  }
})

test('超时会终止进程并返回 error 诊断', async () => {
  const provider = createDoubaoProvider({
    cliPath: fakeCli,
    timeoutSeconds: 0.25,
  }, {
    env: { ...process.env, FAKE_DOUBAO_MODE: 'sleep' },
  })
  const run = await provider.start(request('超时测试'))
  const startedAt = Date.now()
  const result = await run.result
  assert.equal(result.stopReason, 'error')
  assert.match(result.diagnostic, /超时/)
  assert.ok(Date.now() - startedAt < 2_000)
  await run.dispose()
})

test('AbortSignal 会取消运行并返回 aborted', async () => {
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
    env: { ...process.env, FAKE_DOUBAO_MODE: 'sleep' },
  })
  const controller = new AbortController()
  const run = await provider.start(request('取消测试', controller.signal))
  await new Promise(resolve => setTimeout(resolve, 150))
  controller.abort()
  const result = await run.result
  assert.equal(result.stopReason, 'aborted')
  assert.equal(result.output.length, 0)
  await run.dispose()
})

test('dispose 可重复调用并等待子进程清理', async () => {
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 }, {
    env: { ...process.env, FAKE_DOUBAO_MODE: 'sleep' },
  })
  const run = await provider.start(request('dispose 测试'))
  await new Promise(resolve => setTimeout(resolve, 150))
  await Promise.all([run.dispose(), run.dispose()])
  const result = await run.result
  assert.equal(result.stopReason, 'aborted')
})

test('空提示词或超长提示词在启动阶段被拒绝', async () => {
  const provider = createDoubaoProvider({ cliPath: fakeCli, timeoutSeconds: 30 })
  await assert.rejects(() => provider.start(request('   ')), /非空/)
  const tooLong = '豆'.repeat(262_001)
  await assert.rejects(() => provider.start(request(tooLong)), /提示词过长/)
})

test('归一化配置对象可以作为 createDoubaoProvider 的入参', () => {
  const config = normalizeConfig({ cliPath: fakeCli })
  assert.equal(config.cliPath, fakeCli)
  assert.equal(createDoubaoProvider(config).name, 'doubao')
})
