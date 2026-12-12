import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoGate, MEMO_MARKER, parseMemo, docContext, buildExplainMessages, buildFollowupMessages } from '../src/agent.js';
import { chatStream } from '../src/llm.js';
import { readKnowledgeOutput } from '../src/knowledge.js';

test('MEMO 的每种分块方式都与一次性截取等价，包括部分前缀、重叠前缀和空块', () => {
  for (let length = 0; length <= MEMO_MARKER.length; length++) {
    const text = '文-' + MEMO_MARKER.slice(0, length) + (length === MEMO_MARKER.length ? '私' : '');
    for (let mask = 0; mask < 2 ** (text.length - 1); mask++) {
      const gate = createMemoGate();
      let start = 0, visible = '';
      for (let i = 1; i <= text.length; i++) {
        if (i !== text.length && !(mask & (1 << (i - 1)))) continue;
        visible += gate.push(text.slice(start, i)) + gate.push('');
        start = i;
        assert.ok(text.split(MEMO_MARKER)[0].startsWith(visible));
      }
      assert.equal(visible + gate.finish(), text.split(MEMO_MARKER)[0]);
      assert.equal(gate.finish(), '');
      assert.equal(gate.full, text);
    }
  }
});

test('卡片关联只接受唯一的正安全整数或对应十进制字符串', () => {
  for (const bad of [null, true, false, [], [2], {}, '0x10', '4e0', -2, 0, 0.5, 2 ** 53]) {
    const data = { summary: '标题', related: [bad, 7, '7', '3', bad] };
    assert.deepEqual(parseMemo(MEMO_MARKER + JSON.stringify(data)).memo.related, [7, 3]);
  }
});

test('兼容接口的中文、表情和末行不受任意单个字节切点或换行风格影响', async t => {
  const answer = '你好🌊';
  const frame = 'data: ' + JSON.stringify({ choices: [{ delta: { content: answer } }] });
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const newline of ['\n', '\r', '\r\n']) {
    for (const end of ['data: [DONE]', 'data: {"choices":[{"finish_reason":"stop"}]}']) {
      const bytes = Buffer.from([': heartbeat', frame, end].join(newline));
      for (let i = 0; i <= bytes.length; i++) {
        fetch.mock.mockImplementationOnce(async () => new Response(new ReadableStream({
          start(c) { c.enqueue(bytes.subarray(0, i)); c.enqueue(bytes.subarray(i)); c.close(); },
        })));
        assert.deepEqual(await Array.fromAsync(chatStream({})), [answer]);
      }
    }
  }
  for (const end of ['', 'data: {"error":{"message":"服务异常"}}\ndata: [DONE]', 'data: {"choices":[']) {
    fetch.mock.mockImplementationOnce(async () => new Response(frame + '\n' + end));
    await assert.rejects(Array.fromAsync(chatStream({})), /提前断开|服务异常/);
  }
});

test('提炼的围栏、项目符号和改写开关互相独立，截断的 JSON 不入库', () => {
  const question = '日历的起源是什么？';
  const json = JSON.stringify({ reviewQuestion: question, points: ['观察天象'] });
  for (const rewrite of [false, true]) {
    for (const format of ['', 'json', 'markdown']) {
      for (const prefix of ['- ', '• ', '1、', '（一）', '1. ', '(2)']) {
        const text = format === 'json' ? json : '### 问题：' + question + '\n' + prefix + '观察天象';
        const output = format ? '```' + format + '\n' + text + '\n```' : text;
        assert.deepEqual(readKnowledgeOutput(output, '起源是什么', rewrite), {
          points: ['观察天象'], reviewQuestion: rewrite ? question : undefined,
        });
      }
    }
  }
  for (let i = 1; i < json.length; i++) assert.deepEqual(readKnowledgeOutput(json.slice(0, i), '?', true).points, []);
});

test('长文抽样有界，首尾、选中页和相邻页恰好出现一次且顺序不变', () => {
  for (const n of [1, 2, 59, 60, 61, 199, 200, 201, 762, 3000]) {
    const pages = Array.from({ length: n }, () => ({ text: '文'.repeat(10000) }));
    for (const page of [0, 1, 2, Math.ceil(n / 2), n - 1, n, n + 1]) {
      const text = docContext({ pages }, page);
      const ids = [...text.matchAll(/【第(\d+)页/g)].map(m => Number(m[1]));
      assert.deepEqual(ids, [...new Set(ids)].sort((a, b) => a - b));
      assert.ok(ids.length <= 65 && text.length < 55000);
      const required = page >= 1 && page <= n ? [page - 1, page, page + 1] : [];
      for (const i of [1, n, ...required]) if (i >= 1 && i <= n) assert.ok(text.includes('【第' + i + '页】'));
    }
  }
});

test('长 ID 和缺失的祖先或追问记录不能绕过消息上限或阻断提问', () => {
  for (const n of [0, 64, 65, 100000]) {
    const id = 'x'.repeat(n);
    const req = { question: '为什么', cardId: id, ancestors: [null, { id }], followups: [null] };
    for (const build of [buildExplainMessages, buildFollowupMessages]) {
      const text = build(null, req)[1].content;
      assert.ok(text.includes(req.question) && !text.includes('x'.repeat(65)));
    }
  }
});
