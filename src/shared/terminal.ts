/** The terminal panel (plan 7): where a terminal starts, what it's called, its environment and its keys. */

/** Where a new terminal should start. The renderer names a place; the main process finds its folder. */
export type TerminalPlace =
  | { kind: 'ticket'; ticketId: number; repoId?: number }
  | { kind: 'review'; reviewId: number }
  | { kind: 'repo'; repoId: number }
  | { kind: 'project'; projectId: number }
  | { kind: 'home' }

export interface TerminalTab {
  id: string
  /** Eregion's name for it (`PP-123 · api`), or the one you gave it. */
  label: string
  place: TerminalPlace
  /** The folder it started in, inside its runtime. */
  cwd: string
  /** The program in the foreground when it isn't the shell (`vim`); null at the prompt. */
  program: string | null
  /** Set once the shell has exited with a non-zero code (a zero code closes the tab). */
  exited: { code: number; signal?: number } | null
  /** Why it was closed by Eregion rather than by you, when it was. */
  closedBy: 'teardown' | null
}

export type TerminalMessage =
  | { id: string; data: string }
  | { id: string; exit: { code: number; signal?: number } }
  | { id: string; program: string | null }
  | { id: string; closed: 'teardown' | 'gone' }

export type TerminalCloseResult = { closed: true } | { closed: false; running: string }

/** The window's terminals, from the preload script as `window.eregionTerminal` (absent in the web preview). */
export interface TerminalBridge {
  open(place: TerminalPlace, size: { cols: number; rows: number }): Promise<TerminalTab>
  /** Every open tab with what it has printed so far, to draw again after the window reloads. */
  list(): Promise<Array<TerminalTab & { screen: string }>>
  /** Folders a new terminal could start in for this place (each worktree and checkout, and home). */
  places(place: TerminalPlace): Promise<Array<{ label: string; place: TerminalPlace }>>
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  /** Tells the main process this much output has been drawn, so a busy tab can carry on. */
  ack(id: string, bytes: number): void
  close(id: string, force?: boolean): Promise<TerminalCloseResult>
  /** Starts the shell again in a tab whose shell exited. */
  restart(id: string, size: { cols: number; rows: number }): Promise<TerminalTab>
  rename(id: string, label: string): Promise<void>
  onMessage(listener: (message: TerminalMessage) => void): () => void
}

/** What describes another terminal the app may have been started from, and must not leak into this one. */
function isOtherTerminal(key: string): boolean {
  return (
    ['TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TERM_SESSION_ID', 'COLORTERM', 'TERMINFO', 'WINDOWID', 'TMUX', 'TMUX_PANE', 'STY', 'INSIDE_EMACS'].includes(key) ||
    /^(ITERM_|LC_TERMINAL|VSCODE_|WT_|KITTY_|ALACRITTY_|WEZTERM_|GHOSTTY_|P9K_|POWERLEVEL9K_|_P9K_)/.test(key)
  )
}

/**
 * A terminal's environment: what Eregion was opened with (minus its own variables, already dropped by the caller),
 * less anything describing another terminal, plus TERM, colour and Eregion's own names. LANG is set to a UTF-8
 * locale only when no locale is set, as apps opened from the Dock get none and zsh can't draw glyphs without it.
 */
export function terminalEnvironment(base: Record<string, string | undefined>, options: { appVersion: string; locale: string }): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || isOtherTerminal(key)) continue
    env[key] = value
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Eregion'
  env.TERM_PROGRAM_VERSION = options.appVersion
  env.EREGION_TERMINAL = '1'
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = `${localeName(options.locale)}.UTF-8`
  return env
}

/** `en-GB` → `en_GB`; anything unusable → `en_US`. */
export function localeName(locale: string): string {
  const match = locale.match(/^([a-z]{2,3})[-_]([A-Za-z]{2})\b/)
  return match ? `${match[1].toLowerCase()}_${match[2].toUpperCase()}` : 'en_US'
}

/** `PP-123 · api`, with ` — vim` while a program other than the shell runs. */
export function tabLabel(label: string, program: string | null): string {
  return program ? `${label} — ${program}` : label
}

/** The foreground program's name, or null when it's the shell itself (`zsh`, `-zsh`, `/bin/zsh`, `bash`). */
export function foregroundProgram(process: string, shell: string): string | null {
  const name = (value: string): string => value.replace(/^-/, '').split(/[\\/]/).pop() ?? value
  const current = name(process.trim())
  if (!current || current === name(shell) || ['login', 'wsl', 'wsl.exe', 'wslhost.exe', 'conhost.exe', 'OpenConsole.exe'].includes(current)) return null
  return current
}

export interface KeyLike {
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

export type TerminalAction = 'toggle' | 'new' | 'copy' | 'paste' | 'select-all' | 'clear' | 'find' | 'previous-tab' | 'next-tab' | 'line-start' | 'line-end' | 'delete-line'

/**
 * The keys the terminal panel keeps for itself rather than passing to the shell. Ctrl+` (by the key's place, so
 * any layout) toggles and Ctrl+Shift+` opens a new one, on every platform. On macOS the Cmd shortcuts copy, paste
 * and so on; elsewhere they're Ctrl+Shift, so Ctrl+C stays the shell's interrupt.
 */
export function terminalKey(event: KeyLike, platform: string): TerminalAction | null {
  const mac = platform === 'darwin'
  if (event.code === 'Backquote' && event.ctrlKey && !event.metaKey && !event.altKey) return event.shiftKey ? 'new' : 'toggle'
  const key = event.key.toLowerCase()
  if (mac) {
    if (!event.metaKey || event.ctrlKey || event.altKey) return null
    if (event.shiftKey) {
      if (event.code === 'BracketLeft' || key === '{') return 'previous-tab'
      if (event.code === 'BracketRight' || key === '}') return 'next-tab'
      return null
    }
    const mapped: Record<string, TerminalAction> = { c: 'copy', v: 'paste', a: 'select-all', k: 'clear', f: 'find', arrowleft: 'line-start', arrowright: 'line-end', backspace: 'delete-line' }
    return mapped[key] ?? null
  }
  if (event.ctrlKey && !event.metaKey && !event.altKey) {
    if (key === 'pageup') return 'previous-tab'
    if (key === 'pagedown') return 'next-tab'
    if (!event.shiftKey) return null
    const mapped: Record<string, TerminalAction> = { c: 'copy', v: 'paste', a: 'select-all', k: 'clear', f: 'find' }
    return mapped[key] ?? null
  }
  return null
}
