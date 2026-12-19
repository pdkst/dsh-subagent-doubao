#!/usr/bin/env node
// 单元测试用的假豆包 CLI：记录收到的参数与 stdin，并按 FAKE_DOUBAO_MODE 返回不同结果。
import { writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const chunks = []
// `model list` 等子命令可能以 stdin: 'ignore' 启动，此时 process.stdin 为 null。
if (process.stdin) {
  for await (const chunk of process.stdin) chunks.push(chunk)
}
const prompt = Buffer.concat(chunks).toString('utf8')
const capture = process.env.FAKE_DOUBAO_CAPTURE
if (capture) {
  writeFileSync(capture, JSON.stringify({ args, prompt }, null, 2))
}

const mode = process.env.FAKE_DOUBAO_MODE ?? 'success'

function successResult(text) {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: 'fake-session',
    result: { type: 'text', content: text },
    tool_calls: [],
  }
}

function modelListEvent(models, extra = {}) {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: { type: 'model_list', models },
    ...extra,
  }
}

const isModelList = args[0] === 'model' && args[1] === 'list'

if (isModelList) {
  // 模型列表专用模式：FAKE_DOUBAO_MODEL_MODE 优先；未设置时复用通用 FAKE_DOUBAO_MODE
  // （默认 success 映射为返回模型目录）。
  const modelMode = process.env.FAKE_DOUBAO_MODEL_MODE
    ?? (mode === 'success' ? 'models-success' : mode)

  if (modelMode === 'sleep') {
    setInterval(() => {}, 1_000)
  } else if (modelMode === 'garbage') {
    process.stdout.write('not json at all\n')
    process.stderr.write('model list garbage stderr\n')
    process.exitCode = 1
  } else if (modelMode === 'models-empty') {
    process.stdout.write(JSON.stringify(modelListEvent([])) + '\n')
  } else if (modelMode === 'models-error') {
    process.stdout.write(JSON.stringify({
      type: 'result',
      subtype: 'error',
      is_error: true,
      errors: ['模型服务暂时不可用（fake）'],
      result: { type: 'model_list', models: [] },
    }) + '\n')
    process.exitCode = 1
  } else if (modelMode === 'models-exit-1') {
    process.stderr.write('model list boom: exit 1\n')
    process.exitCode = 1
  } else {
    // 与真实 `doubao model list --json` 一致：result.result.models，
    // 包含账号默认模型与用户指定的插件默认模型 seed-2-2-preview。
    process.stdout.write(JSON.stringify(modelListEvent([
      {
        id: '9',
        name: 'Auto',
        is_default: true,
        efforts: ['low', 'medium', 'high'],
        default_effort: 'medium',
      },
      {
        id: 'seed-2-2-preview',
        name: 'Seed 2.2 Preview',
        is_default: false,
        efforts: ['low', 'medium', 'high'],
        default_effort: 'high',
      },
      {
        id: 'seed-lite',
        name: 'Seed Lite',
        is_default: false,
        efforts: ['low', 'medium'],
        default_effort: 'low',
      },
    ])) + '\n')
  }
} else if (mode === 'sleep') {
  setInterval(() => {}, 1_000)
} else if (mode === 'error') {
  process.stdout.write(JSON.stringify({
    type: 'result',
    subtype: 'error_max_turns',
    is_error: true,
    result: { type: 'text', content: '超出最大轮数' },
  }) + '\n')
  process.stderr.write('fake cli error\n')
  process.exitCode = 1
} else if (mode === 'success-exit-1') {
  process.stdout.write(JSON.stringify(successResult('看起来成功但退出码非零')) + '\n')
  process.exitCode = 1
} else if (mode === 'garbage') {
  process.stdout.write('not json at all\n')
  process.stderr.write('stderr-last-line\n')
} else if (mode === 'empty') {
  process.exitCode = 0
} else if (mode === 'stream-tools') {
  const emit = object => process.stdout.write(JSON.stringify(object) + '\n')
  emit({ type: 'system', subtype: 'init', session_id: 'fake-session' })
  emit({ type: 'stream_event', session_id: 'fake-session', message_id: 'm1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '我先读取文件' } } })
  emit({ type: 'assistant', session_id: 'fake-session', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '我先读取文件，然后运行命令。' }] } })
  emit({
    type: 'assistant',
    session_id: 'fake-session',
    message: {
      id: 'm1:tool_use:call-1',
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call-1', name: 'read_file', input: { path: '/tmp/a.txt' }, input_status: 'available' }],
    },
  })
  emit({
    type: 'user',
    session_id: 'fake-session',
    message: {
      id: 'm1:tool_result:call-1',
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call-1', is_error: false, content: [{ type: 'text', text: 'hello' }], content_status: 'available' }],
    },
  })
  emit({
    type: 'assistant',
    session_id: 'fake-session',
    message: {
      id: 'm1:tool_use:call-2',
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call-2', name: 'bash', input: { command: 'ls' }, input_status: 'available' }],
    },
  })
  emit({
    type: 'user',
    session_id: 'fake-session',
    message: {
      id: 'm1:tool_result:call-2',
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call-2', is_error: true, content: [{ type: 'text', text: 'boom' }], content_status: 'available' }],
    },
  })
  emit({ type: 'assistant', session_id: 'fake-session', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: '完成。' }] } })
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: 'fake-session',
    result: { type: 'text', content: '完成。' },
    log_id: 'log-1',
    message_id: 'm2',
  })
} else if (mode === 'blocks') {
  process.stdout.write(JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: {
      type: 'text',
      content: [
        { type: 'text', text: '第一段' },
        { type: 'text', text: '第二段' },
      ],
    },
  }) + '\n')
} else {
  process.stdout.write(JSON.stringify(successResult(`豆包回复：${prompt}`)) + '\n')
}
