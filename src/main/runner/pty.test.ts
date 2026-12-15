import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IPty } from 'node-pty'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { foregroundProgram } from '@shared/terminal'
import { NativeRunner } from './native'
import type { Pty, PtySpawn } from './pty'
import { terminalWslEnv, WslRunner } from './wsl'

const options = { cwd: '/work/api', cols: 80, rows: 24, appVersion: '0.1.0', locale: 'en-GB' }

function fakeSpawn(): { spawn: PtySpawn; calls: { file: string; args: string[]; cwd?: string; env: Record<string, string> }[] } {
  const calls: { file: string; args: string[]; cwd?: string; env: Record<string, string> }[] = []
  const spawn: PtySpawn = (file, args, opts) => {
    calls.push({ file, args, cwd: opts.cwd, env: opts.env })
    return { pid: 1, process: file, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), write() {}, resize() {}, pause() {}, resume() {}, kill() {} } as unknown as IPty
  }
  return { spawn, calls }
}

describe('openTerminal command lines', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
  })

  it("starts the user's shell logged in, with the terminal's variables", () => {
    process.env.SHELL = '/opt/homebrew/bin/zsh'
    process.env.TERM_PROGRAM = 'iTerm.app'
    process.env.NODE_ENV = 'production'
    const { spawn, calls } = fakeSpawn()
    new NativeRunner('darwin', spawn).openTerminal(options)
    expect(calls[0]).toMatchObject({ file: '/opt/homebrew/bin/zsh', args: ['-il'], cwd: '/work/api' })
    expect(calls[0].env).toMatchObject({ TERM: 'xterm-256color', TERM_PROGRAM: 'Eregion', EREGION_TERMINAL: '1' })
    expect(calls[0].env.NODE_ENV).toBeUndefined()
  })

  it('falls back to the default shell', () => {
    delete process.env.SHELL
    const { spawn, calls } = fakeSpawn()
    new NativeRunner('linux', spawn).openTerminal(options)
    expect(calls[0].args).toEqual(['-il'])
    expect(calls[0].file).toMatch(/sh$/)
  })

  it('starts PowerShell on Windows', () => {
    const { spawn, calls } = fakeSpawn()
    new NativeRunner('win32', spawn).openTerminal(options)
    expect(calls[0]).toMatchObject({ file: 'powershell.exe', args: ['-NoLogo'] })
  })

  it('starts the default shell inside WSL, passing the variables through WSLENV', () => {
    process.env.WSLENV = 'USERPROFILE/p'
    const { spawn, calls } = fakeSpawn()
    new WslRunner('Ubuntu', spawn).openTerminal(options)
    expect(calls[0]).toMatchObject({ file: 'wsl.exe', args: ['-d', 'Ubuntu', '--cd', '/work/api'] })
    expect(calls[0].env.WSLENV).toBe('USERPROFILE/p:TERM/u:COLORTERM/u:TERM_PROGRAM/u:TERM_PROGRAM_VERSION/u:EREGION_TERMINAL/u')
    expect(terminalWslEnv(undefined)).toBe('TERM/u:COLORTERM/u:TERM_PROGRAM/u:TERM_PROGRAM_VERSION/u:EREGION_TERMINAL/u')
  })
})

/** Collects a terminal's output until it contains `text`. */
function waitFor(_pty: Pty, output: { text: string }, text: string | RegExp, timeoutMs = 8_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const check = (): void => {
      if (typeof text === 'string' ? output.text.includes(text) : text.test(output.text)) resolve()
      else if (Date.now() - started > timeoutMs) reject(new Error(`Timed out waiting for ${text}; got ${JSON.stringify(output.text.slice(-400))}`))
      else setTimeout(check, 25)
    }
    check()
  })
}

const zsh = ['/bin/zsh', '/usr/bin/zsh'].find((path) => existsSync(path))

describe.skipIf(process.platform === 'win32' || !zsh)('a real terminal', () => {
  const saved = { ...process.env }
  let home: string
  let work: string

  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), 'eregion-term-home-')))
    work = await realpath(await mkdtemp(join(tmpdir(), 'eregion-term-work-')))
    // A throwaway home, so the developer's own startup files aren't read.
    await writeFile(join(home, '.zprofile'), 'export FROM_ZPROFILE=yes\n')
    await writeFile(join(home, '.zshrc'), "export FROM_ZSHRC=yes\nPROMPT='%% '\nunsetopt BEEP\n")
    process.env = { ...saved, HOME: home, ZDOTDIR: home, SHELL: zsh as string }
  })
  afterEach(() => {
    process.env = { ...saved }
  })

  it('is a logged-in shell on a terminal, in the folder asked for, that resizes and exits', async () => {
    const pty = new NativeRunner().openTerminal({ ...options, cwd: work })
    const output = { text: '' }
    pty.onData((data) => (output.text += data))
    const exit = new Promise<{ code: number }>((resolve) => pty.onExit(resolve))
    await waitFor(pty, output, '% ')
    pty.write('[ -t 0 ] && echo "tty:yes $TERM $TERM_PROGRAM $FROM_ZPROFILE $FROM_ZSHRC $PWD"\r')
    await waitFor(pty, output, `tty:yes xterm-256color Eregion yes yes ${work}`)
    pty.resize(101, 30)
    pty.write('echo "cols:$(tput cols)"\r')
    await waitFor(pty, output, 'cols:101')
    // Ctrl+C interrupts a running program and gives the prompt back.
    pty.write('sleep 30\r')
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(pty.process).toBe('sleep')
    pty.write('\x03')
    await new Promise((resolve) => setTimeout(resolve, 300))
    // Back at the shell: the tab runs nothing of its own. node-pty may give "zsh", "-zsh" or "/bin/zsh".
    expect(foregroundProgram(pty.process, pty.shell)).toBeNull()
    pty.write('exit 3\r')
    expect((await exit).code).toBe(3)
  }, 20_000)

  it('hangs up the shell when killed', async () => {
    const pty = new NativeRunner().openTerminal({ ...options, cwd: work })
    const output = { text: '' }
    pty.onData((data) => (output.text += data))
    const exit = new Promise<{ code: number; signal?: number }>((resolve) => pty.onExit(resolve))
    await waitFor(pty, output, '% ')
    pty.kill()
    const result = await exit
    expect(result.signal ?? result.code).toBeTruthy()
  }, 20_000)
})
