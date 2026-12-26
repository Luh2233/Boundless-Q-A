import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Source } from '../types'
import { locateCitation } from '../pdf/citation'

export function Citation({
  source,
  warning,
  unavailable,
}: {
  source: Source
  warning: string
  unavailable?: string
}) {
  const id = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState<HTMLElement | null>(null)
  const show = () => setOpen(anchor.current?.closest('dialog') ?? document.body)
  const timer = useRef<number | undefined>(undefined)

  function cancel() {
    window.clearTimeout(timer.current)
  }
  function close() {
    cancel()
    setOpen(null)
  }
  useEffect(() => cancel, [])
  useLayoutEffect(() => {
    const button = anchor.current,
      box = preview.current
    if (!open || !button || !box) return
    const rect = button.getBoundingClientRect()
    const pad = 12
    const card = button.closest('[data-card-root]')?.getBoundingClientRect()
    const side =
      card &&
      (card.right + box.offsetWidth + 2 * pad <= innerWidth
        ? card.right + pad
        : card.left >= box.offsetWidth + 2 * pad
          ? card.left - box.offsetWidth - pad
          : null)
    const left = rect.left + (rect.width - box.offsetWidth) / 2
    const above = rect.top - box.offsetHeight - 9
    const top = side != null ? rect.top - 12 : above >= pad ? above : rect.bottom + 9
    box.style.left = (side ?? Math.max(pad, Math.min(left, innerWidth - box.offsetWidth - pad))) + 'px'
    box.style.top = Math.max(pad, Math.min(top, innerHeight - box.offsetHeight - pad)) + 'px'
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', escape)
    window.addEventListener('pointerdown', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pointerdown', close)
    }
  }, [open, source, warning])

  const label = '第 ' + source.page + ' 页'
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className="paper-cite"
        data-caution={warning ? true : undefined}
        aria-label={label + (warning ? '，请核对引用' : '') + (unavailable ? '，' + unavailable : '')}
        aria-describedby={open ? id : undefined}
        aria-disabled={!!unavailable || undefined}
        onPointerEnter={(e) => {
          if (e.buttons || e.pointerType === 'touch' || document.getSelection()?.isCollapsed === false) return
          cancel()
          timer.current = window.setTimeout(() => {
            if (document.getSelection()?.isCollapsed !== false) show()
          }, 230)
        }}
        onPointerLeave={close}
        onBlur={close}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) show()
        }}
        onClick={() => {
          if (unavailable) return show()
          close()
          void locateCitation(source)
        }}
      >
        {label}
        {warning && (
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6.5" />
            <path d="M8 4v5m0 1.5V12" />
          </svg>
        )}
      </button>
      {open &&
        createPortal(
          <div className="citation-preview" role="tooltip" id={id} ref={preview}>
            <b>
              {label} · {unavailable ? unavailable + '，保留摘录' : '原文摘录'}
            </b>
            <p>
              {source.snippet}
              {source.length > source.snippet.replace(/\s/g, '').length && '…'}
            </p>
            {warning && <div>{warning}</div>}
          </div>,
          open,
        )}
    </>
  )
}
