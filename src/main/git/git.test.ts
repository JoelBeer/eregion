import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { commitSubject, compareSubject, parseGitSubject } from '@shared/git'
import { NativeRunner } from '../runner/native'
import { git, makeRepo } from '../testing/git'
import { parseStatus, pullFastForward, readCheckout, switchBranch } from './checkout'
import { keysIn, prFallbackTitles, prNumbers, stageOf } from './gitApi'
import { parseNameStatus, readCommit, readLog, readTag, tagPlaces } from './log'
import { checkTag, createTag, deleteTags, releaseArgs } from './tagging'

const runner = new NativeRunner()

/** git with fixed dates, so commits made in one second still order the same way. */
function gitAt(date: string, cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
  }).trim()
}

let clock = 0
async function commit(cwd: string, file: string, message: string): Promise<string> {
  await mkdir(join(cwd, file, '..'), { recursive: true })
  await writeFile(join(cwd, file), `${message}\n`)
  git(cwd, 'add', '-A')
  gitAt(`2026-01-01T10:${String(clock++ % 60).padStart(2, '0')}:00Z`, cwd, 'commit', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

function setIdentity(cwd: string): void {
  git(cwd, 'config', 'user.name', 'Test')
  git(cwd, 'config', 'user.email', 'test@example.com')
}

describe('pure helpers', () => {
  it('parses git status for the branch, upstream and changes', () => {
    const output = ['# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +1 -3', '1 .M N... 100644 100644 100644 a b x.txt', '2 R. N... 100644 100644 100644 a b R100 y.txt\tz.txt', '? new.txt'].join('\n')
    expect(parseStatus(output)).toEqual({ branch: 'main', head: 'abc', upstream: 'origin/main', ahead: 1, behind: 3, changed: 2, untracked: 1 })
    expect(parseStatus('# branch.oid (initial)\n# branch.head (detached)')).toMatchObject({ branch: null, head: null })
  })

  it('parses name-status with renames', () => {
    expect(parseNameStatus('M\0a.txt\0R100\0old.txt\0new.txt\0A\0b.txt\0')).toEqual([
      { path: 'a.txt', oldPath: null, status: 'M' },
      { path: 'new.txt', oldPath: 'old.txt', status: 'R' },
      { path: 'b.txt', oldPath: null, status: 'A' }
    ])
  })

  it("names the stage from Eregion's commit subjects", () => {
    expect(stageOf('PP-12: Add invoices (build pass 2)')).toBe('Build pass 2')
    expect(stageOf('fix(PP-12): fix lint (ci attempt 1)')).toBe('CI fix 1')
    expect(stageOf('Add invoices')).toBeNull()
  })

  it('finds PR numbers in merge and squash subjects', () => {
    expect(prNumbers(['Merge pull request #12 from acme/pp-1-invoices', 'Add invoices (#14)', 'Fix (#3) typo', 'Plain'])).toEqual([14, 12])
  })

  it("titles a PR from its commit when GitHub can't be asked", () => {
    expect([...prFallbackTitles(['Merge pull request #12 from acme/pp-1-invoices', 'Add invoices (#14)'])]).toEqual([
      [12, 'Merged from acme/pp-1-invoices'],
      [14, 'Add invoices']
    ])
  })

  it('finds ticket keys in subjects and branch names', () => {
    expect(keysIn('Merge pull request #12 from acme/pp-1-invoices')).toEqual(['PP-1'])
    expect(keysIn('PP-12: Add invoices, see WM-3')).toEqual(['PP-12', 'WM-3'])
    expect(keysIn('UTF-8 isn’t a ticket but looks like one')).toEqual(['UTF-8'])
  })

  it('reads commit and compare subjects back', () => {
    expect(parseGitSubject(commitSubject(3, 'abc123'))).toEqual({ kind: 'commit', repoId: 3, sha: 'abc123' })
    expect(parseGitSubject(compareSubject(3, 'v1.54.6', 'release/v1.54.7'))).toEqual({ kind: 'compare', repoId: 3, from: 'v1.54.6', to: 'release/v1.54.7' })
    expect(parseGitSubject('ticket:3')).toBeNull()
  })

  it('makes the gh release command with its starting tag', () => {
    expect(releaseArgs('v1.54.8', 'v1.54.7')).toEqual(['gh', 'release', 'create', 'v1.54.8', '--verify-tag', '--title', 'v1.54.8', '--generate-notes', '--notes-start-tag', 'v1.54.7'])
    expect(releaseArgs('v1.0.0', null)).not.toContain('--notes-start-tag')
  })
})

describe.skipIf(process.platform === 'win32')('reading history', () => {
  it('pages the log, reads a commit and places it against tags', async () => {
    const { clone } = await makeRepo({ 'a.txt': 'one\n' })
    setIdentity(clone)
    git(clone, 'tag', 'v1.54.6')
    git(clone, 'tag', 'p1.0.0')
    const second = await commit(clone, 'b.txt', 'Second')
    const third = await commit(clone, 'dir/c.txt', 'Third')
    git(clone, 'tag', '-a', 'v1.54.7', '-m', 'Release 1.54.7')
    git(clone, 'tag', 'v1.55.0-rc.1')
    const fourth = await commit(clone, 'b.txt', 'Fourth')

    const all = await readLog(runner, clone, { kind: 'all' }, 0, 10)
    expect(all.map((item) => item.subject)).toEqual(['Fourth', 'Third', 'Second', 'Initial commit'])
    expect(all[0].parents).toEqual([third])
    expect((await readLog(runner, clone, { kind: 'head' }, 1, 2)).map((item) => item.subject)).toEqual(['Third', 'Second'])
    expect((await readLog(runner, clone, { kind: 'ref', ref: 'v1.54.6' }, 0, 10)).map((item) => item.subject)).toEqual(['Initial commit'])

    const detail = await readCommit(runner, clone, third)
    expect(detail).toMatchObject({ subject: 'Third', message: 'Third', committer: 'Test', files: [{ path: 'dir/c.txt', status: 'A', oldPath: null }] })
    const first = await readCommit(runner, clone, 'v1.54.6')
    expect(first.files).toEqual([{ path: 'a.txt', status: 'A', oldPath: null }])

    const places = await tagPlaces(runner, clone, second, 'v…')
    expect(places[0]).toEqual({ family: 'v…', since: 'v1.54.6', sinceCount: 1, firstIn: 'v1.54.7' })
    expect(places).toContainEqual({ family: 'p…', since: 'p1.0.0', sinceCount: 1, firstIn: null })
    // Only the release family, for a commit's details.
    expect((await tagPlaces(runner, clone, second, 'v…', true)).map((place) => place.family)).toEqual(['v…'])
    // A tagged commit is in its own tag; a pre-release doesn't count while a release does.
    expect((await tagPlaces(runner, clone, third, 'v…'))[0]).toMatchObject({ since: 'v1.54.7', sinceCount: 0, firstIn: 'v1.54.7' })
    expect((await tagPlaces(runner, clone, fourth, 'v…'))[0]).toMatchObject({ since: 'v1.54.7', sinceCount: 1, firstIn: null })

    const tag = await readTag(runner, clone, 'v1.54.7', ['v1.54.6', 'v1.54.7', 'p1.0.0', 'v1.55.0-rc.1'], false)
    expect(tag).toMatchObject({ annotated: true, sha: third, tagger: 'Test', message: 'Release 1.54.7', previous: { name: 'v1.54.6', count: 2 }, onOrigin: null })
    expect(await readTag(runner, clone, 'v1.54.6', ['v1.54.6'], true)).toMatchObject({ annotated: false, tagger: null, previous: null, onOrigin: false })
  })
})

describe.skipIf(process.platform === 'win32')('switching your checkout', () => {
  it('switches, tracks, creates, and refuses to lose changes', async () => {
    const { clone, root } = await makeRepo({ 'a.txt': 'one\n' })
    setIdentity(clone)
    git(clone, 'switch', '-c', 'feature')
    await commit(clone, 'f.txt', 'Feature')
    git(clone, 'push', '-u', 'origin', 'feature')
    git(clone, 'switch', 'main')
    git(clone, 'branch', '-D', 'feature')

    // Tracking origin's branch makes a local one.
    expect(await switchBranch(runner, clone, 'api', { kind: 'track', remoteBranch: 'origin/feature' }, false)).toEqual({ branch: 'feature', stashed: null })
    expect((await readCheckout(runner, clone)).upstream).toBe('origin/feature')
    await switchBranch(runner, clone, 'api', { kind: 'branch', branch: 'main' }, false)

    // Changes stop a switch unless stashed.
    await writeFile(join(clone, 'a.txt'), 'changed\n')
    await expect(switchBranch(runner, clone, 'api', { kind: 'branch', branch: 'feature' }, false)).rejects.toThrow('Your checkout of api has 1 changed file. Commit them, or stash them and switch.')
    expect(await switchBranch(runner, clone, 'api', { kind: 'branch', branch: 'feature' }, true)).toEqual({ branch: 'feature', stashed: 'Eregion: before switching to feature' })
    expect(git(clone, 'stash', 'list')).toContain('Eregion: before switching to feature')

    // A new branch from a tag.
    git(clone, 'tag', 'v1.0.0', 'main')
    expect(await switchBranch(runner, clone, 'api', { kind: 'create', name: 'hotfix/1.0.1', from: 'v1.0.0' }, false)).toMatchObject({ branch: 'hotfix/1.0.1' })
    await expect(switchBranch(runner, clone, 'api', { kind: 'create', name: 'bad name', from: 'main' }, false)).rejects.toThrow("can't be a branch name")

    // A ticket's branch in another worktree.
    git(clone, 'worktree', 'add', '-b', 'pp-1-ticket', join(root, 'pp-1'), 'main')
    await expect(switchBranch(runner, clone, 'api', { kind: 'branch', branch: 'pp-1-ticket' }, false)).rejects.toThrow('checked out in another worktree')
  })

  it('refuses during a merge', async () => {
    const { clone } = await makeRepo({ 'a.txt': 'one\n' })
    setIdentity(clone)
    git(clone, 'switch', '-c', 'other')
    await commit(clone, 'a.txt', 'Other')
    git(clone, 'switch', 'main')
    await commit(clone, 'a.txt', 'Mine')
    // Both changed a.txt, so the merge stops with a conflict.
    expect(() => git(clone, 'merge', 'other')).toThrow()
    expect((await readCheckout(runner, clone)).operation).toBe('merge')
    await expect(switchBranch(runner, clone, 'api', { kind: 'branch', branch: 'other' }, true)).rejects.toThrow('api is in the middle of a merge')
  })

  it('fast-forwards only', async () => {
    const { clone, root, origin } = await makeRepo({ 'a.txt': 'one\n' })
    setIdentity(clone)
    const other = join(root, 'other')
    git(root, 'clone', origin, other)
    setIdentity(other)
    await commit(other, 'b.txt', 'From elsewhere')
    git(other, 'push')
    git(clone, 'fetch')
    expect(await pullFastForward(runner, clone)).toBe('Pulled 1 commit into main')
    expect(await pullFastForward(runner, clone)).toBe('main is up to date with origin/main')
    await commit(other, 'c.txt', 'More')
    git(other, 'push')
    await commit(clone, 'd.txt', 'Mine')
    git(clone, 'fetch')
    await expect(pullFastForward(runner, clone)).rejects.toThrow("can't be fast-forwarded")
  })
})

describe.skipIf(process.platform === 'win32')('tagging', () => {
  it('checks, creates, pushes and deletes tags', async () => {
    const { clone, origin } = await makeRepo({ '.github/workflows/deploy.yml': "on:\n  push:\n    tags: ['v*']\n", '.github/workflows/test.yml': 'on:\n  pull_request:\n' })
    setIdentity(clone)
    git(clone, 'tag', 'v1.54.7')
    const ahead = await commit(clone, 'b.txt', 'Second')

    expect(await checkTag(runner, clone, ahead, 'v1.54.7')).toMatchObject({ problem: 'v1.54.7 is already a tag' })
    expect((await checkTag(runner, clone, ahead, 'bad..name')).problem).toBe('"bad..name" can\'t be a tag name')
    const check = await checkTag(runner, clone, ahead, 'v1.54.8')
    expect(check).toEqual({
      problem: null,
      previous: { name: 'v1.54.7', count: 1 },
      notAfter: null,
      hasOrigin: true,
      onOrigin: false,
      workflows: [{ file: 'deploy.yml', patterns: ['v*'] }],
      releaseFrom: 'v1.54.7'
    })
    // A lower version than the family's highest is out of order.
    expect((await checkTag(runner, clone, ahead, 'v1.54.5')).notAfter).toBe('v1.54.7')

    const created = await createTag(runner, clone, { sha: ahead, name: 'v1.54.8', message: '', push: true, release: false })
    expect(created).toEqual({ name: 'v1.54.8', pushed: true, pushError: null, releaseUrl: null, releaseError: null })
    expect(git(origin, 'tag', '--list')).toContain('v1.54.8')
    expect(git(clone, 'for-each-ref', '--format=%(objecttype) %(contents:subject)', 'refs/tags/v1.54.8')).toBe('tag v1.54.8')

    // Deleting goes everywhere the tag is: origin first, then here.
    await createTag(runner, clone, { sha: ahead, name: 'p1.0.0', message: 'Mobile', push: false, release: false })
    git(clone, 'push', 'origin', 'v1.54.7')
    // Here only: origin keeps its copy.
    git(clone, 'tag', 'scratch')
    git(clone, 'push', 'origin', 'scratch')
    expect(await deleteTags(runner, clone, ['scratch'], false)).toEqual({ deleted: ['scratch'], deletedFromOrigin: [], originError: null })
    expect(git(origin, 'tag', '--list')).toContain('scratch')
    await expect(deleteTags(runner, clone, ['scratch'], false)).rejects.toThrow("There's no tag called scratch here")
    // Origin only, from here: it's deleted there.
    expect(await deleteTags(runner, clone, ['scratch'], true)).toEqual({ deleted: [], deletedFromOrigin: ['scratch'], originError: null })
    expect(await deleteTags(runner, clone, ['v1.54.8', 'v1.54.7', 'p1.0.0'], true)).toEqual({ deleted: ['v1.54.8', 'v1.54.7', 'p1.0.0'], deletedFromOrigin: ['v1.54.8', 'v1.54.7'], originError: null })
    expect(git(clone, 'tag', '--list')).toBe('')
    expect(git(origin, 'tag', '--list')).toBe('')
    await expect(deleteTags(runner, clone, ['v9.9.9'], true)).rejects.toThrow("There's no tag called v9.9.9 here or on origin")
    await expect(deleteTags(runner, clone, ['--force'], true)).rejects.toThrow("isn't a tag name")
  })

  it('keeps the tag when the push is refused', async () => {
    const { clone, origin } = await makeRepo({ 'a.txt': 'one\n' })
    setIdentity(clone)
    // A hook on origin that refuses every tag.
    await writeFile(join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "tags are protected" >&2\nexit 1\n', { mode: 0o755 })
    const created = await createTag(runner, clone, { sha: 'HEAD', name: 'v1.0.0', message: '', push: true, release: true })
    expect(created.pushed).toBe(false)
    expect(created.pushError).toContain('tags are protected')
    expect(git(clone, 'tag', '--list')).toBe('v1.0.0')

    // Origin refuses deleting too: the tag isn't on origin, so it goes here. Push one by hand past the hook to
    // see a refused delete leave the local copy.
    await writeFile(join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    git(clone, 'push', 'origin', 'v1.0.0')
    await writeFile(join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "tags are protected" >&2\nexit 1\n', { mode: 0o755 })
    const deleted = await deleteTags(runner, clone, ['v1.0.0'], true)
    expect(deleted).toMatchObject({ deleted: [], deletedFromOrigin: [] })
    expect(deleted.originError).toContain('tags are protected')
    expect(git(clone, 'tag', '--list')).toBe('v1.0.0')
  })
})
