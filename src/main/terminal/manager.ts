import { randomUUID } from 'node:crypto'
import { foregroundProgram, type TerminalCloseResult, type TerminalMessage, type TerminalPlace, type TerminalTab } from '@shared/terminal'
import type { Runner } from '../runner'
import type { Pty } from '../runner/pty'

/** Where a place's terminal starts: its runner, its folder inside that runtime, and its name. */
export interface ResolvedPlace {
  runner: Runner
  cwd: string
  label: string
}

export interface TerminalDeps {
  resolve(place: TerminalPlace): Promise<ResolvedPlace>
  /** Every folder a terminal could start in for this place, for the panel's ▾. */
  places(place: TerminalPlace): Promise<Array<{ label: string; place: TerminalPlace }>>
  send(message: TerminalMessage): void
  appVersion: string
  locale: string
  /** Timers, replaced in tests. */
  setTimeout?: (callback: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

interface Tab {
  info: TerminalTab
  runner: Runner
  pty: Pty | null
  /** What it has printed, for drawing again after the window reloads; the last 2 MB. */
  screen: string
  pending: string
  flush: unknown
  /** Output sent but not yet drawn; over HIGH the shell is paused until it's under LOW. */
  unacked: number
  paused: boolean
  /** Resolves once the shell has exited. */
  exited: Promise<void>
  markExited: () => void
}

const SCREEN_LIMIT = 2 * 1024 * 1024
const HIGH = 1024 * 1024
const LOW = 256 * 1024
const BATCH_MS = 8
/** How long a hung-up shell gets before what's left is stopped. */
const KILL_WAIT_MS = 3_000
const INPUT_LIMIT = 1024 * 1024

/**
 * The window's terminals (plan 7): one shell per tab, on a pseudo-terminal from its repo's runner. Output is
 * batched every 8 ms, and a tab whose output the window hasn't drawn yet is paused past 1 MB. Output is kept in
 * memory for the tab's life only: never in the database or the logs.
 */
export class TerminalManager {
  private readonly tabs = new Map<string, Tab>()
  private readonly setTimer: (callback: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void
  private watch: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: TerminalDeps) {
    this.setTimer = deps.setTimeout ?? ((callback, ms) => setTimeout(callback, ms))
    this.clearTimer = deps.clearTimeout ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  async open(place: TerminalPlace, size: { cols: number; rows: number }): Promise<TerminalTab> {
    const where = await this.deps.resolve(place)
    const id = randomUUID()
    let markExited = (): void => undefined
    const exited = new Promise<void>((resolve) => (markExited = resolve))
    const tab: Tab = {
      info: { id, label: where.label, place, cwd: where.cwd, program: null, exited: null, closedBy: null },
      runner: where.runner,
      pty: null,
      screen: '',
      pending: '',
      flush: null,
      unacked: 0,
      paused: false,
      exited,
      markExited
    }
    this.tabs.set(id, tab)
    this.start(tab, size)
    this.watchPrograms()
    return { ...tab.info }
  }

  private start(tab: Tab, size: { cols: number; rows: number }): void {
    if (!tab.runner.openTerminal) throw new Error("This repo's runtime can't open a terminal")
    const pty = tab.runner.openTerminal({ cwd: tab.info.cwd, cols: size.cols, rows: size.rows, appVersion: this.deps.appVersion, locale: this.deps.locale })
    tab.pty = pty
    tab.info.exited = null
    pty.onData((data) => this.output(tab, data))
    pty.onExit((exit) => {
      this.sendPending(tab)
      tab.pty = null
      tab.markExited()
      if (!this.tabs.has(tab.info.id)) return
      if (exit.code === 0 && !exit.signal) {
        this.tabs.delete(tab.info.id)
        this.deps.send({ id: tab.info.id, closed: 'gone' })
      } else {
        tab.info.exited = exit
        tab.info.program = null
        this.deps.send({ id: tab.info.id, exit })
      }
    })
  }

  private output(tab: Tab, data: string): void {
    tab.screen = (tab.screen + data).slice(-SCREEN_LIMIT)
    tab.pending += data
    if (tab.flush === null) tab.flush = this.setTimer(() => this.sendPending(tab), BATCH_MS)
  }

  private sendPending(tab: Tab): void {
    if (tab.flush !== null) this.clearTimer(tab.flush)
    tab.flush = null
    if (!tab.pending) return
    const data = tab.pending
    tab.pending = ''
    tab.unacked += data.length
    if (tab.unacked > HIGH && !tab.paused && tab.pty) {
      tab.paused = true
      tab.pty.pause()
    }
    this.deps.send({ id: tab.info.id, data })
  }

  /** Every open tab with what it has printed, to draw after the window opens or reloads. */
  list(): Array<TerminalTab & { screen: string }> {
    return [...this.tabs.values()].map((tab) => ({ ...tab.info, screen: tab.screen }))
  }

  places(place: TerminalPlace): Promise<Array<{ label: string; place: TerminalPlace }>> {
    return this.deps.places(place)
  }

  /** Keys and pastes: a known tab, a string, at most 1 MB. Anything else is dropped. */
  write(id: unknown, data: unknown): void {
    if (typeof id !== 'string' || typeof data !== 'string' || data.length > INPUT_LIMIT) return
    this.tabs.get(id)?.pty?.write(data)
  }

  resize(id: unknown, cols: unknown, rows: unknown): void {
    if (typeof id !== 'string' || typeof cols !== 'number' || typeof rows !== 'number' || !Number.isFinite(cols) || !Number.isFinite(rows)) return
    this.tabs.get(id)?.pty?.resize(Math.round(cols), Math.round(rows))
  }

  ack(id: unknown, bytes: unknown): void {
    if (typeof id !== 'string' || typeof bytes !== 'number') return
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.unacked = Math.max(0, tab.unacked - bytes)
    if (tab.paused && tab.unacked < LOW && tab.pty) {
      tab.paused = false
      tab.pty.resume()
    }
  }

  /** The program a tab is running, when it isn't the shell. */
  private program(tab: Tab): string | null {
    return tab.pty ? foregroundProgram(tab.pty.process, tab.pty.shell) : null
  }

  /** Checks once a second what each tab is running, for its name. */
  private watchPrograms(): void {
    if (this.watch) return
    this.watch = setInterval(() => {
      if (this.tabs.size === 0 && this.watch) {
        clearInterval(this.watch)
        this.watch = null
        return
      }
      for (const tab of this.tabs.values()) {
        const program = this.program(tab)
        if (program !== tab.info.program) {
          tab.info.program = program
          this.deps.send({ id: tab.info.id, program })
        }
      }
    }, 1_000)
    this.watch.unref?.()
  }

  /** Closes a tab. With a program running it asks first, unless `force`. */
  async close(id: string, force = false): Promise<TerminalCloseResult> {
    const tab = this.tabs.get(id)
    if (!tab) return { closed: true }
    const running = this.program(tab)
    if (running && !force) return { closed: false, running }
    this.tabs.delete(id)
    await this.stop(tab)
    return { closed: true }
  }

  /** Hangs up the shell (which passes it on to its jobs); whatever's left after 3 seconds is stopped. */
  private async stop(tab: Tab): Promise<void> {
    const pty = tab.pty
    if (!pty) return
    if (tab.paused) pty.resume()
    pty.kill()
    let timer: unknown = null
    const waited = new Promise<'timeout'>((resolve) => (timer = this.setTimer(() => resolve('timeout'), KILL_WAIT_MS)))
    const result = await Promise.race([tab.exited.then(() => 'exited' as const), waited])
    this.clearTimer(timer)
    if (result === 'timeout') await tab.runner.killTree(pty.pid).catch(() => undefined)
  }

  async restart(id: string, size: { cols: number; rows: number }): Promise<TerminalTab> {
    const tab = this.tabs.get(id)
    if (!tab) throw new Error('That terminal has closed')
    if (tab.pty) return { ...tab.info }
    let markExited = (): void => undefined
    tab.exited = new Promise<void>((resolve) => (markExited = resolve))
    tab.markExited = markExited
    tab.unacked = 0
    tab.paused = false
    tab.info.closedBy = null
    this.start(tab, size)
    return { ...tab.info }
  }

  rename(id: string, label: string): void {
    const tab = this.tabs.get(id)
    const name = label.trim()
    if (tab && name) tab.info.label = name.slice(0, 80)
  }

  /** The tabs running a program other than the shell, for asking before quitting. */
  runningPrograms(): { label: string; program: string }[] {
    return [...this.tabs.values()].flatMap((tab) => {
      const program = this.program(tab)
      return program ? [{ label: tab.info.label, program }] : []
    })
  }

  /** How many open terminals are in a folder (a worktree about to be removed). */
  countIn(path: string): number {
    return [...this.tabs.values()].filter((tab) => tab.pty && inside(tab.info.cwd, path)).length
  }

  /** Stops the terminals started in a folder that's about to be removed. Their tabs stay, saying so. */
  async closeIn(path: string): Promise<void> {
    const tabs = [...this.tabs.values()].filter((tab) => tab.pty && inside(tab.info.cwd, path))
    await Promise.all(
      tabs.map(async (tab) => {
        tab.info.closedBy = 'teardown'
        this.deps.send({ id: tab.info.id, closed: 'teardown' })
        await this.stop(tab)
      })
    )
  }

  /** Stops every terminal, when Eregion quits. */
  async shutdown(): Promise<void> {
    if (this.watch) clearInterval(this.watch)
    this.watch = null
    const tabs = [...this.tabs.values()]
    this.tabs.clear()
    await Promise.all(tabs.map((tab) => this.stop(tab)))
  }
}

function inside(path: string, folder: string): boolean {
  const trimmed = folder.replace(/[\\/]+$/, '')
  return path === trimmed || path.startsWith(`${trimmed}/`) || path.startsWith(`${trimmed}\\`)
}
