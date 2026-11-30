import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_NAV_SETTINGS, type NavSettings } from '@shared/nav'
import { openDatabase } from '../db'
import { NativeRunner } from '../runner/native'
import { git, makeRepo } from '../testing/git'
import { createNavApi, parseGrep } from './navApi'
import { LanguageServers, NotInstalled, type NavPlace } from './servers'

const FAKE = resolve('src/main/testing/fake-lsp.mjs')
const runner = new NativeRunner()

async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out')
    await new Promise((wait) => setTimeout(wait, 20))
  }
}

describe.skipIf(process.platform === 'win32')('LanguageServers', () => {
  it('starts a server per worktree, follows its indexing, borrows the main vendor and stops idle ones', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'eregion-lsp-'))
    const main = join(scratch, 'main')
    const worktree = join(scratch, 'worktree')
    await mkdir(join(main, 'vendor'), { recursive: true })
    await mkdir(join(worktree, 'app/Billing'), { recursive: true })
    const log = join(scratch, 'log')
    process.env.FAKE_LSP_LOG = log
    const changes: string[] = []
    const servers = new LanguageServers({ cacheRoot: async () => join(scratch, 'cache'), changed: (root) => changes.push(root), idleMs: 0 })
    const settings: NavSettings = { ...DEFAULT_NAV_SETTINGS, command: FAKE }
    const place: NavPlace = { runner, root: worktree, mainPath: main, settings }
    const file = 'app/Billing/Invoice.php'
    await (await import('node:fs/promises')).writeFile(join(worktree, file), '<?php\nclass Invoice {}\n')

    expect(servers.status(place).state).toBe('idle')
    const definitions = await servers.definition(place, file, 'php', 12, 21)
    expect(definitions).toEqual([
      { path: 'app/Billing/Invoice.php', line: 12, column: 21, endLine: 12, endColumn: 26 },
      { path: '/opt/vendor/laravel/Log.php', line: 22, column: 1, endLine: 22, endColumn: 4 }
    ])
    await until(() => servers.status(place).state === 'ready')
    expect(changes.length).toBeGreaterThan(0)

    // The worktree has no vendor of its own, so the main checkout's is indexed instead; .claude copies never are.
    const hover = (await servers.hover(place, file, 'php', 1, 1)) ?? ''
    expect(hover).toContain(`"includePaths":["${join(main, 'vendor')}"]`)
    expect(hover).toContain('**/.claude/**')
    expect(await servers.references(place, file, 'php', 12, 21)).toEqual([{ path: 'app/Http/InvoiceController.php', line: 40, column: 9, endLine: 40, endColumn: 14 }])
    expect((await servers.documentSymbols(place, file, 'php')).map((symbol) => [symbol.name, symbol.children.map((child) => child.name)])).toEqual([['Invoice', ['total']]])
    expect((await servers.workspaceSymbols(place, 'Inv'))[0]).toMatchObject({ name: 'Invoice', container: 'App\\Billing', location: { path: 'app/Billing/Invoice.php', line: 3 } })
    await expect(servers.hover(place, 'resources/app.js', 'javascript', 1, 1)).rejects.toThrow("doesn't read javascript")

    // The file was opened once, however many questions were asked about it.
    expect((await readFile(log, 'utf8')).split('\n').filter((line) => line === 'textDocument/didOpen')).toHaveLength(1)

    await servers.stopFor(worktree)
    expect(servers.status(place).state).toBe('idle')
    await expect(servers.ensure({ ...place, settings: { ...settings, command: join(scratch, 'missing-server') } })).rejects.toBeInstanceOf(NotInstalled)
    await expect(servers.ensure({ ...place, settings: { ...settings, enabled: false } })).rejects.toThrow('Code navigation is off')
    await servers.stopAll()
    delete process.env.FAKE_LSP_LOG
  }, 30_000)

  it('stops the least recently used server when too many run', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'eregion-lsp-'))
    const servers = new LanguageServers({ cacheRoot: async () => join(scratch, 'cache'), changed: () => undefined, max: 1 })
    const place = (name: string): NavPlace => ({ runner, root: join(scratch, name), mainPath: join(scratch, name), settings: { ...DEFAULT_NAV_SETTINGS, command: FAKE } })
    for (const name of ['one', 'two']) await mkdir(join(scratch, name))
    await servers.ensure(place('one'))
    await servers.ensure(place('two'))
    expect(servers.status(place('one')).state).toBe('idle')
    expect(servers.status(place('two')).state).not.toBe('idle')
    await servers.stopAll()
  }, 30_000)
})

describe('code navigation API', () => {
  it('reads tracked files, refuses paths outside the worktree, and searches text', async () => {
    const repo = await makeRepo({ 'app/Invoice.php': '<?php\nclass Invoice { public function total() {} }\n', 'app/Order.php': '<?php\n$invoice->total();\n// totals\n', 'vendor/x/Total.php': '<?php total();\n' })
    const db = openDatabase(':memory:')
    const servers = new LanguageServers({ cacheRoot: async () => join(repo.root, 'cache'), changed: () => undefined })
    const api = createNavApi({ db, servers, changed: () => undefined, targets: async () => [{ repo: 'app', repoId: 1, mainPath: repo.clone, runner, path: repo.clone, base: 'origin/main', branch: null }] })
    expect((await api.navFiles('ticket:1', 'app')).sort()).toEqual(['app/Invoice.php', 'app/Order.php', 'vendor/x/Total.php'])
    expect(await api.navReadFile('ticket:1', 'app', 'app/Invoice.php')).toEqual({ text: '<?php\nclass Invoice { public function total() {} }\n', language: 'php' })
    await expect(api.navReadFile('ticket:1', 'app', '../../etc/passwd')).rejects.toThrow("isn't in this worktree")
    await expect(api.navReadFile('ticket:1', 'app', '/etc/passwd')).rejects.toThrow("isn't in this worktree")
    expect(await api.navTextSearch('ticket:1', 'app', 'total')).toEqual([
      { path: 'app/Invoice.php', line: 2, column: 33, text: 'class Invoice { public function total() {} }' },
      { path: 'app/Order.php', line: 2, column: 11, text: '$invoice->total();' }
    ])
    expect(await api.navTextSearch('ticket:1', 'app', 'nothing')).toEqual([])
    expect(await api.navTextSearch('ticket:1', 'app', 'total', 'definition')).toEqual([{ path: 'app/Invoice.php', line: 2, column: 33, text: 'class Invoice { public function total() {} }' }])
    expect(await api.navTextSearch('ticket:1', 'app', "x'; rm -rf /")).toEqual([])
    expect(await api.saveNavSettings(1, { beforeIndexing: 'composer install --no-scripts' })).toMatchObject({ enabled: true, server: 'intelephense', beforeIndexing: 'composer install --no-scripts' })
    expect((await api.getNavSettings(1)).beforeIndexing).toBe('composer install --no-scripts')
    git(repo.clone, 'status')
    await servers.stopAll()
  })

  it('parses git grep output with colons in the text', () => {
    expect(parseGrep('app/A.php:3:9:$a = "x:y";\nnot a match\n')).toEqual([{ path: 'app/A.php', line: 3, column: 9, text: '$a = "x:y";' }])
  })
})
