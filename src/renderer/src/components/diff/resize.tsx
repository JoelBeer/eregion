import { useEffect, useRef, useState, type ReactElement } from 'react'

/**
 * A pane width you can drag, kept in the app's settings under `key`. `direction` is 1 for a pane on the left (drag
 * right to widen) and -1 for one on the right.
 */
export function useResizable(key: string, initial: number, min: number, max: number, direction: 1 | -1): { width: number; handle: (label: string) => ReactElement } {
  const [width, setWidth] = useState(initial)
  const latest = useRef(width)
  latest.current = width
  useEffect(() => {
    void window.eregion.getSetting(key, initial).then((saved) => setWidth(Math.min(max, Math.max(min, Number(saved) || initial))))
  }, [key, initial, min, max])
  const clamp = (value: number): number => Math.round(Math.min(max, Math.max(min, value)))
  const save = (): void => void window.eregion.setSetting(key, latest.current)

  const handle = (label: string): ReactElement => (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={`${label}. Drag, or use the arrow keys`}
      className="er-splitter"
      onPointerDown={(event) => {
        event.preventDefault()
        const target = event.currentTarget
        target.setPointerCapture(event.pointerId)
        const startX = event.clientX
        const startWidth = latest.current
        const move = (moved: PointerEvent): void => setWidth(clamp(startWidth + (moved.clientX - startX) * direction))
        const up = (): void => {
          target.removeEventListener('pointermove', move)
          target.removeEventListener('pointerup', up)
          target.removeEventListener('pointercancel', up)
          save()
        }
        target.addEventListener('pointermove', move)
        target.addEventListener('pointerup', up)
        target.addEventListener('pointercancel', up)
      }}
      onDoubleClick={() => {
        setWidth(initial)
        latest.current = initial
        save()
      }}
      onKeyDown={(event) => {
        const step = event.key === 'ArrowRight' ? 16 : event.key === 'ArrowLeft' ? -16 : 0
        if (!step) return
        event.preventDefault()
        const next = clamp(latest.current + step * direction)
        setWidth(next)
        latest.current = next
        save()
      }}
    />
  )
  return { width, handle }
}
