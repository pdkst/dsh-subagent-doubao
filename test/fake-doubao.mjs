#!/usr/bin/env node
// 单元测试用的假豆包 CLI：记录收到的参数与 stdin，并按 FAKE_DOUBAO_MODE 返回不同结果。
import { writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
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

if (mode === 'sleep') {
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
