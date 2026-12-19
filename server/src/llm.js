import { modelEvents } from '../../shared/events.mjs';

// OpenAI 兼容的对话补全客户端（流式），通过全局 fetch 调用。
// 兼容：智谱 GLM / DeepSeek / OpenAI / Moonshot / 本地 Ollama (/v1) 等。

/**
 * 逐块产出 delta 文本。
 * signal 用于在客户端断开或超时时中止上游请求——否则下游已走、上游连接还会
 * 一直读到模型收敛，白白占用并发与额度。
 */
export async function* chatStream({
  baseUrl, apiKey, model, messages,
  temperature = 0.6, maxTokens = 4096, signal, onUsage,
}) {
  const url = String(baseUrl || '').replace(/\/+$/, '') + '/chat/completions';
  const res = await fetch(url, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: true,
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    if (/context_length_exceeded|input_too_long|maximum context length/i.test(t)) {
      throw new Error('输入超过当前模型的上下文窗口，请缩小划选范围或切换到更大窗口的模型。');
    }
    throw new Error(`模型服务返回 ${res.status}：${t.slice(0, 400)}`);
  }
  if (!res.body) throw new Error('模型服务未返回流式响应体');

  for await (const event of modelEvents(res.body)) {
    if (event === '[DONE]') return;
    if (event.usage) onUsage?.(event.usage);
    if (event.error) throw new Error(event.error.message || '模型服务返回错误，请重试。');
    const choice = event.choices?.[0];
    const text = choice?.delta?.content;
    if (typeof text === 'string' && text) yield text;
    if (choice?.finish_reason) return;
  }
  throw new Error('模型回答提前断开，请重试。');
}

export async function chatOnce(cfg, messages, maxTokens = 32) {
  let out = '';
  for await (const t of chatStream({ ...cfg, messages, maxTokens, temperature: 0 })) out += t;
  return out;
}
