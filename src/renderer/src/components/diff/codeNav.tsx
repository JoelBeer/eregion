import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { doubleShift, isAbsolutePath, symbolTrail, type NavStatus, type NavSymbol } from '@shared/nav'
import { errorMessage } from '../../hooks'
import { fileKey } from './FileTree'
import { setNavigator } from './navigator'
import type { QuickOpenMode } from './QuickOpen'

/**
 * Following the code, shared by the Diff viewer and the Files screen: back and forward, the open viewer that jumps
 * go to, Cmd-P / Cmd-T / Cmd-[ / Cmd-], Shift twice, the language servers' status, the breadcrumbs, and focus mode.
 */

/** A place in the code: a file of a repo, at a line. */
export interface Place {
  repo: string
  path: string
  line: number
  column: number
}

const SERVER_NAMES = { intelephense: 'Intelephense', phpactor: 'Phpactor' } as const
export const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
export const MOD = MAC ? '⌘' : 'Ctrl-'

/** A file outside the worktree (the main checkout's vendor) is shown from vendor/ on, with where it's from. */
export function shownPath(path: string): string {
  if (!isAbsolutePath(path)) return path
  const vendor = path.replace(/\\/g, '/').indexOf('/vendor/')
  return vendor >= 0 ? `${path.slice(vendor + 1)} (main checkout)` : path
}

/** The status line's words for a repo's language server. */
export function statusText(status: NavStatus): string {
  const name = SERVER_NAMES[status.server]
  switch (status.state) {
    case 'off':
      return 'Code navigation is off for this repo.'
    case 'not-installed':
      return `${name} isn't installed. Set up runs: ${status.install}`
    case 'idle':
      return `Code navigation starts when you first go to a definition (${MOD}click).`
    case 'preparing':
      return `Preparing the worktree: ${status.message ?? ''}`
    case 'starting':
      return `Starting ${name}…`
    case 'indexing':
      return status.percent !== null ? `${name} is indexing… ${Math.round(status.percent)}%` : `${name} is indexing…`
    case 'ready':
      return `${name} is ready: ${MOD}click to go to a definition, Shift-F12 for usages, Alt-F12 to peek, Shift twice to search everywhere.`
    case 'failed':
      return `${name} stopped: ${status.message ?? 'no reason given'}`
  }
}

/** Whether a key press is someone typing, which the viewer's shortcuts leave alone. Monaco's own input is fine. */
export function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  // The terminal panel takes every key itself.
  if (target.closest('.er-terminal')) return true
  // Monaco's own hidden input is fine; a comment box drawn inside the editor isn't.
  if (target.classList.contains('inputarea') || target.classList.contains('ime-text-area')) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

/** A plain key press the viewer may take: no modifier, not typing, and not over a conversation on the same page. */
export function plainKey(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return false
  // A conversation on the same page (an agent review's) takes the keys while the pointer is over it.
  return !document.querySelector('.er-chat:hover')
}

export interface FocusMode {
  focus: boolean
  setFocus(value: boolean): void
  toggleFocus(): void
  /** The viewer's outer style: filling the window below the title bar when in focus. */
  style: CSSProperties
}

