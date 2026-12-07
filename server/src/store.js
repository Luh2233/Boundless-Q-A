// 简单的文件持久化：配置 / 文档元数据（含全文）/ 画布状态 / 上传的 PDF。
//
// 安全约定：
// - 所有对外可见的 ID 先过 ids.js 的白名单再拼路径（防目录穿越）；
// - apiKey 以 AES-256-GCM 加密后落盘（见 keyvault.js），旧版明文配置在读取时自动迁移。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidId, safePath, InvalidIdError } from './ids.js';
import { loadOrCreateSecret, encryptSecret, decryptSecret } from './keyvault.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 测试用临时目录覆盖，避免污染真实数据
const DATA = process.env.WUJIE_DATA_DIR
  ? path.resolve(process.env.WUJIE_DATA_DIR)
  : path.resolve(__dirname, '../data');
const DOCS = path.join(DATA, 'docs');
const UPLOADS = path.join(DATA, 'uploads');
const CONFIG = path.join(DATA, 'config.json');
const SECRET = path.join(DATA, '.secret');
const CHATGPT_SESSION = path.join(DATA, 'chatgpt.session');
const CHATGPT_LOGIN = path.join(DATA, 'chatgpt.login');
const configWrites = new Map();

const DEFAULT_CONFIG = {
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  apiKey: '',
  model: 'glm-4.6',
};

async function ensure() {
  await Promise.all([DOCS, UPLOADS].map(dir => fsp.mkdir(dir, { recursive: true })));
}

async function writeAtomically(file, content, options) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temporary, content, options);
    await fsp.rename(temporary, file);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

const docFile = id => safePath(DOCS, id, '.json');
const stateFile = id => safePath(DOCS, id, '.state.json');
const pdfFile = id => safePath(UPLOADS, id, '.pdf');

/* ---------------- 配置 ---------------- */

let secretPromise = null;
function secret() {
  if (!secretPromise) secretPromise = loadOrCreateSecret(SECRET);
  return secretPromise;
}

async function writeConfig({ baseUrl, model, apiKeyEnc, mode, chatgptModel, chatgptEffort }) {
  await ensure();
  const body = { baseUrl, model, apiKeyEnc: apiKeyEnc || '', mode, chatgptModel, chatgptEffort };
  await writeAtomically(CONFIG, JSON.stringify(body, null, 2), { encoding: 'utf8', mode: 0o600 });
}

async function readConfig() {
  await ensure();
  let raw = {};
  try {
    raw = JSON.parse(await fsp.readFile(CONFIG, 'utf8')) || {};
  } catch { /* 无配置或损坏，用默认值 */ }

  const baseUrl = typeof raw.baseUrl === 'string' && raw.baseUrl ? raw.baseUrl : DEFAULT_CONFIG.baseUrl;
  const model = typeof raw.model === 'string' && raw.model ? raw.model : DEFAULT_CONFIG.model;
  const prefs = {
    mode: raw.mode === 'chatgpt' ? 'chatgpt' : 'api',
    chatgptModel: raw.chatgptModel || '',
    chatgptEffort: raw.chatgptEffort || '',
  };

  const s = await secret();
  let apiKey = decryptSecret(raw.apiKeyEnc, s);

  // 旧版明文 apiKey：读到就迁移为密文，并抹掉明文
  if (!apiKey && typeof raw.apiKey === 'string' && raw.apiKey) {
    apiKey = raw.apiKey;
    await writeConfig({ baseUrl, model, ...prefs, apiKeyEnc: encryptSecret(apiKey, s) });
  }

  return { baseUrl, model, apiKey, ...prefs };
}

export const getConfig = () => queueWrite(configWrites, CONFIG, readConfig);

/** 对外响应用的投影：永不回传密钥本体。 */
export function redactConfig(cfg) {
  return {
    baseUrl: cfg.baseUrl, model: cfg.model, hasKey: !!cfg.apiKey, demo: cfg.mode === 'api' && !cfg.apiKey,
    mode: cfg.mode, chatgptModel: cfg.chatgptModel, chatgptEffort: cfg.chatgptEffort,
  };
}

export async function saveConfig(patch = {}) {
  return queueWrite(configWrites, CONFIG, async () => {
    const cur = await readConfig();
    const baseUrl = typeof patch.baseUrl === 'string' && patch.baseUrl ? patch.baseUrl : cur.baseUrl;
    const model = typeof patch.model === 'string' && patch.model ? patch.model : cur.model;
    const apiKey = patch.clearKey ? '' : (typeof patch.apiKey === 'string' && patch.apiKey.trim()) || cur.apiKey;
    const next = {
      baseUrl, model, apiKey,
      mode: patch.mode ?? cur.mode,
      chatgptModel: patch.chatgptModel ?? cur.chatgptModel,
      chatgptEffort: patch.chatgptEffort ?? cur.chatgptEffort,
    };
    await writeConfig({ ...next, apiKeyEnc: encryptSecret(apiKey, await secret()) });
    return next;
  });
}

async function readProtectedJson(file) {
  try {
    const stored = await fsp.readFile(file, 'utf8');
    return JSON.parse(decryptSecret(stored, await secret()));
  } catch {
    return null;
  }
}

async function writeProtectedJson(file, value) {
  await ensure();
  await writeAtomically(file, encryptSecret(JSON.stringify(value), await secret()), { mode: 0o600 });
}

