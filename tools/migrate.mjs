// Offline, single-session migration. Neither port exposes a backup reader or the normal app.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mergeHistory } from './merge-history.mjs'

const host = '127.0.0.1'
const origin = 'http://127.0.0.1:8787'
const old = 'http://127.0.0.1:5173'
const session = randomUUID()
const collectionsOnly = process.argv.includes('--collections')
const dir = join(homedir(), '.wujie', 'backups')
const html = await readFile(new URL('migrate.html', import.meta.url), 'utf8')
const script = await readFile(new URL('migration-ui.mjs', import.meta.url), 'utf8')
const bridge = '<!doctype html><meta charset="utf-8"><script type="module" src="/migration-ui.mjs"></script>'
const servers = []

async function handle(req, res) {
  const source = req.socket.localPort === 5173
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; frame-src " + old + '; frame-ancestors ' + (source ? origin : "'none'"))
  const send = (type, text, status = 200) => {
    res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' })
    res.end(text)
  }
  if (req.headers.host !== host + ':' + req.socket.localPort) return send('text/plain', '', 403)
  if (req.method === 'GET') {
    if (collectionsOnly && req.url === '/migration-ui.mjs') {
      return send('text/javascript', `if (parent !== window) parent.postMessage({ session: '${session}',
        legacy: localStorage.getItem('wujie-wenda:knowledge') }, '${origin}')`)
    }
    if (req.url === '/migration-ui.mjs') return send('text/javascript', script.replaceAll('SESSION_ID', session))
    if (source && req.url === '/read-' + session) return send('text/html', bridge)
    if (!source && req.url === '/merge') return send('text/html', html)
  }
  if (source || req.headers.origin !== origin || req.method !== 'POST' || req.url !== '/prepare-' + session)
    return send('text/plain', '', 404)
  try {
    const parts = []
    let size = 0
    for await (const part of req) {
      size += part.length
      if (size > 64 * 1024 * 1024) throw Error('记录过大，未写入。')
      parts.push(part)
    }
    const body = Buffer.concat(parts)
    const data = JSON.parse(body)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, 'history-' + Date.now() + '.json')
    await writeFile(path, body, { flag: 'wx', mode: 0o600 })
    if (!(await readFile(path)).equals(body)) throw Error('备份校验失败。')
    const plan = mergeHistory(data['5173'], data['8787'])
    console.log('备份已校验', path, plan.source, plan.target, plan.merged)
    send('application/json', JSON.stringify({ path, ...plan }))
  } catch (error) {
    send('application/json', JSON.stringify({ error: '未改动浏览器数据。' + error.message }), 400)
  }
}
for (const port of collectionsOnly ? [5173] : [8787, 5173]) {
  const server = createServer(handle)
  servers.push(server)
  server.on('error', err => {
    for (const s of servers) s.close()
    console.error('请先停止无界问答开发和生产服务，再运行迁移。', err.code)
    process.exitCode = 1
  })
  server.listen(port, host, () => {
    if (collectionsOnly) {
      console.log('用原浏览器预览旧收藏，临时入口两分钟后自动关闭。', origin + '/#recover-legacy=' + session)
      setTimeout(() => server.close(), 120_000).unref()
    }
    if (servers.length === 2 && servers.every(s => s.listening) && port === 5173)
      console.log('请用保存原记录的浏览器打开 ' + origin + '/merge，完成后按 Ctrl+C 退出。')
  })
}
