import type { ChildProcess } from 'node:child_process'
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, posix, win32 } from 'node:path'
import type { Runtime } from '@shared/types'
import { userInfo } from 'node:os'
import { terminalEnvironment } from '@shared/terminal'
import { commandEnvironment, defaultShell, needsLoginShell, withoutAppOnly } from './environment'
import { startPty, type Pty, type PtySpawn, type TerminalOptions } from './pty'
import { collect, start } from './process'
import { posixKillTree, type ExecOptions, type ExecResult, type Runner } from './types'

/** Runs commands directly on the host: Mac, Linux, or Windows repos that live on Windows. */
export class NativeRunner implements Runner {
  readonly runtime: Runtime = { kind: 'native' }

  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly spawnPty?: PtySpawn
  ) {}

  /**
   * The user's shell as iTerm starts it, logged in and interactive (`-il`), so it reads its own startup files. Its
   * environment is what Eregion was opened with, not the login environment commands get: the shell builds that
   * itself, and layering it on top would put every PATH entry in twice. On Windows, PowerShell.
   */
  openTerminal(options: TerminalOptions): Pty {
    const env = terminalEnvironment(withoutAppOnly(process.env), options)
    if (this.platform === 'win32') {
      return startPty({ file: process.env.EREGION_POWERSHELL || 'powershell.exe', args: ['-NoLogo'], cwd: options.cwd, env, cols: options.cols, rows: options.rows }, this.spawnPty)
    }
    let account: string | undefined
    try {
      account = userInfo().shell ?? undefined
    } catch {
      account = undefined
    }
    const shell = process.env.SHELL || account || defaultShell(this.platform)
    return startPty({ file: shell, args: ['-il'], cwd: options.cwd, env, cols: options.cols, rows: options.rows }, this.spawnPty)
  }

  exec(argv: string[], options: ExecOptions = {}): Promise<ExecResult> {
    const [file, ...args] = argv
    return collect(file, args, { cwd: options.cwd, env: commandEnvironment(options.env), timeoutMs: options.timeoutMs, input: options.input, signal: options.signal })
  }

  spawn(argv: string[], options: ExecOptions = {}): ChildProcess {
    const [file, ...args] = argv
    return start(file, args, { cwd: options.cwd, env: commandEnvironment(options.env) })
  }

  /** Commands already start with the user's terminal environment, so bash only logs in when that couldn't be read. */
  get loginShell(): boolean {
    return needsLoginShell()
  }

  shell(commandLine: string): string[] {
    return this.platform === 'win32' ? ['cmd.exe', '/d', '/s', '/c', commandLine] : ['bash', this.loginShell ? '-lc' : '-c', commandLine]
  }

  async readFile(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8')
    } catch {
      return null
    }
  }

  async writeFile(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content, 'utf8')
  }

  async exists(path: string): Promise<boolean> {
    try {
      await access(path)
      return true
    } catch {
      return false
    }
  }

  async copyFile(from: string, to: string): Promise<void> {
    await mkdir(dirname(to), { recursive: true })
    await copyFile(from, to)
  }

  async killTree(pid: number): Promise<void> {
    if (this.platform === 'win32') {
      await collect('taskkill', ['/T', '/F', '/PID', String(pid)])
    } else {
      await collect('bash', ['-c', posixKillTree(pid)])
    }
  }

  join(...segments: string[]): string {
    return this.platform === 'win32' ? win32.join(...segments) : posix.join(...segments)
  }

  toHostPath(path: string): string {
    return path
  }

  fromHostPath(path: string): string {
    return path
  }
}
