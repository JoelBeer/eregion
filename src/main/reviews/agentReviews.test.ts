import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentReview } from '@shared/agentReview'
import type { NewThread, PrConversation, ReviewThread } from '@shared/reviews'
import { createBackend } from '../api'
import { openDatabase } from '../db'
import { GitHubReviews, type PrActivity, type PrSummary } from '../integrations/githubReviews'
import type { Runner } from '../runner/types'
import { git, makeRepo } from '../testing/git'

const FAKE = ['node', resolve('src/main/testing/fake-claude.mjs')]

/** GitHub as far as agent reviews need it: the PR, and the drafts added to your pending review. */
class FakeReviews extends GitHubReviews {
  head = ''
  added: { pendingReviewId: string | null; thread: NewThread }[] = []
  threads: ReviewThread[] = []
  override async summary(_runner: Runner, _cwd: string, githubRepo: string, number: number): Promise<PrSummary> {
    return { url: `https://github.com/${githubRepo}/pull/${number}`, title: 'Add invoices', author: 'sam', baseRef: 'main', headRef: 'invoices', headSha: this.head, state: 'open' }
  }
  override async activity(): Promise<PrActivity> {
    return { state: 'open', headSha: this.head, viewer: 'joel', comments: [], viewerSubmittedAt: null }
  }
  override async conversation(): Promise<PrConversation> {
    return { prId: 'PR_7', number: 7, url: 'https://github.com/o/app/pull/7', title: 'Add invoices', author: 'sam', body: 'Adds invoices with tax.', state: 'open', headSha: this.head, baseRef: 'main', headRef: 'invoices', viewer: 'joel', pendingReviewId: null, threads: this.threads, comments: [], reviews: [] }
  }
  override async addThread(_runner: Runner, _cwd: string, conversation: Pick<PrConversation, 'prId' | 'pendingReviewId'>, thread: NewThread): Promise<{ reviewId: string; threadId: string | null }> {
    if (!('file' in thread) && thread.body.includes('REFUSE')) throw new Error('Line could not be resolved')
    this.added.push({ pendingReviewId: conversation.pendingReviewId, thread })
    return { reviewId: 'PRR_mine', threadId: `T${this.added.length}` }
  }
}

