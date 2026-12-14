import { defaultPipeline } from '@shared/pipeline'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Ticket } from '@shared/tickets'
import { createBackend, type Backend } from './api'
import { openDatabase } from './db'
import type { PrConversation } from '@shared/reviews'
import { GitHubReviews } from './integrations/githubReviews'
import type { Runner } from './runner/types'
import { FakeGitHub } from './testing/fake-github'
import { git, makeRepo } from './testing/git'
import { HINT_SPEC, HINT_SPEC_MET } from './testing/spec'

const FAKE = ['node', resolve('src/main/testing/fake-claude.mjs')]

const plan = `# Plan · WM-1 · Hints\n\n## Summary\nHints.\n\n## Affected repos\n- app: changes · hints\n\n## Steps\n1. [app] Add hint.txt\n\n## Open questions\n- None\n\n## Decided while planning\n- None\n\n## Done when\n- hint.txt exists\n`
const notes = (summary: string) => `# Build notes · WM-1 · pass 1\n\n## Summary\n${summary}\n\n## Changes\n### app\n- hint.txt: changed\n\n## Checks run\n- None\n\n## Decisions\n- None\n\n## Deviations from the plan\n- None\n\n## Blocked\nNone\n`
const pr = `# WM-1: Show a hint\n\n## Summary\nShows a hint.\n\n## Changes\n- hint.txt: the hint\n\n## How to test\n- Guess wrong twice\n\n## Linked\n- Linear: none\n`
const pass = JSON.stringify({ loop: 1, verdict: 'pass', summary: 'Good.', issues: [], spec: HINT_SPEC_MET })

async function until(backend: Backend, id: number, check: (ticket: Ticket) => boolean, timeoutMs = 30_000): Promise<Ticket> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const ticket = backend.tickets.get(id)
    if (check(ticket)) return ticket
    await new Promise((wait) => setTimeout(wait, 50))
  }
  throw new Error(`Timed out. Ticket is ${JSON.stringify(backend.tickets.get(id))}\n${backend.tickets.logEntries(id).map((entry) => entry.message).join('\n')}`)
}

afterEach(() => {
  delete process.env.EREGION_FAKE_SCRIPT
})

