import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { tabLabel, terminalKey, type TerminalAction, type TerminalMessage, type TerminalPlace, type TerminalTab } from '@shared/terminal'
import { errorMessage } from '../../hooks'
import { useRoute, type Route } from '../../router'
import { PLATFORM, TerminalView, type LiveTerminal } from './TerminalView'

const OPEN_KEY = 'eregion.terminal.open'
const HEIGHT_KEY = 'eregion.terminal.height'
const MIN_HEIGHT = 120
/** Room always left for the screen above. */
const SCREEN_ROOM = 200

function load<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key)
    return value === null ? fallback : (JSON.parse(value) as T)
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* Only remembered for next time. */
  }
}

/** Where a new terminal starts for the screen you're on (plan 7's table). */
export function placeFor(route: Route, currentProjectId: number | null): TerminalPlace {
  switch (route.name) {
    case 'ticket':
      return { kind: 'ticket', ticketId: route.ticketId }
    case 'review':
      return { kind: 'review', reviewId: route.reviewId }
    case 'git':
      return route.repoId ? { kind: 'repo', repoId: route.repoId } : { kind: 'project', projectId: route.projectId }
    case 'git-compare':
      return { kind: 'repo', repoId: route.repoId }
    case 'board':
    case 'setup':
    case 'costs':
    case 'forge':
    case 'reviews':
      return { kind: 'project', projectId: route.projectId }
    default:
      return currentProjectId ? { kind: 'project', projectId: currentProjectId } : { kind: 'home' }
  }
}

interface Ask {
  id: string
  running: string
}

/**
 * The terminal panel along the bottom of the window (plan 7). Ctrl+` opens it (and a terminal in this screen's
 * folder when there's none), moves the cursor back into it when it's open, and hides it when the cursor's already
 * there; Ctrl+Shift+` opens another. Tabs belong to the window: changing screens leaves them running.
 */
