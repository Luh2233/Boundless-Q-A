import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Card } from '../types'
import { locateCitation } from '../pdf/citation'

const labels: Record<string, string> = {
  system: '系统指令',
  question: '本轮问题',
  selection: '选段与来源',
  history: '分支问答',
  memory: '记忆与更正',
  evidence: '论文证据',
  overhead: '消息包装',
}
const modes: Record<string, string> = { hybrid: '混合检索', keyword: '关键词检索', batch: '分批阅读', local: '局部阅读' }

export function ContextDetails({ card, close }: { card: Card; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [turn, setTurn] = useState(card.followups.length)
  const report = turn ? card.followups[turn - 1]?.report : card.report
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return createPortal(
    <dialog
      className="reading-confirm context-details"
      ref={ref}
      onClose={close}
      aria-label="上下文详情"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <header>
        <h3>上下文详情</h3>
        <button className="ghost-btn" onClick={close}>
          关闭
        </button>
      </header>
      <select aria-label="选择问答轮次" value={turn} onChange={(e) => setTurn(Number(e.target.value))}>
        <option value={0}>首次讲解</option>
        {card.followups.map((item, i) => (
          <option key={i} value={i + 1}>
            追问 {i + 1} · {item.q.slice(0, 24)}
          </option>
        ))}
      </select>
      {!report?.total ? (
        <p>暂无统计</p>
      ) : (
        <>
          <p>
            {modes[report.mode || ''] || '分支问答'} · {report.requests} 次请求 · {report.sources.length} 处证据
          </p>
          {!!report.selectionChars && <p>本次选段完整保留 · {report.selectionChars.toLocaleString()} 字符</p>}
          <strong>
            估计输入 {report.total.toLocaleString()} {report.conservative ? '字节（保守估算）' : 'Token'}
          </strong>
          <p>单次可用容量 {report.limit?.toLocaleString() || '未报告'}</p>
          {report.groups && (
            <dl>
              {Object.entries(report.groups).map(([key, n]) => (
                <div key={key}>
                  <dt>{labels[key]}</dt>
                  <dd>{n.toLocaleString()}</dd>
                </div>
              ))}
            </dl>
          )}
          {report.sizes && (
            <p>
              分批读完 {report.covered} 字符，汇总依据各批笔记。各次输入估算为 {report.sizes.join('、')}。
            </p>
          )}
          {report.usages?.map((u, i) => (
            <p key={i}>
              模型返回用量 · 输入 {u.input ?? '未知'} / 输出 {u.output ?? '未知'}
              {u.reasoning !== undefined && '（含推理 ' + u.reasoning + '）'}
            </p>
          ))}
          {report.retrievalInfo && <p>{report.retrievalInfo}</p>}
          {report.notice && <p>{report.notice}</p>}
          {!!report.omitted && <p>容量不足，已省略 {report.omitted} 个候选片段。</p>}
          {report.sources.map((s) => (
            <button
              className="source-result"
              key={s.id}
              onClick={() => {
                close()
                void locateCitation(s)
              }}
            >
              <b>
                第 {s.page} 页 · {s.id}
              </b>{' '}
              {s.snippet}
            </button>
          ))}
        </>
      )}
    </dialog>,
    document.body,
  )
}
