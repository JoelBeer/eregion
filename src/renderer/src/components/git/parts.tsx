import { useEffect, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import type { TagFamily } from '@shared/git'
import type { Palette } from '@shared/robot'

/** "3 min ago", "5 h ago", "12 d ago" from unix seconds. */
export function agoFrom(seconds: number): string {
  const elapsed = Math.max(0, Math.round(Date.now() / 1000 - seconds))
  if (elapsed < 3600) return `${Math.max(1, Math.round(elapsed / 60))} min ago`
  if (elapsed < 86_400) return `${Math.round(elapsed / 3600)} h ago`
  if (elapsed < 86_400 * 60) return `${Math.round(elapsed / 86_400)} d ago`
  return new Date(seconds * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export function dateOf(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** The crew colour's tint and accent, as tokens, so dark mode follows. */
export function paletteStyle(colour: Palette, outlined = false): CSSProperties {
  return outlined
    ? { background: 'transparent', color: `var(--tag-${colour}-text)`, border: `1px dashed var(--tag-${colour}-text)` }
    : { background: `var(--crew-${colour}-tint)`, color: `var(--tag-${colour}-text)`, border: `1px solid var(--tag-${colour}-text)` }
}

const CHIP: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, lineHeight: '16px', padding: '0 7px', borderRadius: 999, whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }

/** A tag in its family's colour; pre-releases are outlined. Hovering names the family. */
export function TagChip({ name, family, prerelease, colours, onClick }: { name: string; family: string; prerelease: string | null; colours: Map<string, TagFamily>; onClick?: () => void }): ReactElement {
  const colour = colours.get(family)?.colour ?? 'sky'
  const style = { ...CHIP, ...paletteStyle(colour, prerelease !== null), cursor: onClick ? 'pointer' : undefined }
  const title = `${name} · ${family === name ? 'its own family' : `the ${family} family`}${prerelease ? ' · pre-release' : ''}`
  return onClick ? (
    <button
      type="button"
      style={{ ...style, font: 'inherit', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
      title={title}
      onClick={(event) => {
        // Inside a commit's row, the tag opens rather than the commit.
        event.stopPropagation()
        onClick()
      }}
    >
      {name}
    </button>
  ) : (
    <span style={style} title={title}>
      {name}
    </span>
  )
}

/** A branch: your checked-out one filled, other local ones neutral, origin's neutral and outlined. */
export function BranchChip({ name, kind }: { name: string; kind: 'current' | 'local' | 'remote' }): ReactElement {
  const style: CSSProperties =
    kind === 'current'
      ? { background: 'var(--forge-700, #0A5A86)', color: '#FFFFFF', border: '1px solid var(--forge-700, #0A5A86)', fontWeight: 600 }
      : kind === 'local'
        ? { background: 'var(--neutral-bg, #F0F4F5)', color: 'var(--ink-600)', border: '1px solid var(--border-200)' }
        : { background: 'transparent', color: 'var(--ink-600)', border: '1px dashed var(--border-300)' }
  return (
    <span style={{ ...CHIP, ...style }} title={kind === 'current' ? `${name}, checked out` : kind === 'remote' ? `${name}, on origin` : name}>
      {name}
    </span>
  )
}

/** A box over the screen; Escape or a click outside closes it. */
export function Modal({ label, onClose, children, width = 560 }: { label: string; onClose: () => void; children: ReactNode; width?: number }): ReactElement {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(5, 46, 69, 0.35)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: '8vh', zIndex: 50 }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div role="dialog" aria-modal aria-label={label} className="panel" style={{ width: `min(${width}px, 92vw)`, maxHeight: '84vh', overflowY: 'auto', boxShadow: '0 16px 40px rgba(5, 46, 69, 0.3)' }}>
        {children}
      </div>
    </div>
  )
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

export function short(sha: string): string {
  return sha.slice(0, 7)
}