export const readChatGPTSession = () => readProtectedJson(CHATGPT_SESSION);
export const writeChatGPTSession = session => writeProtectedJson(CHATGPT_SESSION, session);
export const readChatGPTLogin = () => readProtectedJson(CHATGPT_LOGIN);
export const writeChatGPTLogin = login => writeProtectedJson(CHATGPT_LOGIN, login);

/* ---------------- 文档 ---------------- */

export async function saveUpload(id, buf) {
  await ensure();
  await writeAtomically(pdfFile(id), buf);
}

export function uploadPath(id) {
  return pdfFile(id);
}

export async function saveDocMeta(doc, { requireUpload = false } = {}) {
  const file = docFile(doc?.id); // 非法 ID 直接抛，不写入任何位置
  return queueWrite(stateWrites, doc.id, async () => {
    await ensure();
    if (requireUpload && !await uploadStat(doc.id)) return false;
    await writeAtomically(file, JSON.stringify({ ...doc, updatedAt: Date.now() }), 'utf8');
    return true;
  });
}

export async function getDoc(id) {
  const file = docFile(id); // 非法 ID 抛 InvalidIdError，交由路由转 400
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

const digestId = /^[a-f0-9]{64}$/;
const legacyMatches = new Map();
const uploadWrites = new Map();

async function matchesLegacyUpload(file, buffer) {
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile() || stat.size !== buffer.length) return false;
    let offset = 0;
    for await (const chunk of fs.createReadStream(file)) {
      if (!chunk.equals(buffer.subarray(offset, offset + chunk.length))) return false;
      offset += chunk.length;
    }
    return offset === buffer.length;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function findLegacyUpload(buffer, digest) {
  for (const file of await fsp.readdir(UPLOADS)) {
    if (!file.endsWith('.pdf')) continue;
    const id = file.slice(0, -4);
    if (!isValidId(id) || digestId.test(id)) continue;
    const target = pdfFile(id);
    if (await matchesLegacyUpload(target, buffer)) {
      const stat = await uploadStat(id);
      if (stat) {
        legacyMatches.set(digest, { id, size: stat.size, modified: stat.mtimeMs });
        return id;
      }
    }
  }
  return null;
}

async function uploadStat(id) {
  try {
    const stat = await fsp.stat(pdfFile(id));
    return stat.isFile() ? stat : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function importUpload(buffer) {
  const digest = createHash('sha256').update(buffer).digest('hex');
  return queueWrite(uploadWrites, digest, async () => {
    if (await uploadStat(digest)) return { id: digest, duplicate: true };
    const cached = legacyMatches.get(digest);
    if (cached) {
      const stat = await uploadStat(cached.id);
      if (stat?.size === cached.size && stat.mtimeMs === cached.modified) return { id: cached.id, duplicate: true };
      legacyMatches.delete(digest);
    }
    await ensure();
    const legacyId = await findLegacyUpload(buffer, digest);
    if (legacyId) return { id: legacyId, duplicate: true };
    await writeAtomically(pdfFile(digest), buffer);
    return { id: digest, duplicate: false };
  });
}

export async function listDocs({ withHistory = false } = {}) {
  await ensure();
  const files = (await fsp.readdir(DOCS)).filter(f => f.endsWith('.json') && !f.endsWith('.state.json'));
  const docs = [];
  for (const f of files) {
    // 目录里可能残留非本系统命名的文件，逐个过白名单
    const id = f.slice(0, -'.json'.length);
    if (!isValidId(id)) continue;
    try {
      const d = JSON.parse(await fsp.readFile(path.join(DOCS, f), 'utf8'));
      const state = withHistory ? await getState(id) : null;
      if (withHistory && !state?.cards?.length) continue;
      docs.push({ id: d.id, title: d.title, numPages: d.pages?.length || 0, updatedAt: state?.savedAt || d.updatedAt || 0 });
    } catch { /* 跳过坏文件 */ }
  }
  docs.sort((a, b) => b.updatedAt - a.updatedAt);
  return docs;
}

const stateWrites = new Map();

async function queueWrite(queue, id, action) {
  const write = (queue.get(id) ?? Promise.resolve()).then(action);
  const tail = write.then(() => {}, () => {});
  queue.set(id, tail);
  try {
    return await write;
  } finally {
    if (queue.get(id) === tail) queue.delete(id);
  }
}

export async function deleteDoc(id) {
  const targets = [docFile(id), stateFile(id), pdfFile(id)];
  await queueWrite(stateWrites, id, async () => {
    for (const file of targets) await fsp.rm(file, { force: true });
  });
}

export async function saveState(id, state) {
  const file = stateFile(id);
  return queueWrite(stateWrites, id, async () => {
    try {
      await fsp.access(docFile(id));
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
    await writeAtomically(file, JSON.stringify({ ...state, savedAt: Date.now() }), 'utf8');
    return true;
  });
}

export async function getState(id) {
  const file = stateFile(id);
  await stateWrites.get(id);
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/* ---------------- 静态托管 ---------------- */

export function staticDir() {
  return path.resolve(__dirname, '../../client/dist');
}

export function distExists() {
  return fs.existsSync(staticDir());
}

export { isValidId, InvalidIdError };
