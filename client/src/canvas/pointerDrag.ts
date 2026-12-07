import type { PointerEvent as ReactPointerEvent } from 'react'

/** Off-element movement, with the initiating pointer owning the gesture until cancellation. */
export function dragPointer(event: ReactPointerEvent, move: (dx: number, dy: number) => void, finish?: () => void) {
  const { clientX, clientY, pointerId, currentTarget } = event
  const moved = (next: PointerEvent) => {
    if (next.pointerId !== pointerId) return
    if (!currentTarget.isConnected) stop()
    else move(next.clientX - clientX, next.clientY - clientY)
  }
  const ended = (next: PointerEvent) => { if (next.pointerId === pointerId) stop() }
  const stop = () => {
    window.removeEventListener('pointermove', moved)
    window.removeEventListener('pointerup', ended)
    window.removeEventListener('pointercancel', ended)
    window.removeEventListener('blur', stop)
    finish?.()
  }
  window.addEventListener('pointermove', moved)
  window.addEventListener('pointerup', ended)
  window.addEventListener('pointercancel', ended)
  window.addEventListener('blur', stop)
}
