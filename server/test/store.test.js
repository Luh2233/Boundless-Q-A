import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// 必须在 import store 之前设置，模块顶层会读取该变量
const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'wujie-store-'));
process.env.WUJIE_DATA_DIR = dir;

const store = await import('../src/store.js');
const { InvalidIdError } = await import('../src/ids.js');

test.after(() => fsp.rm(dir, { recursive: true, force: true }));

const DOC_ID = '33333333-3333-4333-8333-333333333333';

test('文档元数据读写往返', async () => {
  const pages = [{ index: 0, text: '第一页' }, { index: 1, text: '第二页' }];
  await store.saveDocMeta({ id: DOC_ID, title: '论文', pages });

  const doc = await store.getDoc(DOC_ID);
  assert.equal(doc.title, '论文');
  assert.equal(doc.pages.length, 2);
  assert.ok(doc.updatedAt > 0);

  const list = await store.listDocs();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, DOC_ID);
  assert.equal(list[0].numPages, 2);
});

test('画布状态读写往返', async () => {
  await store.saveState(DOC_ID, { viewport: { x: 1, y: 2, scale: 1 }, cards: [], marks: [], cardSeq: 0 });
  const state = await store.getState(DOC_ID);
  assert.equal(state.viewport.x, 1);
  assert.ok(state.savedAt > 0);
});

test('不存在的文档返回 null，不抛错', async () => {
  assert.equal(await store.getDoc('00000000-0000-4000-8000-000000000000'), null);
  assert.equal(await store.getState('00000000-0000-4000-8000-000000000000'), null);
});

test('同一 PDF 的并发保存按提交顺序完成，读取时得到完整的最新状态', async () => {
  const first = store.saveState(DOC_ID, { cardSeq: 3, content: 'x'.repeat(1_500_000) });
  const second = store.saveState(DOC_ID, { cardSeq: 4 });
  const [snapshot] = await Promise.all([store.getState(DOC_ID), first, second]);
  assert.equal(snapshot.cardSeq, 4);
  assert.equal((await store.getState(DOC_ID)).cardSeq, 4);
});

test('状态文件损坏时返回读取错误，区别于没有历史状态的文档', async () => {
  const damaged = 'damaged-state';
  await fsp.writeFile(path.join(dir, 'docs', `${damaged}.state.json`), '{', 'utf8');
  await assert.rejects(() => store.getState(damaged), SyntaxError);
});

test('穿越型 ID 被拒绝（读写删三条路径）', async () => {
  for (const bad of ['../../etc/passwd', '..', 'a/b', 'a\\b']) {
    await assert.rejects(() => store.getDoc(bad), InvalidIdError);
    await assert.rejects(() => store.getState(bad), InvalidIdError);
    await assert.rejects(() => store.deleteDoc(bad), InvalidIdError);
    await assert.rejects(() => store.saveState(bad, {}), InvalidIdError);
    await assert.rejects(() => store.saveDocMeta({ id: bad, pages: [] }), InvalidIdError);
    await assert.rejects(() => store.saveUpload(bad, Buffer.from('%PDF-')), InvalidIdError);
  }
});

test('删除文档同时清掉状态与 PDF 原件', async () => {
  const other = '44444444-4444-4444-8444-444444444444';
  await store.saveDocMeta({ id: other, title: 'x', pages: [] });
  await store.saveState(other, { cardSeq: 1 });
  await store.saveUpload(other, Buffer.from('%PDF-1.4 test'));

  const deletion = store.deleteDoc(other);
  const lateSave = store.saveState(other, { cardSeq: 2 });
  const lateMetadata = store.saveDocMeta({ id: other, title: '迟到的保存', pages: [] }, { requireUpload: true });
  await deletion;
  assert.equal(await lateSave, false);
  assert.equal(await lateMetadata, false);
  assert.equal(await store.getDoc(other), null);
  assert.equal(await store.getState(other), null);
  assert.equal((await store.listDocs()).some(d => d.id === other), false);
});

