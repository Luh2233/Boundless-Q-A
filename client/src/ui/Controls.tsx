import { Icon } from './Icon'
import { useStore } from '../store'

/** 右下角控制簇：缩放 / 适应文档 / 帮助 */
export function Controls() {
  const doc = useStore(s => s.doc)
  const firstCardId = useStore(s => Object.keys(s.cards)[0])
  const locateCard = useStore(s => s.locateCard)
  const viewport = useStore(s => s.viewport)
  const zoomTo = useStore(s => s.zoomTo)
  const fitDoc = useStore(s => s.fitDoc)

  if (!doc && !firstCardId && viewport.scale === 1) return null

  return (
    <div className="controls">
      <button className="ctrl-btn" title="缩小（Ctrl+滚轮）"
        onClick={() => zoomTo(viewport.scale / 1.25)} aria-label="缩小画布"><Icon name="minus" /></button>
      <button className="ctrl-zoom" title="重置缩放"
        onClick={() => zoomTo(1)}>{Math.round(viewport.scale * 100)}%</button>
      <button className="ctrl-btn" title="放大（Ctrl+滚轮）"
        onClick={() => zoomTo(viewport.scale * 1.25)} aria-label="放大画布"><Icon name="plus" /></button>
      {(doc || firstCardId) && <span className="ctrl-sep" />}
      {doc ? <button className="ctrl-btn wide" onClick={fitDoc}><Icon name="locate" size={16} />定位论文</button>
        : firstCardId && <button className="ctrl-btn wide" onClick={() => locateCard(firstCardId)}><Icon name="locate" size={16} />定位起点</button>}
    </div>
  )
}

/** 操作指引 */
export function HelpOverlay() {
  const open = useStore(s => s.helpOpen)
  const setHelpOpen = useStore(s => s.setHelpOpen)
  if (!open) return null
  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) setHelpOpen(false) }}>
      <div className="modal help" role="dialog" aria-modal="true" aria-label="操作帮助">
        <h2>怎么用</h2>
        <table className="help-table">
          <tbody>
            <tr><td>直接提问</td><td>在问答画布输入问题，每个回答都会打开一个小窗。</td></tr>
            <tr><td>历史记录</td><td>普通对话和知识库保存在当前浏览器的 {location.host}。开发和日常使用共用同一入口。旧版 5173 记录可通过 npm run migrate 合并。PDF 和文档讲解保存在后端。</td></tr>
            <tr><td>关闭小窗</td><td>点标题栏「×」，该小窗及由它派生的所有小窗会一起关闭。</td></tr>
            <tr><td>划选文字</td><td>在论文或讲解卡片中划选文字，输入你的问题，生成相连的讲解小窗</td></tr>
            <tr><td>讲解的讲解</td><td>讲解卡片里的文字同样可以划选，一层层拆下去</td></tr>
            <tr><td>关联虚线</td><td>标注与讲解卡片之间自动连线；悬停讲解小窗可突出显示连线</td></tr>
            <tr><td>追问</td><td>在卡片底部接着问。可以说“回顾第 3 轮”或“对比卡片 #2”。从 PDF 派生的卡片会保留原划线和页码。</td></tr>
            <tr><td>平移画布</td><td>拖拽空白处 / 按住空格拖拽任意位置 / 滚轮</td></tr>
            <tr><td>缩放画布</td><td>Ctrl（或 ⌘ / Alt）+ 滚轮；右下角按钮</td></tr>
            <tr><td>调整文字大小</td><td>在卡片上按住 Ctrl 滚动鼠标滚轮，或从标题栏「⋯」选择「缩小文字」或「放大文字」</td></tr>
            <tr><td>移动卡片</td><td>拖拽卡片标题栏（正文留给划词，不会误拖）</td></tr>
            <tr><td>调整小窗</td><td>拖左右边缘调整宽度，拖上下边缘调整高度，拖任一角同时调整宽高</td></tr>
            <tr><td>调整 PDF 窗口</td><td>拖动上沿或下沿中央的短横线，单独调整阅读区高度。拖右下角或点「＋」「−」等比缩放。</td></tr>
            <tr><td>定位原文标注</td><td>从划词生成的卡片打开标题栏「⋯」，选择「定位原文标注」。</td></tr>
            <tr><td>导图复习</td><td>从小窗标题栏「⋯」创建知识库导图。随后完成的讲解和追问会自动同步到同一张图。</td></tr>
            <tr><td>删除分支</td><td>点击导图中回答窗右上角的垃圾桶，删除该分支及其子节点。顶部「删除整图」移除当前导图。两者都保留原对话和文档。</td></tr>
            <tr><td>移动导图</td><td>拖动导图空白处或滚轮平移，按住 Ctrl、⌘ 或 Alt 滚动缩放。点右下角的百分比可回到起点。</td></tr>
          </tbody>
        </table>
        <div className="modal-actions">
          <div className="spacer" />
          <button className="primary-btn" onClick={() => setHelpOpen(false)}>知道了</button>
        </div>
      </div>
    </div>
  )
}

/** 底部提示条 */
export function Toast() {
  const toast = useStore(s => s.toast)
  if (!toast) return null
  return <div role="status" className={`toast ${toast.kind}`}>{toast.msg}</div>
}
