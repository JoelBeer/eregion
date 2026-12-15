import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EregionEvent } from '@shared/api'
import { browseSubject, parseGitSubject } from '@shared/git'
import { createApi, type Host } from '../api'
import { openDatabase } from '../db'
import { git, makeRepo } from '../testing/git'

function fakeHost(): Host {
  const events: EregionEvent[] = []
  return {
    appVersion: '0.1.0',
    databasePath: ':memory:',
    pickFolder: async () => null,
    pickSaveFile: async () => null,
    pickOpenFile: async () => null,
    openExternal: async () => undefined,
    emit: (event) => events.push(event)
  }
}

describe('browse subjects', () => {
  it('round-trips and stays apart from commit and compare subjects', () => {
    expect(parseGitSubject(browseSubject(3, 'a1b2c3d4'))).toEqual({ kind: 'browse', repoId: 3, sha: 'a1b2c3d4' })
    expect(parseGitSubject('browse:3:main')).toBeNull()
    expect(parseGitSubject('commit:3:a1b2c3d4')?.kind).toBe('commit')
  })
})

describe.skipIf(process.platform === 'win32')('browsing a repo at a branch, tag or commit', () => {
  it("reads the ref's files with git, never the checkout's, and follows the code only on the checkout's commit", async () => {
    const api = createApi(openDatabase(':memory:'), fakeHost())
    const project = await api.createProject('Word Magic')
    const { clone } = await makeRepo({ 'app/Invoice.php': '<?php\nclass Invoice {}\n', 'README.md': 'v1\n' })
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com']]) git(clone, 'config', key, value)
    git(clone, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0')
    const first = git(clone, 'rev-parse', 'HEAD')

    // A branch with a new file and a changed one, then back to main.
    git(clone, 'switch', '-c', 'feature')
    await mkdir(join(clone, 'app/Http'), { recursive: true })
    await writeFile(join(clone, 'app/Http/InvoiceController.php'), '<?php\nfunction showInvoice() { return new Invoice(); }\n')
    await writeFile(join(clone, 'README.md'), 'v2\n')
    await writeFile(join(clone, 'logo.bin'), Buffer.from([0, 1, 2, 3]))
    git(clone, 'add', '-A')
    git(clone, 'commit', '-m', 'Add the controller')
    const feature = git(clone, 'rev-parse', 'HEAD')
    git(clone, 'switch', 'main')
    // An uncommitted change in the checkout, which browsing must not show.
    await writeFile(join(clone, 'README.md'), 'local edit\n')
    const repo = await api.addRepo(project.id, { name: 'api', path: clone, runtime: 'native', defaultBranch: 'main' })

    // The checkout's own commit: the language server can follow it.
    const current = await api.getBrowseRef(repo.id, null)
    expect(current).toMatchObject({ sha: first, navigable: true, checkoutBranch: 'main', checkoutChanged: 1, subject: browseSubject(repo.id, first) })
    expect((await api.navReadFile(current.subject, 'api', 'README.md')).text).toBe('v1\n')

    // A branch the checkout isn't on.
    const branch = await api.getBrowseRef(repo.id, 'feature')
    expect(branch).toMatchObject({ ref: 'feature', sha: feature, navigable: false })
    expect((await api.navFiles(branch.subject, 'api')).sort()).toEqual(['README.md', 'app/Http/InvoiceController.php', 'app/Invoice.php', 'logo.bin'])
    expect(await api.navReadFile(branch.subject, 'api', 'app/Http/InvoiceController.php')).toMatchObject({ language: 'php' })
    expect((await api.navReadFile(branch.subject, 'api', 'README.md')).text).toBe('v2\n')
    await expect(api.navReadFile(branch.subject, 'api', 'logo.bin')).rejects.toThrow('binary')
    await expect(api.navReadFile(branch.subject, 'api', 'missing.php')).rejects.toThrow("isn't in this commit")
    await expect(api.navReadFile(branch.subject, 'api', '../outside.txt')).rejects.toThrow()
    // Definitions by text, at the branch.
    expect(await api.navTextSearch(branch.subject, 'api', 'showInvoice', 'definition')).toEqual([{ path: 'app/Http/InvoiceController.php', line: 2, column: 10, text: 'function showInvoice() { return new Invoice(); }' }])
    expect((await api.navTextSearch(branch.subject, 'api', 'Invoice')).map((match) => match.path).sort()).toEqual(['app/Http/InvoiceController.php', 'app/Invoice.php'])
    // No language server there.
    await expect(api.navDefinition(branch.subject, 'api', 'app/Http/InvoiceController.php', 2, 35)).rejects.toThrow("isn't on this commit")
    await expect(api.navStatus(branch.subject, 'api')).rejects.toThrow("isn't on this commit")

    // A tag, and a short sha.
    const tag = await api.getBrowseRef(repo.id, 'v1.0.0')
    expect(tag).toMatchObject({ sha: first, navigable: true })
    expect((await api.navFiles(tag.subject, 'api')).sort()).toEqual(['README.md', 'app/Invoice.php'])
    expect(await api.navTextSearch(tag.subject, 'api', 'showInvoice')).toEqual([])
    const commit = await api.getBrowseRef(repo.id, feature.slice(0, 7))
    expect(commit.sha).toBe(feature)
    await expect(api.getBrowseRef(repo.id, 'no-such-branch')).rejects.toThrow('no branch, tag or commit called "no-such-branch"')

    // None of it touched the checkout.
    expect(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(git(clone, 'status', '--porcelain')).toBe('M README.md')
  })
})
