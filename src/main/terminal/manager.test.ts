import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TerminalMessage, TerminalPlace } from '@shared/terminal'
import { NativeRunner } from '../runner/native'
import { TerminalManager } from './manager'

const zsh = ['/bin/zsh', '/usr/bin/zsh'].find((path) => existsSync(path))
const size = { cols: 80, rows: 24 }

function until(check: () => boolean, timeoutMs = 8_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = (): void => {
      if (check()) resolve()
      else if (Date.now() - started > timeoutMs) reject(new Error('Timed out'))
      else setTimeout(tick, 25)
    }
    tick()
  })
}

describe.skipIf(process.platform === 'win32' || !zsh)('TerminalManager', () => {
  const saved = { ...process.env }
  let home: string
  let work: string
  let messages: TerminalMessage[]
  let manager: TerminalManager

  const output = (id: string): string => messages.flatMap((message) => ('data' in message && message.id === id ? [message.data] : [])).join('')

  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), 'eregion-term-home-')))
    work = await realpath(await mkdtemp(join(tmpdir(), 'eregion-term-work-')))
    await mkdir(join(work, 'api'))
    await mkdir(join(work, 'web'))
    await writeFile(join(home, '.zshrc'), "PROMPT='%% '\n")
    process.env = { ...saved, HOME: home, ZDOTDIR: home, SHELL: zsh as string }
    messages = []
    const runner = new NativeRunner()
    manager = new TerminalManager({
      resolve: async (place: TerminalPlace) => ({ runner, cwd: place.kind === 'repo' ? join(work, place.repoId === 1 ? 'api' : 'web') : home, label: place.kind === 'repo' ? (place.repoId === 1 ? 'api' : 'web') : '~' }),
      places: async () => [],
      send: (message) => messages.push(message),
      appVersion: '0.1.0',
      locale: 'en-GB'
    })
  })
  afterEach(async () => {
    await manager.shutdown()
    process.env = { ...saved }
  })

  it('opens in the place asked for, takes keys, and keeps what it printed', async () => {
    const tab = await manager.open({ kind: 'repo', repoId: 1 }, size)
    expect(tab).toMatchObject({ label: 'api', cwd: join(work, 'api'), program: null, exited: null })
    await until(() => output(tab.id).includes('% '))
    manager.write(tab.id, 'echo "here:$PWD"\r')
    await until(() => output(tab.id).includes(`here:${join(work, 'api')}`))
    expect(manager.list()[0].screen).toContain(`here:${join(work, 'api')}`)
    // Not a tab, not a string: dropped.
    manager.write('nope', 'echo x\r')
    manager.write(tab.id, 42)
  }, 20_000)

  it('closes a tab whose shell exits cleanly, and keeps one that fails', async () => {
    const clean = await manager.open({ kind: 'home' }, size)
    const failing = await manager.open({ kind: 'home' }, size)
    await until(() => output(clean.id).includes('% ') && output(failing.id).includes('% '))
    manager.write(clean.id, 'exit\r')
    manager.write(failing.id, 'exit 2\r')
    await until(() => messages.some((message) => 'closed' in message && message.id === clean.id))
    await until(() => messages.some((message) => 'exit' in message && message.id === failing.id))
    expect(manager.list().map((tab) => [tab.id, tab.exited?.code])).toEqual([[failing.id, 2]])
    const again = await manager.restart(failing.id, size)
    expect(again.exited).toBeNull()
  }, 20_000)

  it('asks before closing a tab with a program running, and stops it when told to', async () => {
    const tab = await manager.open({ kind: 'home' }, size)
    await until(() => output(tab.id).includes('% '))
    manager.write(tab.id, 'sleep 1000\r')
    await until(() => manager.runningPrograms().length === 1)
    expect(manager.runningPrograms()).toEqual([{ label: '~', program: 'sleep' }])
    expect(await manager.close(tab.id)).toEqual({ closed: false, running: 'sleep' })
    expect(await manager.close(tab.id, true)).toEqual({ closed: true })
    expect(manager.list()).toEqual([])
  }, 20_000)

  it('pauses a tab whose output the window has not drawn, and carries on once it has', async () => {
    const tab = await manager.open({ kind: 'home' }, size)
    await until(() => output(tab.id).includes('% '))
    manager.write(tab.id, 'yes\r')
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const sent = output(tab.id).length
    // Over the 1 MB mark the shell is paused, so what's sent stops growing.
    expect(sent).toBeGreaterThan(1024 * 1024)
    expect(sent).toBeLessThan(4 * 1024 * 1024)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(output(tab.id).length - sent).toBeLessThan(256 * 1024)
    manager.ack(tab.id, sent)
    await until(() => output(tab.id).length > sent + 64 * 1024)
    manager.write(tab.id, '\x03')
  }, 20_000)

  it('stops only the terminals in a removed folder, saying why', async () => {
    const api = await manager.open({ kind: 'repo', repoId: 1 }, size)
    const web = await manager.open({ kind: 'repo', repoId: 2 }, size)
    await until(() => output(api.id).includes('% ') && output(web.id).includes('% '))
    expect(manager.countIn(join(work, 'api'))).toBe(1)
    await manager.closeIn(join(work, 'api'))
    expect(messages).toContainEqual({ id: api.id, closed: 'teardown' })
    expect(manager.list().find((tab) => tab.id === web.id)?.closedBy).toBeNull()
    expect(manager.countIn(join(work, 'api'))).toBe(0)
  }, 20_000)
})
