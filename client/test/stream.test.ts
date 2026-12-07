import test from 'node:test'
import assert from 'node:assert/strict'
import { streamExplain } from '../src/api.ts'

test('收到终止帧后结束生成并释放连接，即使服务端尚未关闭响应', { timeout: 1000 }, async () => {
  const oldFetch = globalThis.fetch
  let cancelled = false
  const text = new TextEncoder().encode('data: {"type":"delta","text":"答案"}\n\ndata: {"type":"done"}\n\n')
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(text.slice(0, 27))
      controller.enqueue(text.slice(27))
    },
    cancel() { cancelled = true },
  }))
  try {
    const chunks: string[] = []
    await streamExplain({ sourceDesc: '测试', cards: [], ancestors: [] }, { onDelta: chunk => chunks.push(chunk) })
    assert.deepEqual(chunks, ['答案'])
    assert.ok(cancelled)
  } finally {
    globalThis.fetch = oldFetch
  }
})