export function TerminalPanel({ currentProjectId }: { currentProjectId: number | null }): ReactElement {
  const bridge = window.eregionTerminal
  const route = useRoute()
  const [open, setOpen] = useState<boolean>(() => load(OPEN_KEY, false))
  const [height, setHeight] = useState<number>(() => load(HEIGHT_KEY, Math.round(window.innerHeight * 0.4)))
  const [maximised, setMaximised] = useState(false)
  const [tabs, setTabs] = useState<TerminalTab[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState<Array<{ label: string; place: TerminalPlace }> | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [fontSize, setFontSize] = useState(13)
  const panel = useRef<HTMLDivElement>(null)
  const lives = useRef(new Map<string, LiveTerminal>())
  // Output that came before its terminal was drawn (a tab restored after a reload, or the first lines).
  const waiting = useRef(new Map<string, string[]>())
  const place = placeFor(route, currentProjectId)
  const placeRef = useRef(place)
  placeRef.current = place

  useEffect(() => {
    void window.eregion.getSetting('terminal.fontSize', 13).then((size) => typeof size === 'number' && size >= 8 && size <= 32 && setFontSize(size))
    // Changed in Settings › Appearance while terminals are open.
    const onFont = (event: Event): void => setFontSize((event as CustomEvent<number>).detail)
    window.addEventListener('eregion-terminal-font', onFont)
    return () => window.removeEventListener('eregion-terminal-font', onFont)
  }, [])

  const write = useCallback(
    (id: string, data: string) => {
      const live = lives.current.get(id)
      if (!live) {
        waiting.current.set(id, [...(waiting.current.get(id) ?? []), data])
        return
      }
      live.term.write(data, () => bridge?.ack(id, data.length))
    },
    [bridge]
  )

  const register = useCallback(
    (id: string, live: LiveTerminal | null) => {
      if (!live) {
        lives.current.delete(id)
        return
      }
      lives.current.set(id, live)
      for (const data of waiting.current.get(id) ?? []) live.term.write(data, () => bridge?.ack(id, data.length))
      waiting.current.delete(id)
      if (id === activeRef.current && openRef.current) live.term.focus()
    },
    [bridge]
  )
  const activeRef = useRef(active)
  activeRef.current = active
  const openRef = useRef(open)
  openRef.current = open

  // Tabs already running (the window reloaded, or was closed and opened again on macOS), with what they showed.
  useEffect(() => {
    if (!bridge) return
    void bridge.list().then((list) => {
      setTabs(list.map(({ screen, ...tab }) => (void (screen && waiting.current.set(tab.id, [screen])), tab)))
      setActive((current) => current ?? list[0]?.id ?? null)
    })
    return bridge.onMessage((message: TerminalMessage) => {
      if ('data' in message) write(message.id, message.data)
      else if ('exit' in message) setTabs((list) => list.map((tab) => (tab.id === message.id ? { ...tab, exited: message.exit, program: null } : tab)))
      else if ('program' in message) setTabs((list) => list.map((tab) => (tab.id === message.id ? { ...tab, program: message.program } : tab)))
      else if (message.closed === 'teardown') setTabs((list) => list.map((tab) => (tab.id === message.id ? { ...tab, closedBy: 'teardown', program: null } : tab)))
      else removeTab(message.id)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, write])

  const removeTab = (id: string): void => {
    waiting.current.delete(id)
    setTabs((list) => {
      const index = list.findIndex((tab) => tab.id === id)
      const next = list.filter((tab) => tab.id !== id)
      setActive((current) => (current === id ? (next[Math.min(index, next.length - 1)]?.id ?? null) : current))
      return next
    })
  }

  const show = useCallback((value: boolean) => {
    setOpen(value)
    save(OPEN_KEY, value)
  }, [])

  const newTab = useCallback(
    async (where: TerminalPlace = placeRef.current) => {
      if (!bridge) return
      setError(null)
      try {
        const tab = await bridge.open(where, { cols: 80, rows: 24 })
        setTabs((list) => [...list, tab])
        setActive(tab.id)
        show(true)
      } catch (caught) {
        setError(errorMessage(caught))
      }
    },
    [bridge, show]
  )

  // Ctrl+` and Ctrl+Shift+`, wherever the cursor is.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const action = terminalKey(event, PLATFORM)
      if (action !== 'toggle' && action !== 'new') return
      event.preventDefault()
      event.stopPropagation()
      if (action === 'new') {
        void newTab()
        return
      }
      const inside = panel.current?.contains(document.activeElement) ?? false
      if (!openRef.current) {
        show(true)
        if (tabs.length === 0) void newTab()
        else setTimeout(() => activeRef.current && lives.current.get(activeRef.current)?.term.focus(), 0)
      } else if (!inside) {
        if (tabs.length === 0) void newTab()
        else if (activeRef.current) lives.current.get(activeRef.current)?.term.focus()
      } else {
        show(false)
        ;(document.activeElement as HTMLElement | null)?.blur()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [newTab, show, tabs.length])

  // The screen above measures down to the panel.
  const shownHeight = open ? (maximised ? Math.max(MIN_HEIGHT, window.innerHeight - 120) : Math.min(Math.max(MIN_HEIGHT, height), window.innerHeight - SCREEN_ROOM)) : 0
  useEffect(() => {
    document.documentElement.style.setProperty('--terminal-height', `${shownHeight}px`)
    return () => document.documentElement.style.setProperty('--terminal-height', '0px')
  }, [shownHeight])

  const close = async (id: string, force = false): Promise<void> => {
    if (!bridge) return
    const result = await bridge.close(id, force)
    if (result.closed) {
      setAsk(null)
      removeTab(id)
    } else setAsk({ id, running: result.running })
  }

  const cycle = (step: number): void => {
    if (tabs.length < 2) return
    const index = tabs.findIndex((tab) => tab.id === active)
    const next = tabs[(index + step + tabs.length) % tabs.length]
    setActive(next.id)
    setTimeout(() => lives.current.get(next.id)?.term.focus(), 0)
  }

  const onAction = (action: TerminalAction, live: LiveTerminal): void => {
    const { term } = live
    switch (action) {
      case 'copy':
        if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection())
        break
      case 'paste':
        void navigator.clipboard.readText().then((text) => text && term.paste(text))
        break
      case 'select-all':
        term.selectAll()
        break
      case 'clear':
        term.clear()
        break
      case 'find':
        setFinding(true)
        break
      case 'previous-tab':
        cycle(-1)
        break
      case 'next-tab':
        cycle(1)
        break
      // macOS line editing, as iTerm sends it: Ctrl+A, Ctrl+E, Ctrl+U.
      case 'line-start':
        term.input('\x01')
        break
      case 'line-end':
        term.input('\x05')
        break
      case 'delete-line':
        term.input('\x15')
        break
    }
  }

  const startDrag = (event: React.PointerEvent): void => {
    event.preventDefault()
    const startY = event.clientY
    const startHeight = shownHeight
    setMaximised(false)
    const move = (moved: PointerEvent): void => {
      const next = Math.min(Math.max(MIN_HEIGHT, startHeight + (startY - moved.clientY)), window.innerHeight - SCREEN_ROOM)
      setHeight(next)
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setHeight((value) => (save(HEIGHT_KEY, value), value))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const activeTab = tabs.find((tab) => tab.id === active) ?? null
  const searchActive = useMemo(() => (active ? lives.current.get(active)?.search : undefined), [active, finding])

  // Hidden rather than unmounted, so each tab's terminal keeps what it showed.
  return (
    <div
      ref={panel}
      className="er-terminal"
      role="region"
      aria-label="Terminal"
      hidden={!open}
      style={{ flex: 'none', height: shownHeight, display: open ? 'flex' : 'none', flexDirection: 'column', borderTop: '1px solid var(--border-200)', background: 'var(--term-bg)', position: 'relative' }}
      // Keys typed here stay here: Eregion's shortcuts (F for focus, Escape in its popovers) never see them.
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
    >
      <div onPointerDown={startDrag} title="Drag to resize" style={{ position: 'absolute', top: -3, left: 0, right: 0, height: 6, cursor: 'row-resize', zIndex: 2 }} />
      <div role="tablist" aria-label="Terminals" style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '4px 8px', borderBottom: '1px solid var(--divider-100)', background: 'var(--surface-25)', flex: 'none', overflowX: 'auto' }}>
        {tabs.map((tab) => (
          <div key={tab.id} style={{ display: 'flex', alignItems: 'center', borderRadius: 6, background: tab.id === active ? 'var(--term-bg)' : 'transparent', border: tab.id === active ? '1px solid var(--border-200)' : '1px solid transparent' }}>
            {renaming === tab.id ? (
              <input
                className="input"
                autoFocus
                defaultValue={tab.label}
                aria-label="Tab name"
                style={{ minHeight: 24, padding: '0 6px', fontSize: 12.5, width: 180 }}
                onBlur={(event) => {
                  const label = event.target.value.trim()
                  setRenaming(null)
                  if (label && bridge) void bridge.rename(tab.id, label).then(() => setTabs((list) => list.map((item) => (item.id === tab.id ? { ...item, label } : item))))
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
                  if (event.key === 'Escape') setRenaming(null)
                }}
              />
            ) : (
              <button
                type="button"
                role="tab"
                aria-selected={tab.id === active}
                title={`${tab.cwd}${tab.exited ? `\nExited with code ${tab.exited.code}` : ''}\nDouble-click to rename`}
                onClick={() => {
                  setActive(tab.id)
                  setTimeout(() => lives.current.get(tab.id)?.term.focus(), 0)
                }}
                onDoubleClick={() => setRenaming(tab.id)}
                style={{ border: 'none', background: 'none', font: 'inherit', fontSize: 12.5, padding: '3px 4px 3px 8px', cursor: 'pointer', color: tab.exited || tab.closedBy ? 'var(--ink-600)' : 'var(--ink-900)', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)' }}
              >
                {tabLabel(tab.label, tab.program)}
              </button>
            )}
            <button type="button" aria-label={`Close ${tab.label}`} title="Close" onClick={() => void close(tab.id)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--ink-600)', padding: '0 6px', fontSize: 14 }}>
              ×
            </button>
          </div>
        ))}
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" title="New terminal here (Ctrl+Shift+`)" aria-label="New terminal" onClick={() => void newTab()} style={{ marginLeft: 4 }}>
          +
        </button>
        <div style={{ position: 'relative' }}>
          <button
            type="button"
            className="er-btn er-btn-sm er-btn-ghost"
            aria-label="New terminal in another folder"
            title="New terminal in another folder"
            aria-expanded={menu !== null}
            onClick={() => (menu ? setMenu(null) : bridge && void bridge.places(place).then(setMenu, (caught: unknown) => setError(errorMessage(caught))))}
          >
            ▾
          </button>
          {menu && (
            <div role="menu" style={{ position: 'absolute', bottom: 'calc(100% + 4px)', left: 0, zIndex: 30, minWidth: 220, background: 'var(--surface-0)', border: '1px solid var(--border-300)', borderRadius: 8, boxShadow: '0 8px 24px rgba(5, 46, 69, 0.25)', padding: 4, display: 'flex', flexDirection: 'column' }}>
              {menu.map((choice) => (
                <button
                  key={choice.label}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null)
                    void newTab(choice.place)
                  }}
                  style={{ border: 'none', background: 'none', textAlign: 'left', padding: '6px 10px', borderRadius: 6, cursor: 'pointer', font: 'inherit', fontSize: 13, fontFamily: 'var(--font-mono)', color: 'inherit' }}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div style={{ flex: 1 }} />
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setMaximised(!maximised)} aria-pressed={maximised}>
          {maximised ? 'Restore' : 'Maximise'}
        </button>
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" title="Hide (Ctrl+`). Nothing stops." onClick={() => show(false)}>
          Hide
        </button>
      </div>

      {ask && (
        <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', background: 'var(--amber-100)', color: 'var(--amber-800)', fontSize: 13, flex: 'none' }}>
          <span>
            {ask.running} is still running in {tabs.find((tab) => tab.id === ask.id)?.label ?? 'this terminal'}. Close the tab and stop it?
          </span>
          <button type="button" className="er-btn er-btn-sm" onClick={() => void close(ask.id, true)}>
            Close
          </button>
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setAsk(null)}>
            Cancel
          </button>
        </div>
      )}
      {error && (
        <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', fontSize: 13, flex: 'none' }}>
          <span className="error-text">{error}</span>
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      {activeTab && (activeTab.exited || activeTab.closedBy) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', fontSize: 13, flex: 'none', color: 'var(--ink-600)' }}>
          <span>{activeTab.closedBy === 'teardown' ? `${activeTab.label.split(' · ')[0]}'s worktree was removed.` : `The shell exited with code ${activeTab.exited?.code}.`}</span>
          {!activeTab.closedBy && bridge && (
            <button
              type="button"
              className="er-btn er-btn-sm"
              onClick={() => {
                const live = lives.current.get(activeTab.id)
                void bridge.restart(activeTab.id, { cols: live?.term.cols ?? 80, rows: live?.term.rows ?? 24 }).then((tab) => setTabs((list) => list.map((item) => (item.id === tab.id ? tab : item))))
              }}
            >
              Start again
            </button>
          )}
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void close(activeTab.id, true)}>
            Close tab
          </button>
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {!bridge && <p className="muted" style={{ padding: 16 }}>The terminal works in the Eregion app, not in the web preview.</p>}
        {bridge && tabs.length === 0 && (
          <div style={{ padding: 16, display: 'flex', gap: 10, alignItems: 'center' }}>
            <span className="muted">No terminals open.</span>
            <button type="button" className="er-btn er-btn-sm" onClick={() => void newTab()}>
              Open one here
            </button>
          </div>
        )}
        {bridge &&
          tabs.map((tab) => (
            <TerminalView key={tab.id} id={tab.id} bridge={bridge} visible={tab.id === active} fontSize={fontSize} register={register} onAction={onAction} onFocus={() => setActive(tab.id)} />
          ))}
        {finding && searchActive && (
          <div style={{ position: 'absolute', top: 6, right: 14, zIndex: 3, display: 'flex', gap: 4, alignItems: 'center', background: 'var(--surface-0)', border: '1px solid var(--border-300)', borderRadius: 8, padding: 4, boxShadow: '0 6px 18px rgba(5, 46, 69, 0.2)' }}>
            <input
              className="input"
              autoFocus
              aria-label="Find in the terminal"
              placeholder="Find"
              value={query}
              style={{ minHeight: 26, padding: '0 8px', fontSize: 13, width: 200 }}
              onChange={(event) => {
                setQuery(event.target.value)
                searchActive.findNext(event.target.value, { incremental: true })
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  if (event.shiftKey) searchActive.findPrevious(query)
                  else searchActive.findNext(query)
                }
                if (event.key === 'Escape') {
                  setFinding(false)
                  searchActive.clearDecorations()
                  if (active) lives.current.get(active)?.term.focus()
                }
              }}
            />
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" aria-label="Previous match" onClick={() => searchActive.findPrevious(query)}>
              ↑
            </button>
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" aria-label="Next match" onClick={() => searchActive.findNext(query)}>
              ↓
            </button>
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" aria-label="Close find" onClick={() => (setFinding(false), searchActive.clearDecorations())}>
              ×
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