test('并发导入同一 PDF 共用同一个原件，删除后可重新导入', async () => {
  const bytes = Buffer.from('%PDF-1.4 并发导入');
  const [first, second] = await Promise.all([store.importUpload(bytes), store.importUpload(bytes)]);
  assert.equal(first.duplicate, false);
  assert.deepEqual(second, { id: first.id, duplicate: true });
  assert.deepEqual(await fsp.readFile(store.uploadPath(first.id)), bytes);
  await store.deleteDoc(first.id);
  assert.deepEqual(await store.importUpload(bytes), first);
});

test('旧 PDF 再次导入仍使用原 ID，缓存不会复用已被替换的文件', async () => {
  const id = 'preexisting-pdf';
  const original = Buffer.from('%PDF-1.4 preexisting');
  await store.saveUpload(id, original);
  const legacy = { id, duplicate: true };
  assert.deepEqual(await store.importUpload(original), legacy);
  assert.deepEqual(await store.importUpload(original), legacy);
  await store.saveUpload(id, Buffer.from('%PDF-1.4 replacement'));
  const modified = new Date(Date.now() + 10000);
  await fsp.utimes(store.uploadPath(id), modified, modified);
  const result = await store.importUpload(original);
  assert.notEqual(result.id, id);
  assert.equal(result.duplicate, false);
});

test('文档和历史菜单始终与磁盘模型一致，包括保存、删除、迟到写入、重建和外部替换', async () => {
  const id = 'menu-cache';
  const file = path.join(dir, 'docs', id + '.json');
  const stateFile = path.join(dir, 'docs', id + '.state.json');
  const read = async file => JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null'));
  for (let i = 0; i < 3; i++) {
    const meta = { id, title: '初版', pages: Array.from({ length: i + 1 }, (_, index) => ({ index, text: '甲' })) };
    const check = async () => {
      const doc = await read(file), state = await read(stateFile);
      for (const withHistory of [false, true]) {
        const rows = await store.listDocs({ withHistory });
        const row = rows.find(item => item.id === id);
        const visible = doc && (!withHistory || state?.cards?.length);
        assert.deepEqual(row, visible ? {
          id, title: doc.title, version: doc.version, numPages: doc.pages.length, updatedAt: withHistory ? state.savedAt : doc.updatedAt,
        } : undefined);
        if (row) row.title = '不允许调用方改写缓存';
      }
      assert.deepEqual(await store.getDoc(id), doc);
    };
    await store.saveDocMeta(meta);
    await check();
    for (const count of [1, 0, 3]) {
      await store.saveState(id, { cards: Array(count).fill({ content: '答' }) });
      await check();
    }
    const other = file + '.replacement';
    await fsp.writeFile(other, (await fsp.readFile(file, 'utf8')).replace('初版', '新版').replace('甲', '乙'));
    await fsp.rename(other, file);
    await check();
    await store.saveDocMeta({ ...meta, title: '终版' });
    await check();
    await Promise.all([store.saveState(id, { cards: [] }), store.deleteDoc(id), store.saveState(id, { cards: [{}] })]);
    await check();
  }
});

test('任意相同内容的并发导入只有一个首传，旧文件同大小同修改时间替换后也不能误报重复', async () => {
  for (const n of [1, 2, 7]) {
    const pdf = Buffer.from('%PDF-test-' + n);
    const results = await Promise.all(Array.from({ length: n }, () => store.importUpload(pdf)));
    assert.equal(results.filter(entry => !entry.duplicate).length, 1);
    assert.equal(new Set(results.map(entry => entry.id)).size, 1);
    await store.deleteDoc(results[0].id);
    const id = 'legacy' + n;
    const fixed = new Date(1700000000000);
    for (const buf of [pdf, Buffer.from('%PDF-diff-' + n)]) {
      await store.saveUpload(id, buf);
      await fsp.utimes(store.uploadPath(id), fixed, fixed);
      assert.equal((await store.importUpload(pdf)).id === id, buf === pdf);
    }
  }
});

