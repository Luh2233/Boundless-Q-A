import { useState } from 'react'
import { useStore } from '../store'
import { Icon } from './Icon'

// Keep the decorative curves independent of typing and canvas zoom.
const flow = (
  <svg className="home-flow" viewBox="0 0 1440 360" preserveAspectRatio="none" aria-hidden="true" fill="none" stroke="#528776">
    {Array.from({ length: 43 }, (_, i) => {
      const t = i / 42
      return <path key={i} opacity={.16 + t * .28}
        d={`M-20 ${8 + 175*t} C320 ${30 + 440*t} 230 ${530 - 250*t} 720 ${425 - 100*t} S1220 ${50 + 470*t} 1460 ${110 + 90*t}`} />
    })}
  </svg>
)

export function QuestionComposer() {
  const [question, setQuestion] = useState('')
  const ask = useStore(s => s.ask)
  const empty = useStore(s => Object.keys(s.cards).length === 0)

  return <>
    {empty && flow}
    <section className={`composer${empty ? ' composer-empty' : ''}`} aria-label="画布提问">
      {empty && <div className="intro">
        <svg className="intro-cards" viewBox="0 0 104 82" aria-hidden="true" fill="none">
          <g>
            <rect x="7" y="29" width="62" height="45" rx="10" transform="rotate(-13 38 51)" fill="#bfdbcd" stroke="#397c69" strokeWidth="2" />
            <circle cx="25" cy="55" r="6" fill="#f2774c" />
          </g>
          <g>
            <rect x="36" y="7" width="60" height="46" rx="10" transform="rotate(10 66 30)" fill="#14584d" />
            <path d="m52 22 29 5m-31 5 15 2.5" stroke="white" strokeWidth="3" strokeLinecap="round" />
          </g>
        </svg>
        <h1>今天想弄懂什么？</h1>
        <p>划选回答中的文字，随时展开新的追问。</p>
      </div>}
      <form className="question-form" onSubmit={event => {
        event.preventDefault()
        if (!question.trim()) return
        if (question.trim().length > 2000) return useStore.getState().setToast('请缩短问题至 2000 字以内。', 'error')
        void ask(question)
        setQuestion('')
      }}>
        <textarea
          aria-label="输入你的问题" rows={1}
          placeholder={empty ? '输入问题，或将 PDF 拖到这里…' : '输入新问题…'}
          value={question}
          onChange={event => setQuestion(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
        />
        {empty && <button className="attach" type="button" onClick={() => document.getElementById('pdf-upload')?.click()}>
          <Icon name="upload" size={16} />导入 PDF
        </button>}
        {empty && <span className="key-hint">Shift + Enter 换行</span>}
        <button className="submit-question" type="submit" disabled={!question.trim()} aria-label="提问" title="提问 (Enter)">
          <Icon name="arrow" size={20} />
        </button>
      </form>
    </section>
  </>
}
