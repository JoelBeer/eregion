import { useEffect, useRef, useState, type ReactElement } from 'react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'
import { terminalKey, type TerminalAction, type TerminalBridge } from '@shared/terminal'
import { useTheme } from '../../theme'

export const PLATFORM = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? 'darwin' : typeof navigator !== 'undefined' && /Win/.test(navigator.platform) ? 'win32' : 'linux'
export const FONT = 'MesloLGS NF'

/** A live terminal: the xterm drawing it and its addons, kept outside React so hiding the panel keeps it. */
export interface LiveTerminal {
  term: Terminal
  fit: FitAddon
  search: SearchAddon
}

/** xterm's theme from the theme's tokens (theme.css), so it follows light and dark. */
export function terminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string, fallback: string): string => style.getPropertyValue(`--term-${name}`).trim() || fallback
  return {
    background: token('bg', '#ffffff'),
    foreground: token('fg', '#12263a'),
    cursor: token('cursor', '#0b6594'),
    cursorAccent: token('bg', '#ffffff'),
    selectionBackground: token('selection', 'rgba(11, 101, 148, 0.22)'),
    black: token('black', '#000000'),
    red: token('red', '#cc0000'),
    green: token('green', '#4e9a06'),
    yellow: token('yellow', '#c4a000'),
    blue: token('blue', '#3465a4'),
    magenta: token('magenta', '#75507b'),
    cyan: token('cyan', '#06989a'),
    white: token('white', '#d3d7cf'),
    brightBlack: token('bright-black', '#555753'),
    brightRed: token('bright-red', '#ef2929'),
    brightGreen: token('bright-green', '#8ae234'),
    brightYellow: token('bright-yellow', '#fce94f'),
    brightBlue: token('bright-blue', '#729fcf'),
    brightMagenta: token('bright-magenta', '#ad7fa8'),
    brightCyan: token('bright-cyan', '#34e2e2'),
    brightWhite: token('bright-white', '#eeeeec')
  }
}

/**
 * One tab's terminal. Made once, when the tab is first shown, and kept (hidden, not unmounted) while the panel is
 * hidden or another tab is in front. Keys go to the shell except the panel's own (`terminalKey`).
 */
export function TerminalView({
  id,
  bridge,
  visible,
  fontSize,
  register,
  onAction,
  onFocus
}: {
  id: string
  bridge: TerminalBridge
  visible: boolean
  fontSize: number
  register: (id: string, live: LiveTerminal | null) => void
  onAction: (action: TerminalAction, live: LiveTerminal) => void
  onFocus: () => void
}): ReactElement {
  const box = useRef<HTMLDivElement>(null)
  const live = useRef<LiveTerminal | null>(null)
  const [ready, setReady] = useState(false)
  const theme = useTheme()
  const actionRef = useRef(onAction)
  actionRef.current = onAction

  useEffect(() => {
    let disposed = false
    const element = box.current
    if (!element) return
    // xterm measures its cells from the font, so it waits for it.
    void document.fonts.load(`${fontSize}px "${FONT}"`).catch(() => undefined).then(() => {
      if (disposed) return
      const term = new Terminal({
        fontFamily: `"${FONT}", Menlo, Monaco, "Courier New", monospace`,
        fontSize,
        lineHeight: 1.15,
        scrollback: 10_000,
        allowProposedApi: true,
        cursorBlink: true,
        macOptionIsMeta: false,
        macOptionClickForcesSelection: true,
        rightClickSelectsWord: false,
        minimumContrastRatio: document.documentElement.dataset.theme === 'dark' ? 1 : 4.5,
        theme: terminalTheme()
      })
      const fit = new FitAddon()
      const search = new SearchAddon()
      term.loadAddon(fit)
      term.loadAddon(search)
      const unicode = new Unicode11Addon()
      term.loadAddon(unicode)
      term.unicode.activeVersion = '11'
      // Links open with Cmd+click (Ctrl+click elsewhere), through Eregion's opener, http and https only.
      term.loadAddon(
        new WebLinksAddon((event, uri) => {
          if ((PLATFORM === 'darwin' ? event.metaKey : event.ctrlKey) && /^https?:\/\//.test(uri)) void window.eregion.openExternal(uri)
        })
      )
      term.open(element)
      try {
        const webgl = new WebglAddon()
        webgl.onContextLoss(() => webgl.dispose())
        term.loadAddon(webgl)
      } catch {
        // No WebGL (it can be missing under WSLg): xterm draws with the DOM instead.
      }
      term.attachCustomKeyEventHandler((event) => {
        const action = terminalKey(event, PLATFORM)
        if (!action) return true
        if (event.type === 'keydown' && action !== 'toggle' && action !== 'new') {
          event.preventDefault()
          actionRef.current(action, { term, fit, search })
        }
        return false
      })
      term.onData((data) => bridge.write(id, data))
      term.onResize(({ cols, rows }) => bridge.resize(id, cols, rows))
      // Sized before anything is drawn, so output restored after a reload wraps as it did.
      if (element.offsetWidth > 0 && element.offsetHeight > 0) fit.fit()
      term.textarea?.addEventListener('focus', onFocus)
      live.current = { term, fit, search }
      register(id, live.current)
      setReady(true)
    })
    return () => {
      disposed = true
      register(id, null)
      live.current?.term.dispose()
      live.current = null
    }
    // A tab's terminal is made once; font size and theme changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // Sized to the panel whenever it's shown or resized; a hidden terminal has no size to fit.
  useEffect(() => {
    const element = box.current
    if (!element || !ready || !visible) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const fit = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (element.offsetWidth > 0 && element.offsetHeight > 0) live.current?.fit.fit()
      }, 30)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [ready, visible])

  useEffect(() => {
    const term = live.current?.term
    if (!term) return
    term.options.theme = terminalTheme()
    term.options.minimumContrastRatio = theme === 'dark' ? 1 : 4.5
  }, [theme, ready])

  useEffect(() => {
    const current = live.current
    if (!current || current.term.options.fontSize === fontSize) return
    current.term.options.fontSize = fontSize
    if (visible) current.fit.fit()
  }, [fontSize, ready, visible])

  return <div ref={box} style={{ position: 'absolute', inset: '6px 4px 4px 10px', display: visible ? 'block' : 'none' }} />
}