describe.skipIf(process.platform === 'win32')('merge conflicts', () => {
  it('shows a PR conflicting with its base, and resolves it through Build with a merge commit, not a rebase', async () => {
    const script = join(await mkdtemp(join(tmpdir(), 'eregion-script-')), 'script.json')
    await writeFile(
      script,
      JSON.stringify([
        { when: 'Stage: Plan', write: { '{outputs}/plan.md': plan, '{outputs}/spec.md': HINT_SPEC }, reply: 'Ready.' },
        // Build's first go at the conflict leaves a marker in; the fix request makes it finish the job.
        { when: 'still has a conflict marker', write: { '{cwd}/app/hint.txt': 'hint from the ticket, and from main\n' }, reply: 'Removed the markers.' },
        { when: '## Merge conflicts', write: { '{cwd}/app/hint.txt': '<<<<<<< HEAD\nhint from the ticket\n=======\nhint from main\n>>>>>>> origin/main\n', '{outputs}/build-notes.md': notes('Merged main.') }, reply: 'Merged.' },
        { when: 'Stage: Build', write: { '{cwd}/app/hint.txt': 'hint from the ticket\n', '{outputs}/build-notes.md': notes('Added the hint.') }, reply: 'Built.' },
        { when: 'Stage: Review', write: { '{outputs}/review.json': pass }, reply: 'Pass.' },
        { when: 'Stage: PR', write: { '{outputs}/pr-app.md': pr }, reply: 'Wrote pr-app.md.' }
      ])
    )
    process.env.EREGION_FAKE_SCRIPT = script
    const github = new FakeGitHub()
    const backend = createBackend(
      openDatabase(':memory:'),
      { appVersion: '0.1.0', databasePath: ':memory:', pickFolder: async () => null, pickSaveFile: async () => null, pickOpenFile: async () => null, openExternal: async () => undefined, emit: () => undefined },
      { agentCommand: () => FAKE, workspaceRoot: await mkdtemp(join(tmpdir(), 'eregion-conflict-')), github }
    )
    const { api } = backend
    await api.checkTools()
    const repo = await makeRepo({ 'README.md': 'app' })
    const project = await api.createProject('Word Magic')
    // Written before Interactive review joined the default pipeline: these go straight from Review to Pull requests.
    await api.savePipeline(project.id, defaultPipeline().filter((stage) => stage.kind !== 'interactive-review'))
    await api.addRepo(project.id, { name: 'app', path: repo.clone, runtime: 'native', defaultBranch: 'main' })
    const ticket = await api.createTicket(project.id, 'Show a hint', '')
    await api.startTicket(ticket.id)
    await until(backend, ticket.id, (item) => item.waitingFor === 'approval')
    await api.approvePlan(ticket.id)
    await until(backend, ticket.id, (item) => item.waitingFor === 'manual-review')
    await api.approveReview(ticket.id)
    await until(backend, ticket.id, (item) => item.stage === 'ci' && item.status === 'idle')
    const branch = backend.tickets.get(ticket.id).branch as string

    // Someone lands a different hint.txt on main, so the PR now conflicts.
    const other = join(repo.root, 'other')
    git(repo.root, 'clone', repo.origin, other)
    await writeFile(join(other, 'hint.txt'), 'hint from main\n')
    git(other, 'add', '-A')
    git(other, '-c', 'user.name=Kim', '-c', 'user.email=kim@example.com', 'commit', '-m', 'Hint on main')
    git(other, 'push', 'origin', 'main')
    github.prs[0].mergeable = 'conflicting'

    await api.refreshPrs(ticket.id)
    const [card] = await api.listTickets(project.id)
    expect(card.tags).toContain('Merge conflicts')
    expect((await api.getTicketPrs(ticket.id))[0].mergeable).toBe('conflicting')
    const [home] = await api.getInbox()
    expect(home.rows.map((row) => [row.kind, row.text, row.actions])).toContainEqual(['conflict', 'app #1 has merge conflicts with main', ['resolve-conflicts']])

    await api.resolveConflicts(ticket.id)
    await until(backend, ticket.id, (item) => item.waitingFor === 'manual-review')
    const log = backend.tickets.logEntries(ticket.id).map((entry) => entry.message)
    expect(log).toContain('Merged origin/main into app: 1 file to resolve')
    await api.approveReview(ticket.id)
    await until(backend, ticket.id, (item) => item.stage === 'ci' && item.status === 'idle')

    // The branch on origin now has a merge commit with both parents: the ticket's work and main. Nothing rebased.
    const head = `refs/heads/${branch}`
    expect(git(repo.origin, 'rev-list', '--parents', '-n', '1', head).split(' ')).toHaveLength(3)
    expect(git(repo.origin, 'merge-base', '--is-ancestor', 'refs/heads/main', head)).toBe('')
    expect(git(repo.origin, 'show', `${head}:hint.txt`)).toBe('hint from the ticket, and from main')

    github.prs[0].mergeable = 'clean'
    await api.refreshPrs(ticket.id)
    expect((await api.listTickets(project.id))[0].tags).not.toContain('Merge conflicts')
    await expect(api.resolveConflicts(ticket.id)).rejects.toThrow("doesn't report merge conflicts")
    await api.discardTicket(ticket.id)
    await backend.shutdown()
  }, 120_000)
})