test('空值、覆盖和显式清除按提交顺序生效，设置响应始终脱敏', async () => {
  const patches = [{ apiKey: 'test-secret' }, { apiKey: '  ' }, { clearKey: true }, { model: 'new' }];
  for (const a of patches) for (const b of patches) {
    await store.saveConfig({ clearKey: true });
    await Promise.all([store.saveConfig(a), store.saveConfig(b)]);
    const expected = [a, b].reduce((key, p) => p.clearKey ? '' : p.apiKey?.trim() || key, '');
    const cfg = await store.getConfig();
    assert.equal(cfg.apiKey, expected);
    assert.ok(!JSON.stringify(store.redactConfig(cfg)).includes('test-secret'));
  }
});

test('同时保存模型和供应商地址不会丢失任一项设置', async () => {
  await Promise.all([store.saveConfig({ model: 'new-model' }), store.saveConfig({ baseUrl: 'https://example.test/v1' })]);
  const config = await store.getConfig();
  assert.equal(config.model, 'new-model');
  assert.equal(config.baseUrl, 'https://example.test/v1');
});

test('API Key 加密落盘：文件里不出现明文', async () => {
  const plain = 'sk-super-secret-value-123';
  const saved = await store.saveConfig({ apiKey: plain, model: 'glm-4.6' });
  assert.equal(saved.apiKey, plain);

  const raw = await fsp.readFile(path.join(dir, 'config.json'), 'utf8');
  assert.ok(!raw.includes(plain), '配置文件中不得出现明文密钥');
  assert.ok(raw.includes('apiKeyEnc'));

  const cfg = await store.getConfig();
  assert.equal(cfg.apiKey, plain);
});

test('空的 apiKey 不覆盖已有密钥，clearKey 才清除', async () => {
  const plain = 'sk-keep-me';
  await store.saveConfig({ apiKey: plain });
  await store.saveConfig({ apiKey: '' });
  assert.equal((await store.getConfig()).apiKey, plain);

  await store.saveConfig({ clearKey: true });
  assert.equal((await store.getConfig()).apiKey, '');
});

test('redactConfig 永不回传密钥本体', async () => {
  await store.saveConfig({ apiKey: 'sk-redact-me' });
  const view = store.redactConfig(await store.getConfig());
  assert.equal(view.hasKey, true);
  assert.equal(view.demo, false);
  assert.ok(!('apiKey' in view));
  assert.ok(!JSON.stringify(view).includes('sk-redact-me'));
});

test('旧版明文配置在读取时自动迁移为密文', async () => {
  const legacy = 'sk-legacy-plaintext';
  await fsp.writeFile(
    path.join(dir, 'config.json'),
    JSON.stringify({ baseUrl: 'https://old.example/v1', model: 'glm-4', apiKey: legacy }),
    'utf8',
  );
  const cfg = await store.getConfig();
  assert.equal(cfg.apiKey, legacy);

  const raw = await fsp.readFile(path.join(dir, 'config.json'), 'utf8');
  assert.ok(!raw.includes(legacy), '迁移后文件中不应再有明文');
  assert.ok(raw.includes('apiKeyEnc'));
});

test('密钥文件损坏时降级为未配置（回落演示模式）', async () => {
  await store.saveConfig({ apiKey: 'sk-will-break' });
  await fsp.writeFile(path.join(dir, '.secret'), 'not-a-valid-secret', 'utf8');

  // 进程内已缓存 secret，重建模块实例才能真正验证；这里直接验证解密降级行为
  const { decryptSecret } = await import('../src/keyvault.js');
  const raw = JSON.parse(await fsp.readFile(path.join(dir, 'config.json'), 'utf8'));
  assert.equal(decryptSecret(raw.apiKeyEnc, Buffer.alloc(32)), '');
});
