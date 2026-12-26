import { evaluate } from './evaluate.mjs';
import { vectorsFor, semanticRank, closeEncoder } from '../src/retrieval/semantic.js';

try {
  for (const mode of ['baseline', 'keyword', 'semantic', 'hybrid']) {
    const rank = async (doc, index, q) => {
      const vectors = await vectorsFor(doc, index)?.ready;
      if (!vectors) throw new Error('未加载本地 E5。无需额外模型的对照请运行 node server/fixtures/baselines.mjs。');
      if (mode === 'hybrid') return vectors;
      return { ...(await semanticRank(vectors, q)), only: mode === 'semantic' };
    };
    const result = await evaluate(['baseline', 'keyword'].includes(mode) ? null : rank, mode);
    console.log(mode, JSON.stringify(result.counts));
    if (mode === 'hybrid') {
      console.log('未命中', JSON.stringify(result.failures));
      const c = result.counts;
      if (
        c.local + c.branch !== 13 ||
        c.exact < 9 ||
        c.semantic < 8 ||
        c.cross < 8 ||
        c.missing !== 12 ||
        Object.values(c).reduce((a, b) => a + b, 0) - c.missing < 47
      )
        process.exitCode = 1;
    }
  }
} finally {
  closeEncoder();
}
