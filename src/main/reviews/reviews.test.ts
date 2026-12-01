import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PrConversation } from '@shared/reviews'
import { createBackend } from '../api'
import { openDatabase } from '../db'
import { GitHubReviews, type PrActivity, type PrSummary } from '../integrations/githubReviews'
import type { Runner } from '../runner/types'
import { git, makeRepo } from '../testing/git'

/** GitHub as far as reviews go: PR #7 on o/app, whose head is whatever the test says. */
class FakeReviews extends GitHubReviews {
  head = ''
  state: PrSummary['state'] = 'open'
  comments: PrActivity['comments'] = []
  override async summary(_runner: Runner, _cwd: string, githubRepo: string, number: number): Promise<PrSummary> {
    return { url: `https://github.com/${githubRepo}/pull/${number}`, title: 'Add invoices', author: 'sam', baseRef: 'main', headRef: 'invoices', headSha: this.head, state: this.state }
  }
  override async activity(): Promise<PrActivity> {
    return { state: this.state, headSha: this.head, viewer: 'joel', comments: this.comments, viewerSubmittedAt: null }
  }
  override async conversation(): Promise<PrConversation> {
    return { prId: 'PR_7', number: 7, url: 'https://github.com/o/app/pull/7', title: 'Add invoices', author: 'sam', body: '', state: this.state, headSha: this.head, baseRef: 'main', headRef: 'invoices', viewer: 'joel', pendingReviewId: null, threads: [], comments: [], reviews: [] }
  }
}

async function commit(cwd: string, file: string, content: string, message: string): Promise<string> {
  await writeFile(join(cwd, file), content)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

describe.skipIf(process.platform === 'win32')('reviews', () => {
  it('reviews a PR in a detached worktree, follows new pushes and comments, and removes it', async () => {
    const repo = await makeRepo({ 'README.md': 'app\n' })
    const author = join(repo.root, 'author')
    git(repo.root, 'clone', repo.origin, author)
    git(author, 'switch', '-c', 'invoices')
    const first = await commit(author, 'invoice.php', '<?php\n', 'Invoices')
    git(author, 'push', 'origin', 'invoices:refs/pull/7/head')
    git(author, 'push', 'origin', 'invoices')

    const db = openDatabase(':memory:')
    const github = new FakeReviews()
    github.head = first
    const events: string[] = []
    const backend = createBackend(
      db,
      { appVersion: '0', databasePath: ':memory:', pickFolder: async () => null, pickSaveFile: async () => null, pickOpenFile: async () => null, openExternal: async () => undefined, emit: (event) => events.push(event.type) },
      { githubReviews: github, workspaceRoot: await mkdtemp(join(tmpdir(), 'eregion-reviews-')) }
    )
    const { api } = backend
    const project = await api.createProject('Word Magic')
    const added = await api.addRepo(project.id, { name: 'app', path: repo.clone, runtime: 'native', defaultBranch: 'main' })
    db.prepare('UPDATE repos SET github_repo = ? WHERE id = ?').run('o/app', added.id)

    await expect(api.startReview(project.id, { url: 'https://github.com/o/other/pull/7' })).rejects.toThrow("This PR's repo (o/other) isn't in Word Magic")
    const review = await api.startReview(project.id, { url: 'https://github.com/o/app/pull/7' })
    expect(review).toMatchObject({ kind: 'pr', prNumber: 7, title: 'Add invoices', author: 'sam', headRef: 'invoices', baseRef: 'main', headSha: first, state: 'open' })
    expect(events).toContain('reviews-changed')
    expect((await api.startReview(project.id, { url: 'github.com/o/app/pull/7/files' })).id).toBe(review.id)
    // Your own checkout gets no new branch.
    expect(git(repo.clone, 'branch', '--format=%(refname:short)')).toBe('main')

    const [diff] = await api.getReviewDiff(review.id)
    expect(diff.files.map((file) => [file.path, file.status])).toEqual([['invoice.php', 'added']])
    expect(await api.getDiffFile(`review:${review.id}`, 'app', 'invoice.php', null)).toMatchObject({ original: null, modified: '<?php\n', language: 'php' })

    // The author pushes again, and someone comments after you last looked.
    const second = await commit(author, 'tax.php', '<?php // tax\n', 'Tax')
    git(author, 'push', '--force', 'origin', 'invoices:refs/pull/7/head')
    github.head = second
    await api.getThreads(`review:${review.id}`, true)
    github.comments = [
      { author: 'sam', createdAt: new Date(Date.now() + 60_000).toISOString() },
      { author: 'joel', createdAt: new Date(Date.now() + 60_000).toISOString() }
    ]
    const [summary] = await api.listReviews(project.id)
    expect(summary).toMatchObject({ id: review.id, headSha: first, remoteHeadSha: second, newComments: 1, checkError: null })

    const pulled = await api.pullReview(review.id)
    expect(pulled).toMatchObject({ headSha: second, remoteHeadSha: second })
    expect((await api.getReviewDiff(review.id))[0].files.map((file) => file.path)).toEqual(['invoice.php', 'tax.php'])
    expect((await api.listReviews(project.id))[0].newCommits).toBe(0)

    // A branch, without a PR.
    const branchReview = await api.startReview(project.id, { repoId: added.id, branch: 'origin/invoices' })
    expect(branchReview).toMatchObject({ kind: 'branch', prNumber: null, headRef: 'invoices', title: 'invoices' })
    expect(await api.getThreads(`review:${branchReview.id}`, false)).toEqual([])

    const worktree = await backend.workspaces.reviewWorktreePath(project, added, 'app-pr-7')
    expect(existsSync(worktree)).toBe(true)
    await api.removeReview(review.id)
    expect(existsSync(worktree)).toBe(false)
    expect(git(repo.clone, 'for-each-ref', 'refs/eregion/reviews/app-pr-7')).toBe('')
    expect((await api.listReviews(project.id)).map((item) => item.id)).toEqual([branchReview.id])
    await backend.shutdown()
  }, 60_000)
})
