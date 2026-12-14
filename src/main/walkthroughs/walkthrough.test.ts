import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Ticket } from '@shared/tickets'
import type { WalkthroughView } from '@shared/walkthrough'
import { createBackend, type Backend } from '../api'
import { openDatabase } from '../db'
import { FakeGitHub } from '../testing/fake-github'
import { git, makeRepo } from '../testing/git'
import { HINT_SPEC, HINT_SPEC_MET } from '../testing/spec'

const FAKE = ['node', resolve('src/main/testing/fake-claude.mjs')]

const plan = `# Plan · WM-1 · Hints

## Summary
Hints.

## Affected repos
- app: changes · hints

## Steps
1. [app] Add hint.txt
2. [app] Add words.txt

## Open questions
- None

## Decided while planning
- None

## Done when
- hint.txt exists
`
const notes = `# Build notes · WM-1 · pass 1\n\n## Summary\nAdded the hint.\n\n## Changes\n### app\n- hint.txt: added\n\n## Checks run\n- None\n\n## Decisions\n- None\n\n## Deviations from the plan\n- None\n\n## Blocked\nNone\n`
const pr = `# WM-1: Show a hint\n\n## Summary\nShows a hint.\n\n## Changes\n- hint.txt\n\n## How to test\n- Guess wrong twice\n\n## Linked\n- Linear: none\n`

const outline = {
  summary: 'This adds a hint after two wrong guesses.',
  stops: [
    {
      id: 's1',
      title: 'The hint',
      ranges: [{ repo: 'app', path: 'hint.txt', start: 1, end: 1 }],
      beats: [{ text: 'hint.txt holds the hint.', range: 0 }],
      why: { text: 'The spec asks for a hint.', sources: [{ kind: 'spec', id: 'S1' }, { kind: 'spec', id: 'S99' }] }
    },
    { id: 's2', title: 'The word list', ranges: [{ repo: 'app', path: 'words.txt', start: 1, end: 2 }] }
  ]
}
const chunk = (id: string, text: string): string => JSON.stringify({ stops: [{ id, title: 'ignored', ranges: [], beats: [{ text }], why: { text: 'Plan step 2.', sources: [{ kind: 'plan', step: '2' }] } }] })
const request = JSON.stringify([{ id: 'c1', stopId: 's1', summary: 'Make the hint a capital', instructions: 'Change hint.txt to a capital H.', files: [{ repo: 'app', path: 'hint.txt', line: 1 }] }])
const changeNotes = '## Summary\nCapitalised the hint.\n\n## Commit\nWM-1: capitalise the hint\n\n## Change request\nDone.\n'