/** GitHub's review side for one PR: Max's review with one line comment, and Kim's comment on the conversation. */
class FakeReviews extends GitHubReviews {
  readonly replies: string[] = []
  resolvedThreads = new Set<string>()
  override async conversation(): Promise<PrConversation> {
    return {
      prId: 'PR_1',
      number: 1,
      url: 'https://github.com/me/app/pull/1',
      title: 'WM-1',
      author: 'joel',
      body: '',
      state: 'open',
      headSha: '',
      baseRef: 'main',
      headRef: 'wm-1',
      viewer: 'joel',
      pendingReviewId: null,
      reviews: [{ id: 'R1', author: 'max', state: 'CHANGES_REQUESTED', body: '', submittedAt: '2026-11-30T10:00:00Z', url: 'u' }],
      threads: [
        {
          id: 'T1',
          path: 'hint.txt',
          line: 1,
          startLine: null,
          originalLine: 1,
          side: 'RIGHT',
          subject: 'line',
          resolved: this.resolvedThreads.has('T1'),
          outdated: false,
          canReply: true,
          canResolve: true,
          canUnresolve: false,
          reviewId: 'R1',
          comments: [{ id: 'C', author: 'max', body: 'Shout the hint', createdAt: '2026-11-30T10:00:00Z', url: 'u', pending: false, mine: false, diffHunk: '@@ -0,0 +1 @@\n+hint' }]
        }
      ],
      comments: [{ id: 'IC1', author: 'kim', body: 'Does this need a test?', createdAt: '2026-11-30T12:00:00Z', url: 'u' }]
    }
  }
  override async reply(_runner: Runner, _cwd: string, _conversation: Pick<PrConversation, 'pendingReviewId'>, threadId: string, body: string): Promise<void> {
    this.replies.push(`${threadId}: ${body}`)
  }
  override async comment(_runner: Runner, _cwd: string, conversation: Pick<PrConversation, 'prId'>, body: string): Promise<void> {
    this.replies.push(`${conversation.prId}: ${body}`)
  }
}

