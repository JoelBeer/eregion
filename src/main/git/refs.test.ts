import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NativeRunner } from '../runner/native'
import { git, makeRepo } from '../testing/git'
import { parseTrack, parseWorktrees, readRefs } from './refs'

const runner = new NativeRunner()

describe('parseTrack', () => {
  it('reads ahead, behind and gone', () => {
    expect(parseTrack('')).toEqual({ ahead: 0, behind: 0, gone: false })
    expect(parseTrack('[ahead 2, behind 3]')).toEqual({ ahead: 2, behind: 3, gone: false })
    expect(parseTrack('[behind 1]')).toEqual({ ahead: 0, behind: 1, gone: false })
    expect(parseTrack('[gone]')).toEqual({ ahead: 0, behind: 0, gone: true })
  })
})

describe('parseWorktrees', () => {
  it('maps branches to the worktree they are in, leaving detached ones out', () => {
    const output = ['worktree /repo', 'HEAD aaa', 'branch refs/heads/main', '', 'worktree /w/PP-1/api', 'HEAD bbb', 'branch refs/heads/pp-1-invoices', '', 'worktree /w/review', 'HEAD ccc', 'detached', ''].join('\n')
    expect([...parseWorktrees(output)]).toEqual([
      ['main', '/repo'],
      ['pp-1-invoices', '/w/PP-1/api']
    ])
  })
})

describe.skipIf(process.platform === 'win32')('readRefs', () => {
  /** git with its author and committer dates fixed, so tags and branches sort in a known order. */
  function gitAt(date: string, cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
    }).trim()
  }

  async function commit(cwd: string, file: string, message: string, date: string): Promise<void> {
    await writeFile(join(cwd, file), message)
    git(cwd, 'add', '-A')
    gitAt(date, cwd, 'commit', '-m', message)
  }

  it('reads branches, origin and tags of both kinds', async () => {
    const { clone, root } = await makeRepo({ 'a.txt': 'one\n' })
    git(clone, 'tag', 'v1.54.6')
    await commit(clone, 'b.txt', 'Second', '2026-01-02T10:00:00Z')
    gitAt('2026-01-02T10:00:00Z', clone, 'tag', '-a', 'v1.54.7', '-m', 'Release 1.54.7')
    git(clone, 'tag', 'p1.54.6')
    git(clone, 'push', 'origin', 'main')
    git(clone, 'switch', '-c', 'feature/invoices')
    await commit(clone, 'c.txt', 'Invoices', '2026-01-03T10:00:00Z')
    git(clone, 'push', '-u', 'origin', 'feature/invoices')
    await commit(clone, 'd.txt', 'More invoices', '2026-01-03T11:00:00Z')
    git(clone, 'switch', 'main')
    git(clone, 'worktree', 'add', '-b', 'pp-1-ticket', join(root, 'pp-1'), 'main')

    const refs = await readRefs(runner, clone)
    const main = git(clone, 'rev-parse', 'main')
    expect(refs.branch).toBe('main')
    expect(refs.head).toBe(main)
    expect(refs.branches.map((branch) => branch.name)).toEqual(['main', 'feature/invoices', 'pp-1-ticket'])
    expect(refs.branches[0]).toMatchObject({ current: true, upstream: 'origin/main', ahead: 0, behind: 0, worktree: null })
    expect(refs.branches[1]).toMatchObject({ current: false, upstream: 'origin/feature/invoices', ahead: 1, subject: 'More invoices', worktree: null })
    expect(refs.branches[2].worktree).toContain('pp-1')
    expect(refs.remotes.map((remote) => remote.name)).toEqual(['origin/feature/invoices', 'origin/main'])

    const tags = Object.fromEntries(refs.tags.map((tag) => [tag.name, tag]))
    expect(tags['v1.54.7']).toMatchObject({ annotated: true, sha: main, subject: 'Release 1.54.7', family: 'v…', version: '1.54.7' })
    expect(tags['p1.54.6']).toMatchObject({ annotated: false, sha: main, family: 'p…' })
    expect(tags['v1.54.6']).toMatchObject({ annotated: false, sha: git(clone, 'rev-parse', 'main~1') })
    // Newest first: the initial commit is dated now; the other two tie and go highest version first.
    expect(refs.tags.map((tag) => tag.name)).toEqual(['v1.54.6', 'v1.54.7', 'p1.54.6'])
  })

  it('copes with a repo on no branch', async () => {
    const { clone } = await makeRepo({ 'a.txt': 'one\n' })
    git(clone, 'switch', '--detach')
    const refs = await readRefs(runner, clone)
    expect(refs.branch).toBeNull()
    expect(refs.head).toMatch(/^[0-9a-f]{40}$/)
    expect(refs.tags).toEqual([])
  })
})
