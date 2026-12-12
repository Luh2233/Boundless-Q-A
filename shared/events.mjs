// All three endpoints use one JSON value per data line, plus optional [DONE].
// Split only the new bytes, so a large event fragmented into tiny chunks stays linear.
export async function* modelEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const fragments = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const text = done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });
      const lines = text.split(/[\r\n]/);
      for (let i = 0; i < lines.length - 1; i++) {
        fragments.push(lines[i]);
        const line = fragments.join('').trim();
        fragments.length = 0;
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') { yield data; return; }
        let event;
        try { event = JSON.parse(data); } catch { continue; }
        if (event && typeof event === 'object') yield event;
      }
      if (done) break;
      if (lines.at(-1)) fragments.push(lines.at(-1));
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