describe.skipIf(process.platform === 'win32')('PR comments', () => {
  it('lists open comments on Home, sends the chosen ones to Build, and replies once the fix is pushed', async () => {
    const answered = notes('Shouted the hint.').replace('## Blocked', '## PR comments\n- C1: addressed\n\n## Blocked')
    const script = join(await mkdtemp(join(tmpdir(), 'eregion-script-')), 'script.json')
    await writeFile(
      script,
      JSON.stringify([
        { when: 'Stage: Plan', write: { '{outputs}/plan.md': plan, '{outputs}/spec.md': HINT_SPEC }, reply: 'Ready.' },
        { when: '## PR comments to address', write: { '{cwd}/app/hint.txt': 'HINT\n', '{outputs}/build-notes.md': answered }, reply: 'Done.' },
        { when: 'Stage: Build', write: { '{cwd}/app/hint.txt': 'hint\n', '{outputs}/build-notes.md': notes('Added the hint.') }, reply: 'Built.' },
        { when: 'Stage: Review', write: { '{outputs}/review.json': pass }, reply: 'Pass.' },
        { when: 'Stage: PR', write: { '{outputs}/pr-app.md': pr }, reply: 'Wrote pr-app.md.' }
      ])
    )
    process.env.EREGION_FAKE_SCRIPT = script
    const github = new FakeGitHub()
    const reviews = new FakeReviews()
    const backend = createBackend(
      openDatabase(':memory:'),
      { appVersion: '0.1.0', databasePath: ':memory:', pickFolder: async () => null, pickSaveFile: async () => null, pickOpenFile: async () => null, openExternal: async () => undefined, emit: () => undefined },
      { agentCommand: () => FAKE, workspaceRoot: await mkdtemp(join(tmpdir(), 'eregion-comments-')), github, githubReviews: reviews }
    )
    const { api } = backend
    await api.checkTools()
    const repo = await makeRepo({ 'README.md': 'app' })
    const project = await api.createProject('Word Magic')
    // Written before Interactive review joined the default pipeline: these go straight from Review to Pull requests.
    await api.savePipeline(project.id, defaultPipeline().filter((stage) => stage.kind !== 'interactive-review'))
    await api.addRepo(project.id, { name: 'app', path: repo.clone, runtime: 'native', defaultBranch: 'main' })
    const ticket = await api.createTicket(project.id, 'Show a hint', '')
    await api.startTicket(ticket.id)
    await until(backend, ticket.id, (item) => item.waitingFor === 'approval')
    await api.approvePlan(ticket.id)
    await until(backend, ticket.id, (item) => item.waitingFor === 'manual-review')
    await api.approveReview(ticket.id)
    await until(backend, ticket.id, (item) => item.stage === 'ci' && item.status === 'idle')

    // Kim's comment on the PR's conversation isn't tracked: only Max's review and its inline comment.
    const rows = async () => (await api.getInbox())[0].rows.filter((row) => row.kind === 'review').map((row) => row.text)
    expect(await rows()).toEqual(['max requested changes on app #1: 1 of 1 comment open'])
    const open = await api.listPrComments(ticket.id)
    expect(open.map((item) => [item.kind, item.id, item.author])).toEqual([['thread', 'T1', 'max']])

    await api.sendBackWithComments(ticket.id, open.map((item) => ({ kind: item.kind, id: item.id, repo: item.repo })), 'Keep it small.')
    // While Build works on them they stay on Home, marked as sent in the picker.
    expect((await api.listPrComments(ticket.id)).every((item) => item.sent)).toBe(true)
    await until(backend, ticket.id, (item) => item.waitingFor === 'manual-review')
    await api.approveReview(ticket.id)
    await until(backend, ticket.id, (item) => item.stage === 'ci' && item.status === 'idle')

    await api.refreshPrs(ticket.id)
    const pushed = github.prs[0].headSha
    expect(reviews.replies).toEqual([`T1: Addressed in [${pushed.slice(0, 7)}](https://github.com/me/app/pull/1/commits/${pushed}).`])
    expect(await rows()).toEqual([])
    expect((await api.getThreads(`ticket:${ticket.id}`, false))[0].addressed).toEqual({ T1: pushed })
    // Replies go once.
    await api.refreshPrs(ticket.id)
    expect(reviews.replies).toHaveLength(1)
    await api.discardTicket(ticket.id)
    await backend.shutdown()
  }, 120_000)

  it('clears a review from Home once its inline comments are resolved on GitHub, and never lists conversation comments', async () => {
    const reviews = new FakeReviews()
    const github = new FakeGitHub()
    const backend = createBackend(
      openDatabase(':memory:'),
      { appVersion: '0.1.0', databasePath: ':memory:', pickFolder: async () => null, pickSaveFile: async () => null, pickOpenFile: async () => null, openExternal: async () => undefined, emit: () => undefined },
      { workspaceRoot: await mkdtemp(join(tmpdir(), 'eregion-marks-')), github, githubReviews: reviews }
    )
    const { api } = backend
    const repo = await makeRepo({ 'README.md': 'app' })
    const project = await api.createProject('Word Magic')
    // Written before Interactive review joined the default pipeline: these go straight from Review to Pull requests.
    await api.savePipeline(project.id, defaultPipeline().filter((stage) => stage.kind !== 'interactive-review'))
    const added = await api.addRepo(project.id, { name: 'app', path: repo.clone, runtime: 'native', defaultBranch: 'main' })
    const ticket = await api.createTicket(project.id, 'Show a hint', '')
    backend.tickets.update(ticket.id, { stage: 'ci', status: 'idle' })
    backend.prs.save(ticket.id, added.id, { id: 'PR_1', number: 1, url: 'https://github.com/me/app/pull/1', title: 'WM-1', draft: false, state: 'open', base: 'main', branch: 'wm-1', headSha: '', additions: 1, deletions: 0, changedFiles: 1, mergedAt: null, mergeable: 'clean' }, true)
    github.prs.push({ id: 'PR_1', number: 1, url: 'https://github.com/me/app/pull/1', title: 'WM-1', draft: false, state: 'open', base: 'main', branch: 'wm-1', headSha: '', additions: 1, deletions: 0, changedFiles: 1, mergedAt: null, mergeable: 'clean', body: '', cwd: repo.clone })
    const texts = async () => (await api.getInbox())[0].rows.map((row) => row.text)
    expect(await texts()).toEqual(['max requested changes on app #1: 1 of 1 comment open'])
    reviews.resolvedThreads.add('T1')
    await api.refreshPrs(ticket.id)
    expect(await texts()).toEqual([])
    await backend.shutdown()
  }, 60_000)
})