async function commit(cwd: string, file: string, content: string, message: string): Promise<string> {
  await writeFile(join(cwd, file), content)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

async function until(read: () => Promise<AgentReview | null>, check: (value: AgentReview | null) => boolean, timeoutMs = 20_000): Promise<AgentReview> {
  const deadline = Date.now() + timeoutMs
  let value: AgentReview | null = null
  while (Date.now() < deadline) {
    value = await read()
    if (check(value)) return value as AgentReview
    await new Promise((wait) => setTimeout(wait, 50))
  }
  throw new Error(`Timed out at ${JSON.stringify(value)}`)
}

const FINDINGS = {
  summary: 'Adds invoices. Tax is missed on refunds.',
  findings: [
    { id: 'F1', severity: 'high', path: 'invoice.php', line: 3, startLine: 2, title: 'Refunds skip tax', body: 'Apply tax to refunds too.' },
    { id: 'F2', severity: 'low', path: 'invoice.php', line: null, title: 'No docblock', body: 'Say what this file is for.' },
    { id: 'F3', severity: 'medium', path: 'README.md', line: 1, title: 'Readme', body: 'Mention invoices.' },
    { id: 'F4', severity: 'medium', path: 'invoice.php', line: 4, title: 'REFUSE this line', body: 'GitHub will refuse the line.' },
    { id: 'F5', title: 'No path' }
  ]
}

async function setup(rules: unknown[]) {
  const scriptDir = await mkdtemp(join(tmpdir(), 'eregion-script-'))
  const script = join(scriptDir, 'script.json')
  await writeFile(script, JSON.stringify(rules))
  process.env.EREGION_FAKE_SCRIPT = script

  const repo = await makeRepo({ 'README.md': 'app\n' })
  const author = join(repo.root, 'author')
  git(repo.root, 'clone', repo.origin, author)
  git(author, 'switch', '-c', 'invoices')
  const head = await commit(author, 'invoice.php', '<?php\n$total = 0;\n$tax = 0;\nreturn $total;\n', 'Invoices')
  git(author, 'push', 'origin', 'invoices:refs/pull/7/head')
  git(author, 'push', 'origin', 'invoices')

  const db = openDatabase(':memory:')
  const github = new FakeReviews()
  github.head = head
  const events: string[] = []
  const backend = createBackend(
    db,
    { appVersion: '0', databasePath: ':memory:', pickFolder: async () => null, pickSaveFile: async () => null, pickOpenFile: async () => null, openExternal: async () => undefined, emit: (event) => events.push(event.type) },
    { githubReviews: github, agentCommand: () => FAKE, workspaceRoot: await mkdtemp(join(tmpdir(), 'eregion-agent-reviews-')) }
  )
  backend.crew.ensureDefaults('claude-code')
  const project = await backend.api.createProject('Word Magic')
  const added = await backend.api.addRepo(project.id, { name: 'app', path: repo.clone, runtime: 'native', defaultBranch: 'main' })
  db.prepare('UPDATE repos SET github_repo = ? WHERE id = ?').run('o/app', added.id)
  return { db, backend, api: backend.api, github, events, project, added, head }
}

afterEach(() => {
  delete process.env.EREGION_FAKE_SCRIPT
})

describe.skipIf(process.platform === 'win32')('agent reviews', () => {
  it('reviews a PR, shows its steps, and adds its findings to your pending review as drafts', async () => {
    const { db, backend, api, github, events, project, added, head } = await setup([
      {
        when: 'Review this pull request',
        write: {
          '{outputs}/progress.json': JSON.stringify({ steps: [{ title: 'Read the diff', status: 'done' }, { title: 'Write the findings', status: 'done' }], summary: 'Reviewed it.' }),
          '{outputs}/findings.json': JSON.stringify(FINDINGS),
          '{cwd}/stray.txt': 'should not be here'
        },
        reply: 'Four findings; refunds skip tax.'
      }
    ])
    github.threads = [{ id: 'T0', path: 'invoice.php', line: 2, startLine: null, originalLine: 2, side: 'RIGHT', subject: 'line', resolved: false, outdated: false, canReply: true, canResolve: true, canUnresolve: false, reviewId: null, comments: [{ id: 'C0', author: 'kim', body: 'Why zero?', createdAt: '2026-11-30T10:00:00Z', url: '', pending: false, mine: false, diffHunk: null }] }]
    const review = await api.startReview(project.id, { url: 'https://github.com/o/app/pull/7' })
    expect(await api.getAgentReview(review.id)).toBeNull()

    const started = await api.startAgentReview(review.id, null)
    expect(started).toMatchObject({ reviewId: review.id, state: 'running', headSha: head, crewName: backend.crew.list().find((member) => member.role === 'Reviewer')?.name })
    await expect(api.startAgentReview(review.id, null)).rejects.toThrow('An agent is already reviewing this')

    const done = await until(() => api.getAgentReview(review.id), (value) => value?.state === 'done')
    expect(done.summary).toBe('Adds invoices. Tax is missed on refunds.')
    expect(done.progress?.steps.map((step) => step.title)).toEqual(['Read the diff', 'Write the findings'])
    expect(done.findings.map((finding) => [finding.id, finding.outcome])).toEqual([
      ['F1', { kind: 'line', line: 3, threadId: 'T1' }],
      ['F2', { kind: 'file', threadId: 'T2' }],
      ['F3', { kind: 'kept', reason: "This PR doesn't change that file" }],
      ['F4', { kind: 'file', threadId: 'T3' }]
    ])
    expect(done.note).toBe('Left out: F5 has no "path". It changed files in the worktree, which Eregion put back.')

    // The first draft makes the pending review; the rest join it. A line GitHub refuses goes on the file.
    expect(github.added).toEqual([
      { pendingReviewId: null, thread: { path: 'invoice.php', body: '**Refunds skip tax**\n\nApply tax to refunds too.', line: 3, startLine: 2, side: 'RIGHT' } },
      { pendingReviewId: 'PRR_mine', thread: { path: 'invoice.php', body: '**No docblock**\n\nSay what this file is for.', file: true } },
      { pendingReviewId: 'PRR_mine', thread: { path: 'invoice.php', body: 'Line 4: **REFUSE this line**\n\nGitHub will refuse the line.', file: true } }
    ])

    // The run is the review's, read-only in its worktree, told about the comments already there; nothing's left behind.
    const run = await api.getRun(done.runId as number)
    expect(run.run).toMatchObject({ stage: 'agent-review', ticketId: null, chatId: null })
    expect(db.prepare('SELECT review_id FROM runs WHERE id = ?').get(done.runId)).toEqual({ review_id: review.id })
    expect(backend.runs.events(done.runId as number).find((event) => event.kind === 'user')).toMatchObject({ text: 'Review app #7: Add invoices' })
    const worktree = await backend.workspaces.reviewWorktreePath(await api.getProject(project.id), added, 'app-pr-7')
    expect(existsSync(join(worktree, 'stray.txt'))).toBe(false)
    expect(events).toContain('agent-review-changed')

    const [summary] = await api.listReviews(project.id)
    expect(summary.agentReview).toEqual({ state: 'done', findings: 4 })
    expect((await api.getCosts(project.id, 'all')).agentReviews.runs).toBe(1)
    await backend.shutdown()
  }, 60_000)

  it('keeps a branch’s findings in Eregion, and says why when it writes none', async () => {
    const { api, github, project, added } = await setup([
      // Each run is a new agent process, so the second is told apart by its outputs folder.
      { when: '.agent/app-invoices-2', reply: 'Nothing written.' },
      { when: 'Review this pull request', write: { '{outputs}/findings.json': JSON.stringify(FINDINGS) } }
    ])
    const branch = await api.startReview(project.id, { repoId: added.id, branch: 'invoices' })
    await api.startAgentReview(branch.id, null)
    const done = await until(() => api.getAgentReview(branch.id), (value) => value?.state === 'done')
    expect(done.findings.every((finding) => finding.outcome?.kind === 'kept' && finding.outcome.reason === 'A branch has no PR to comment on')).toBe(true)
    expect(github.added).toEqual([])

    await api.startAgentReview(branch.id, null)
    const failed = await until(() => api.getAgentReview(branch.id), (value) => value?.state === 'failed')
    expect(failed.note).toBe("It didn't write findings.json.")
  }, 60_000)
})