/** Focus: F (or F11) fills the window with the viewer, and F or Escape leaves. */
export function useFocusMode(): FocusMode {
  const [focus, setFocus] = useState(false)
  const [focusTop, setFocusTop] = useState(0)
  const toggleFocus = useCallback(() => {
    // Focus sits just below the window's own title bar, when there is one.
    setFocusTop(document.querySelector('.er-titlebar')?.getBoundingClientRect().bottom ?? 0)
    setFocus((value) => !value)
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!plainKey(event)) return
      const actions: Record<string, () => void> = { f: toggleFocus, F11: toggleFocus, ...(focus ? { Escape: () => setFocus(false) } : {}) }
      const action = actions[event.key]
      if (!action) return
      event.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleFocus, focus])
  const style: CSSProperties = focus
    ? { position: 'fixed', top: focusTop, left: 0, right: 0, bottom: 'var(--terminal-height, 0px)', zIndex: 50, display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px 12px', background: 'var(--surface-50, #F1F7FA)' }
    : { display: 'flex', flexDirection: 'column', gap: 8 }
  return { focus, setFocus, toggleFocus, style }
}

export interface CodeNav {
  quickOpen: QuickOpenMode | null
  setQuickOpen(mode: QuickOpenMode | null): void
  navStatus: Map<string, NavStatus>
  notice: string | null
  setNotice(text: string | null): void
  loadStatus(): void
  starting: Set<string>
  /** Starts a repo's language server, installing it first when asked. */
  start(repo: string, install: boolean): Promise<void>
  /** Goes to a place, remembering where you were for Back. */
  goTo(place: Place): void
  step(direction: -1 | 1): void
  canBack: boolean
  canForward: boolean
  /** The class and method around the cursor. */
  trail: NavSymbol[]
  onCursor(line: number): void
}

/**
 * The following-the-code state of a viewer of `subject`. `show` opens a place without touching history; `where` is
 * the file open now, for Back to come back to; `shown` is the file whose breadcrumbs to show.
 */
export function useCodeNav({ subject, repos, navigation, show, where, shown }: { subject: string; repos: string[]; navigation: boolean; show(place: Place): void; where(): { repo: string; path: string } | null; shown: { repo: string; path: string } | null }): CodeNav {
  const [quickOpen, setQuickOpen] = useState<QuickOpenMode | null>(null)
  const [navStatus, setNavStatus] = useState<Map<string, NavStatus>>(new Map())
  const [notice, setNotice] = useState<string | null>(null)
  const [cursor, setCursor] = useState(1)
  const cursorLine = useRef(1)
  const history = useRef<{ places: Place[]; index: number }>({ places: [], index: -1 })
  const [, setHistoryVersion] = useState(0)
  const repoKey = repos.join('|')

  // The language servers' state, kept current by their events.
  const loadStatus = useCallback(() => {
    if (!navigation) return
    Promise.all(repos.map(async (repo) => [repo, await window.eregion.navStatus(subject, repo)] as const)).then(
      (result) => setNavStatus(new Map(result)),
      () => undefined
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, repoKey, navigation])
  useEffect(() => {
    setNavStatus(new Map())
    loadStatus()
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = window.eregion.onEvent((event) => {
      if (event.type !== 'nav-changed') return
      clearTimeout(timer)
      timer = setTimeout(loadStatus, 250)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [loadStatus])

  const showRef = useRef(show)
  showRef.current = show
  const here = useRef<() => Place | null>(() => null)
  here.current = () => {
    const from = where()
    return from ? { ...from, line: cursorLine.current, column: 1 } : null
  }
  const goTo = useCallback((place: Place) => {
    const record = history.current
    const places = record.places.slice(0, record.index + 1)
    const from = here.current()
    const last = places.at(-1)
    if (from) {
      if (last && last.repo === from.repo && last.path === from.path) places[places.length - 1] = from
      else places.push(from)
    }
    places.push(place)
    record.places = places.slice(-100)
    record.index = record.places.length - 1
    setHistoryVersion((version) => version + 1)
    showRef.current(place)
  }, [])
  const step = useCallback((direction: -1 | 1) => {
    const record = history.current
    const target = record.index + direction
    if (target < 0 || target >= record.places.length) return
    const from = here.current()
    if (from && record.places[record.index]?.path === from.path) record.places[record.index] = from
    record.index = target
    setHistoryVersion((version) => version + 1)
    showRef.current(record.places[target])
  }, [])

  const statusRef = useRef(navStatus)
  statusRef.current = navStatus
  useEffect(() => {
    setNavigator({ subject, open: (repo, path, line, column) => goTo({ repo, path, line, column }), notice: setNotice, status: (repo) => statusRef.current.get(repo) })
    return () => setNavigator(null)
  }, [subject, goTo])

  // Cmd-[ and Cmd-] (Ctrl elsewhere) for back and forward, Cmd-P to go to a file, Cmd-T to search symbols. Caught
  // before the editor sees them, since it has its own meanings for some.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(MAC ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return
      // Ctrl+P, T and [ are the shell's in the terminal panel (previous command, swap letters, Escape).
      if (event.target instanceof HTMLElement && event.target.closest('.er-terminal')) return
      const actions: Record<string, () => void> = navigation ? { '[': () => step(-1), ']': () => step(1), p: () => setQuickOpen('files'), t: () => setQuickOpen('symbols') } : { '[': () => step(-1), ']': () => step(1) }
      const action = actions[event.key.toLowerCase()]
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      action()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [step, navigation])

  // Shift twice, on its own, opens Search everywhere (as in PhpStorm), from the viewer or the editor but not from a
  // box you're typing in.
  useEffect(() => {
    const spot = doubleShift()
    const onKey = (event: KeyboardEvent): void => {
      if (typing(event.target) || !navigation) return
      if (spot({ type: event.type as 'keydown' | 'keyup', key: event.key, repeat: event.repeat }, event.timeStamp)) setQuickOpen('everywhere')
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
  }, [navigation])

  // Breadcrumbs: the class and method around the cursor, from a server that's already running.
  const shownState = shown ? navStatus.get(shown.repo)?.state : undefined
  const [symbols, setSymbols] = useState<NavSymbol[]>([])
  const shownKey = shown ? fileKey(shown.repo, shown.path) : null
  useEffect(() => {
    setSymbols([])
    if (!shown || !/\.php$/i.test(shown.path) || (shownState !== 'ready' && shownState !== 'indexing')) return
    let cancelled = false
    window.eregion.navDocumentSymbols(subject, shown.repo, shown.path).then(
      (result) => !cancelled && setSymbols(result),
      () => undefined
    )
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, shownKey, shownState])
  const trail = symbolTrail(symbols, cursor)
  const onCursor = useCallback((line: number) => {
    cursorLine.current = line
    setCursor(line)
  }, [])

  const [starting, setStarting] = useState<Set<string>>(new Set())
  const start = async (repo: string, install: boolean): Promise<void> => {
    if (starting.has(repo)) return
    setStarting((names) => new Set(names).add(repo))
    try {
      if (install) await window.eregion.navInstall(subject, repo)
      await window.eregion.navStart(subject, repo)
      setNotice(null)
    } catch (error) {
      setNotice(errorMessage(error))
    } finally {
      setStarting((names) => {
        const next = new Set(names)
        next.delete(repo)
        return next
      })
    }
    loadStatus()
  }

  return {
    quickOpen,
    setQuickOpen,
    navStatus,
    notice,
    setNotice,
    loadStatus,
    starting,
    start,
    goTo,
    step,
    canBack: history.current.index > 0,
    canForward: history.current.index < history.current.places.length - 1,
    trail,
    onCursor
  }
}

/** Back and forward, and (with navigation) Go to file and Search symbols. */
export function NavButtons({ nav, navigation }: { nav: CodeNav; navigation: boolean }): ReactElement {
  return (
    <>
      <div role="group" aria-label="History" style={{ display: 'flex', gap: 4 }}>
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => nav.step(-1)} disabled={!nav.canBack} title={`Back to where you were (${MOD}[)`} aria-label="Back">
          ←
        </button>
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => nav.step(1)} disabled={!nav.canForward} title={`Forward (${MOD}])`} aria-label="Forward">
          →
        </button>
      </div>
      {navigation && (
        <>
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => nav.setQuickOpen('files')} title={`${MOD}P. Shift twice searches files and symbols together`}>
            Go to file
          </button>
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => nav.setQuickOpen('symbols')} title={`${MOD}T`}>
            Search symbols
          </button>
        </>
      )}
    </>
  )
}

/** The focus button: fills the window with the viewer (F), or goes back to the page. */
export function FocusButton({ focus, what }: { focus: FocusMode; what: string }): ReactElement {
  return (
    <button type="button" className={`er-btn er-btn-sm${focus.focus ? ' er-btn-primary' : ' er-btn-ghost'}`} aria-pressed={focus.focus} onClick={focus.toggleFocus} title={focus.focus ? 'Back to the page (F or Escape)' : `Fill the window with the ${what} (F)`}>
      {focus.focus ? 'Exit focus' : 'Focus'}
    </button>
  )
}

/** Each repo's language server (with Set up and Start now), the latest navigation notice, and any other lines. */
export function NavStatusLine({ nav, repos, named, extra = [] }: { nav: CodeNav; repos: string[]; named: boolean; extra?: string[] }): ReactElement | null {
  if (repos.length === 0 && !nav.notice && extra.length === 0) return null
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12.5, color: 'var(--ink-600)' }}>
      {extra.map((line) => (
        <span key={line}>{line}</span>
      ))}
      {repos.map((repo) => {
        const status = nav.navStatus.get(repo)
        if (!status) return null
        return (
          <span key={repo} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {named && <strong>{repo}:</strong>}
            <span>{statusText(status)}</span>
            {status.state === 'not-installed' && (
              <button type="button" className="er-btn er-btn-sm" onClick={() => void nav.start(repo, true)} disabled={nav.starting.has(repo)}>
                {nav.starting.has(repo) ? 'Installing…' : 'Set up'}
              </button>
            )}
            {(status.state === 'idle' || status.state === 'failed') && (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void nav.start(repo, false)} disabled={nav.starting.has(repo)}>
                {status.state === 'failed' ? 'Start again' : 'Start now'}
              </button>
            )}
          </span>
        )
      })}
      {nav.notice && <span style={{ color: 'var(--amber-800)' }}>{nav.notice}</span>}
    </div>
  )
}

/** Where the cursor is: the class and method around it. */
export function Breadcrumbs({ trail }: { trail: NavSymbol[] }): ReactElement | null {
  if (trail.length === 0) return null
  return (
    <nav aria-label="Where the cursor is" className="mono" style={{ padding: '3px 12px', fontSize: 12, color: 'var(--ink-600)', borderBottom: '1px solid var(--border-200)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {trail.map((symbol) => symbol.name).join(' › ')}
    </nav>
  )
}