async function until<T>(read: () => T | Promise<T>, check: (value: T) => boolean, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: T | undefined
  while (Date.now() < deadline) {
    last = await read()
    if (check(last)) return last
    await new Promise((wait) => setTimeout(wait, 50))
  }
  throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(last)}`)
}

const ticketUntil = (backend: Backend, id: number, check: (ticket: Ticket) => boolean): Promise<Ticket> =>
  until(() => backend.tickets.get(id), check, `the ticket (${backend.tickets.logEntries(id).map((entry) => entry.message).join(' | ')})`)

afterEach(() => {
  delete process.env.EREGION_FAKE_SCRIPT
})

describe.skipIf(process.platform === 'win32')('Interactive review', () => {
  it('walks through the ticket before anything is pushed, makes an agreed change on the scratch branch, and commits it only once approved and finished', async () => {
    const script = join(await mkdtemp(join(tmpdir(), 'eregion-script-')), 'script.json')
    await writeFile(
      script,
      JSON.stringify([
        { when: 'Stage: Plan', write: { '{outputs}/plan.md': plan, '{outputs}/spec.md': HINT_SPEC }, reply: 'Ready.' },
        { when: 'Stage: Build', write: { '{cwd}/app/hint.txt': 'h\n', '{cwd}/app/words.txt': 'apple\npear\n', '{outputs}/build-notes.md': notes }, reply: 'Built.' },
        { when: 'Stage: Review', write: { '{outputs}/review.json': JSON.stringify({ loop: 1, verdict: 'pass', summary: 'Good.', issues: [], spec: HINT_SPEC_MET }) }, reply: 'Pass.' },
        { when: 'Write the next stops of the walkthrough in full: s2', write: { '{outputs}/chunk-s2.json': chunk('s2', 'words.txt lists the words.') }, reply: 'Done.' },
        { when: 'Write the next stops of the walkthrough in full: c1', write: { '{outputs}/chunk-c1.json': chunk('c1', 'The builder made the hint a capital, as you asked.') }, reply: 'Done.' },
        { when: 'Stage: a change during Interactive review', write: { '{cwd}/app/hint.txt': 'H\n', '{outputs}/walkthroughs/1/change-c1.md': changeNotes }, reply: 'Done.' },
        { when: 'Stage: Interactive review', write: { '{outputs}/walkthrough.json': JSON.stringify(outline) }, reply: 'Two stops.' },
        { when: 'make the hint a capital', write: { '{outputs}/change-requests.json': request }, reply: "I've asked a builder to make it a capital. Shall I carry on?" },
        { when: 'Stage: PR', write: { '{outputs}/pr-app.md': pr }, reply: 'Wrote pr-app.md.' }
      ])
    )
    process.env.EREGION_FAKE_SCRIPT = script
    const github = new FakeGitHub()
    const backend = createBackend(
      openDatabase(':memory:'),
      { appVersion: '0.1.0', databasePath: ':memory:', pickFolder: async () => null, pickSaveFile: async () => null, pickOpenFile: async () => null, openExternal: async () => undefined, emit: () => undefined },
      { agentCommand: () => FAKE, workspaceRoot: await mkdtemp(join(tmpdir(), 'eregion-walk-')), github }
    )
    const { api } = backend
    await api.checkTools()
    const repo = await makeRepo({ 'README.md': 'app' })
    const project = await api.createProject('Word Magic')
    await api.addRepo(project.id, { name: 'app', path: repo.clone, runtime: 'native', defaultBranch: 'main' })
    await api.updateProject(project.id, { github: { draft: false } })
    const ticket = await api.createTicket(project.id, 'Hints', '')

    await api.startTicket(ticket.id)
    await ticketUntil(backend, ticket.id, (item) => item.waitingFor === 'approval')
    await api.approvePlan(ticket.id)
    await ticketUntil(backend, ticket.id, (item) => item.waitingFor === 'manual-review')
    const branch = backend.tickets.get(ticket.id).branch as string
    // Build committed but didn't push: Interactive review comes first.
    expect(() => git(repo.origin, 'rev-parse', '--verify', `refs/heads/${branch}`)).toThrow()
    expect(backend.tickets.logEntries(ticket.id).map((entry) => entry.message)).toContain('Not pushed yet: Interactive review comes first')
    const built = git(repo.clone, 'rev-parse', `refs/heads/${branch}`)

    await api.approveReview(ticket.id)
    await ticketUntil(backend, ticket.id, (item) => item.waitingFor === 'walkthrough')
    const read = (): Promise<WalkthroughView | null> => api.getWalkthrough({ ticketId: ticket.id })
    let view = (await read()) as WalkthroughView
    expect(view).toMatchObject({ kind: 'stage', state: 'ready', stopId: 's1' })
    expect(view.walkthrough?.stops.map((stop) => stop.id)).toEqual(['s1', 's2'])
    // A reason naming something that isn't in the spec loses it; one that is keeps it.
    expect(view.walkthrough?.stops[0].why).toEqual({ text: 'The spec asks for a hint.', sources: [{ kind: 'spec', id: 'S1' }] })
    expect(view.note).toContain('1 reason named a source')
    // The worktree is on the scratch branch, where the ticket branch was.
    expect(git(repo.clone, 'rev-parse', 'refs/heads/eregion/walkthrough/WM-1')).toBe(built)

    // The next stop is written in a fork of the guide's session, while you listen to the first.
    view = (await until(read, (item) => Boolean(item?.walkthrough?.stops[1].beats), 'stop s2 to be written')) as WalkthroughView
    expect(view.walkthrough?.stops[1]).toMatchObject({ id: 's2', title: 'The word list', ranges: [{ path: 'words.txt' }], beats: [{ text: 'words.txt lists the words.' }], why: { sources: [{ kind: 'plan', step: '2' }] } })
    const chunkRun = backend.runs.forTicket(ticket.id).find((run) => run.stage === 'walkthrough-stops')
    expect(chunkRun).toBeDefined()

    const diff = await api.getWalkthroughDiff(view.subject)
    expect(diff[0].files.map((file) => file.path).sort()).toEqual(['hint.txt', 'words.txt'])

    // You push back; the guide agrees and writes a change request; a sub-agent makes it on the scratch branch.
    await api.sayToGuide(view.id, 'make the hint a capital', false, 'Stop 1 of 2: The hint')
    view = (await until(read, (item) => item?.changes[0]?.state === 'ready', 'change 1 to be ready')) as WalkthroughView
    expect(view.changes[0]).toMatchObject({ id: 'c1', summary: 'Make the hint a capital', repos: ['app'] })
    expect(view.walkthrough?.stops.map((stop) => stop.id)).toEqual(['s1', 's2', 'c1'])
    expect(view.changedBy).toEqual({ s1: 'c1' })
    // Nothing on the ticket branch yet.
    expect(git(repo.clone, 'rev-parse', `refs/heads/${branch}`)).toBe(built)
    expect(git(repo.clone, 'rev-list', '--count', `${built}..refs/heads/eregion/walkthrough/WM-1`)).toBe('1')
    const changeDiff = await api.getWalkthroughDiff(`${view.subject}:c1`)
    expect(changeDiff[0].files.map((file) => file.path)).toEqual(['hint.txt'])

    await api.moveWalkthrough(view.id, 's2')
    await api.moveWalkthrough(view.id, 'c1')
    view = (await until(read, (item) => Boolean(item?.walkthrough?.stops[2].beats), 'the change stop to be written')) as WalkthroughView
    expect(view.walkthrough?.stops[2]).toMatchObject({ change: 'c1', title: 'Change 1: Make the hint a capital', beats: [{ text: 'The builder made the hint a capital, as you asked.' }], why: { sources: [{ kind: 'change', id: 'c1' }] } })
    expect(view.seen).toEqual(['s1', 's2'])

    await expect(api.finishWalkthrough(view.id, {})).rejects.toThrow('Change 1 needs approving or rejecting first')
    await api.approveWalkthroughChange(view.id, 'c1')
    await api.finishWalkthrough(view.id, {})

    // Only now: one commit on the ticket branch for the approved change, the scratch branch gone, and on to Pull requests, which pushes.
    await ticketUntil(backend, ticket.id, (item) => item.stage === 'ci' || item.stopReason !== null)
    expect(git(repo.clone, 'log', '-1', '--format=%s', `refs/heads/${branch}`)).toBe('WM-1: capitalise the hint')
    expect(git(repo.clone, 'rev-list', '--count', `${built}..refs/heads/${branch}`)).toBe('1')
    expect(() => git(repo.clone, 'rev-parse', '--verify', 'refs/heads/eregion/walkthrough/WM-1')).toThrow()
    expect(git(repo.origin, 'show', `refs/heads/${branch}:hint.txt`)).toBe('H')
    expect(github.calls.some((call) => call.startsWith('create'))).toBe(true)
    expect((await read())?.state).toBe('finished')
  }, 90_000)

  it('holds a CI fix on the scratch branch for a walkthrough of just that fix, and pushes it only once you finish', async () => {
    const ciFix = JSON.stringify({ pr: 'app #1', check: 'tests', attempt: 1, result: 'fixed', cause: 'The hint test expected a capital letter.', files: ['app/hint.txt'], note: 'Capitalised the hint.' })
    const fixOutline = { summary: 'The fix capitalises the hint.', stops: [{ id: 's1', title: 'The capital', ranges: [{ repo: 'app', path: 'hint.txt', start: 1, end: 1 }], beats: [{ text: 'The hint is now a capital.' }], why: { text: 'The test failed on a small letter.', sources: [{ kind: 'ci', check: 'tests', quote: 'expected H' }] } }] }
    const script = join(await mkdtemp(join(tmpdir(), 'eregion-script-')), 'script.json')
    await writeFile(
      script,
      JSON.stringify([
        { when: 'Stage: Plan', write: { '{outputs}/plan.md': plan, '{outputs}/spec.md': HINT_SPEC }, reply: 'Ready.' },
        { when: 'Stage: Build', write: { '{cwd}/app/hint.txt': 'h\n', '{cwd}/app/words.txt': 'apple\n', '{outputs}/build-notes.md': notes }, reply: 'Built.' },
        { when: 'Stage: Review', write: { '{outputs}/review.json': JSON.stringify({ loop: 1, verdict: 'pass', summary: 'Good.', issues: [], spec: HINT_SPEC_MET }) }, reply: 'Pass.' },
        { when: 'Write the next stops', write: { '{outputs}/chunk-s2.json': chunk('s2', 'words.txt lists the words.') }, reply: 'Done.' },
        { when: 'one fix only', write: { '{outputs}/walkthrough.json': JSON.stringify(fixOutline) }, reply: 'One stop.' },
        { when: 'Stage: Interactive review', write: { '{outputs}/walkthrough.json': JSON.stringify(outline) }, reply: 'Two stops.' },
        { when: 'Stage: PR', write: { '{outputs}/pr-app.md': pr }, reply: 'Wrote pr-app.md.' },
        { when: 'Stage: Watch CI, fix attempt 1', write: { '{cwd}/app/hint.txt': 'H\n', '{outputs}/ci-fix.json': ciFix }, reply: 'Capitalised the hint.' }
      ])
    )
    process.env.EREGION_FAKE_SCRIPT = script
    const github = new FakeGitHub()
    const backend = createBackend(
      openDatabase(':memory:'),
      { appVersion: '0.1.0', databasePath: ':memory:', pickFolder: async () => null, pickSaveFile: async () => null, pickOpenFile: async () => null, openExternal: async () => undefined, emit: () => undefined },
      { agentCommand: () => FAKE, workspaceRoot: await mkdtemp(join(tmpdir(), 'eregion-walk-')), github }
    )
    const { api } = backend
    await api.checkTools()
    const repo = await makeRepo({ 'README.md': 'app' })
    const project = await api.createProject('Word Magic')
    await api.addRepo(project.id, { name: 'app', path: repo.clone, runtime: 'native', defaultBranch: 'main' })
    const ticket = await api.createTicket(project.id, 'Hints', '')
    await api.startTicket(ticket.id)
    await ticketUntil(backend, ticket.id, (item) => item.waitingFor === 'approval')
    await api.approvePlan(ticket.id)
    await ticketUntil(backend, ticket.id, (item) => item.waitingFor === 'manual-review')
    await api.approveReview(ticket.id)
    await ticketUntil(backend, ticket.id, (item) => item.waitingFor === 'walkthrough')
    const first = (await api.getWalkthrough({ ticketId: ticket.id })) as WalkthroughView
    await api.finishWalkthrough(first.id, {})
    const current = await ticketUntil(backend, ticket.id, (item) => item.stage === 'ci' && item.status === 'idle')
    const branch = current.branch as string
    const pushed = git(repo.origin, 'rev-parse', `refs/heads/${branch}`)

    // Tests fail on the pushed commit: re-run once, then the fixer runs on the scratch branch.
    github.checkResult = (item) => [{ name: 'tests', workflow: 'CI', bucket: item.headSha === pushed ? 'fail' : 'pass', link: 'https://github.com/me/app/actions/runs/7/job/9' }]
    await backend.ci.check(ticket.id)
    await backend.ci.check(ticket.id)
    await ticketUntil(backend, ticket.id, (item) => item.waitingFor === 'walkthrough')
    const fix = (await api.getWalkthrough({ ticketId: ticket.id })) as WalkthroughView
    expect(fix).toMatchObject({ kind: 'ci-fix', state: 'ready', ciFix: { check: 'tests', pr: 'app #1' } })
    expect(fix.walkthrough?.stops.map((stop) => stop.title)).toEqual(['The capital'])
    // Nothing committed to the ticket branch or pushed while it waits; Watch CI leaves it alone.
    expect(git(repo.origin, 'rev-parse', `refs/heads/${branch}`)).toBe(pushed)
    expect(git(repo.clone, 'rev-parse', `refs/heads/${branch}`)).toBe(pushed)
    const fixDiff = await api.getWalkthroughDiff(fix.subject)
    expect(fixDiff[0].files.map((file) => file.path)).toEqual(['hint.txt'])
    await backend.ci.check(ticket.id)
    expect(backend.tickets.get(ticket.id).waitingFor).toBe('walkthrough')

    await api.finishWalkthrough(fix.id, {})
    const after = await ticketUntil(backend, ticket.id, (item) => item.waitingFor === null && item.status === 'idle')
    expect(after.stopReason).toBeNull()
    expect(git(repo.origin, 'show', `refs/heads/${branch}:hint.txt`)).toBe('H')
    expect(git(repo.origin, 'log', '-1', '--format=%s', `refs/heads/${branch}`)).toBe('WM-1: fix tests (CI attempt 1)')
    expect(() => git(repo.clone, 'rev-parse', '--verify', 'refs/heads/eregion/walkthrough/WM-1')).toThrow()
  }, 90_000)
})
