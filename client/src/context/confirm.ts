export interface ReadingPlan {
  token: string
  requests: number
  estimated: number
  batches: number
  characters: number
}

export function confirmReading(plan: ReadingPlan, signal?: AbortSignal) {
  return new Promise<string>((resolve) => {
    if (signal?.aborted) return resolve('cancel')
    const dialog = document.createElement('dialog')
    dialog.className = 'reading-confirm'
    const title = document.createElement('h3')
    title.textContent = '选段或指定材料超出当前模型的阅读范围'
    const description = document.createElement('p')
    description.textContent = `共 ${plan.characters} 个字符，分 ${plan.batches} 批阅读。含汇总需 ${plan.requests} 次模型请求，预计总输入不超过 ${plan.estimated.toLocaleString()} Token，可能增加费用。汇总仅阅读各批笔记。`
    dialog.append(title, description)
    const cancel = () => dialog.close('cancel')
    for (const [value, label] of [
      ['cancel', '取消'],
      ['reduce', '缩小选段'],
      ['read', '分批阅读'],
    ]) {
      const button = document.createElement('button')
      button.className = 'ghost-btn'
      button.textContent = label
      button.onclick = () => dialog.close(value)
      dialog.append(button)
    }
    dialog.onclose = () => {
      signal?.removeEventListener('abort', cancel)
      dialog.remove()
      resolve(dialog.returnValue)
    }
    signal?.addEventListener('abort', cancel, { once: true })
    document.body.append(dialog)
    dialog.showModal()
  })
}
