const source = 'http://127.0.0.1:5173'
const dest = 'http://127.0.0.1:8787'
const session = 'SESSION_ID'
function snapshot() {
  const keys = Object.keys(localStorage).sort().filter(k =>
    /^wujie-wenda:(question-canvas(:.+)?|conversations|active-conversation|knowledge(-maps)?|merged-5173|merged-legacy-v2)$/.test(k))
  return Object.fromEntries(keys.map(k => [k, localStorage.getItem(k)]))
}

export function commit(storage, before, writes) {
  const done = []
  try {
    for (const [key, value] of Object.entries(writes)) {
      if (storage.getItem(key) !== (before[key] ?? null)) throw Error('记录已更改，请重新预览。')
      storage.setItem(key, value)
      done.push(key)
    }
    for (const [key, value] of Object.entries({ ...before, ...writes })) {
      if (storage.getItem(key) !== value) throw Error('写入校验失败。')
    }
  } catch (error) {
    for (const key of done.reverse()) {
      if (storage.getItem(key) !== writes[key]) continue
      if (key in before) storage.setItem(key, before[key])
      else storage.removeItem(key)
    }
    throw error
  }
}

function start() {
  const report = document.querySelector('#report')
  const prepare = document.querySelector('#prepare')
  const apply = document.querySelector('#apply')
  const describe = s => s.chats + ' 个对话，' + s.cards + ' 张卡片，' + s.followups + ' 条追问，' + s.marks + ' 处标注，' + s.maps + ' 张导图，' + s.nodes + ' 个节点'
  const readSource = () => new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    const end = () => { clearTimeout(timer); frame.remove(); window.removeEventListener('message', receive) }
    const receive = event => {
      if (event.source !== frame.contentWindow || event.origin !== source || event.data?.session !== session) return
      end()
      resolve(event.data.data)
    }
    const timer = setTimeout(() => { end(); reject(Error('未读取到旧端口，请检查浏览器存储权限。')) }, 6000)
    window.addEventListener('message', receive)
    frame.hidden = true
    frame.src = source + '/read-' + session
    document.body.append(frame)
  })
  prepare.onclick = async () => {
    prepare.disabled = true
    try {
      const old = await readSource()
      const before = snapshot()
      const response = await fetch('/prepare-' + session, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 5173: old, 8787: before }),
      })
      const plan = await response.json()
      if (!response.ok) throw Error(plan.error)
      report.textContent = ['5173　' + describe(plan.source), '8787　' + describe(plan.target),
        '合并后　' + describe(plan.merged), '旧版收藏 ' + plan.legacyCount + ' 条，补回 ' + plan.recovered + ' 条', '另存冲突记录 ' + plan.conflicts + ' 项',
        '已核对本机备份　' + plan.path].join('\n')
      prepare.hidden = true
      if (!Object.keys(plan.writes).length) {
        report.textContent += '\n无需重复合并。'
        return
      }
      apply.hidden = false
      apply.onclick = async () => {
        apply.disabled = true
        try {
          if (JSON.stringify(await readSource()) !== JSON.stringify(old) || JSON.stringify(snapshot()) !== JSON.stringify(before))
            throw Error('预览后记录有变化，请刷新重试。')
          commit(localStorage, before, plan.writes)
          report.textContent += '\n合并完成，已逐项读回校验。旧端口记录保留。'
          apply.hidden = true
        } catch (error) {
          report.textContent += '\n合并未完成，请保留备份。' + error.message
        }
      }
    } catch (error) {
      report.textContent = error.message
      prepare.disabled = false
    }
  }
}
if (typeof window !== 'undefined') {
  if (location.origin === source && parent !== window) parent.postMessage({ session, data: snapshot() }, dest)
  if (location.origin === dest && parent === window) start()
}
