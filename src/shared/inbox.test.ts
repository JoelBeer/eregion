import { describe, expect, it } from 'vitest'
import { orderProjects, prRows, sortRows, ticketAttention, type InboxProject, type InboxRow } from './inbox'
import type { PrConversation, ReviewThread } from './reviews'

const ticket = { id: 5, key: 'PP-5', title: 'Invoices' }
const thread = (id: string, reviewId: string, extra: Partial<ReviewThread> = {}): ReviewThread => ({
  id,
  path: 'app/A.php',
  line: 3,
  startLine: null,
  originalLine: 3,
  side: 'RIGHT',
  subject: 'line',
  resolved: false,
  outdated: false,
  canReply: true,
  canResolve: true,
  canUnresolve: false,
  reviewId,
  comments: [{ id: `${id}-c`, author: 'max', body: `About ${id}\nmore`, createdAt: '2026-11-30T10:00:00Z', url: 'u', pending: false, mine: false, diffHunk: null }],
  ...extra
})
const conversation = (patch: Partial<PrConversation>): PrConversation => ({
  prId: 'PR',
  number: 42,
  url: 'https://github.com/o/api/pull/42',
  title: 'Invoices',
  author: 'joel',
  body: '',
  state: 'open',
  headSha: 'abc',
  baseRef: 'main',
  headRef: 'pp-5',
  viewer: 'joel',
  pendingReviewId: null,
  threads: [],
  comments: [],
  reviews: [],
  ...patch
})
const rows = (value: PrConversation, extra: Partial<Parameters<typeof prRows>[0]> = {}) => prRows({ projectId: 1, ticket, repo: 'api', conversation: value, addressed: new Set(), marks: new Set(), ...extra })

describe('prRows', () => {
  const review = { id: 'R1', author: 'max', state: 'CHANGES_REQUESTED' as const, body: '', submittedAt: '2026-11-30T10:00:00Z', url: 'u' }

  it('keeps a review with comments while any of its threads is open, counting them', () => {
    const value = conversation({ reviews: [review], threads: [thread('T1', 'R1'), thread('T2', 'R1', { resolved: true }), thread('T3', 'R1'), thread('X', 'R9')] })
    const [row] = rows(value)
    expect(row).toMatchObject({ key: 'review:R1', kind: 'review', text: 'max requested changes on api #42: 2 of 3 comments open', detail: 'About T1', threadIds: ['T1', 'T3'], actions: ['resolve-all', 'send-to-build'] })
    // Opening it doesn't clear it; Build dealing with the rest does.
    expect(rows(value, { marks: new Set(['review:R1']) })).toHaveLength(1)
    expect(rows(value, { addressed: new Set(['T1', 'T3']) })).toEqual([])
  })

  it('shows a review without comments until it is opened or dismissed, and never your own', () => {
    const approved = conversation({ reviews: [{ ...review, id: 'R2', state: 'APPROVED', body: 'Ship it' }, { ...review, id: 'R3', author: 'joel' }] })
    expect(rows(approved).map((row) => [row.text, row.detail, row.actions])).toEqual([['max approved api #42', 'Ship it', ['dismiss']]])
    expect(rows(approved, { marks: new Set(['review:R2']) })).toEqual([])
  })

  it("leaves out comments on the PR's conversation: only reviews and their inline comments count", () => {
    const value = conversation({ comments: [{ id: 'IC1', author: 'kim', body: 'Big PR', createdAt: '2026-11-30T09:00:00Z', url: 'u' }] })
    expect(rows(value)).toEqual([])
  })
})

describe('ticketAttention', () => {
  const base = { key: 'PP-5', stage: 'build', status: 'idle' as const, waitingFor: null, stopReason: null, stopDetail: null }
  it('says what the ticket waits on you for', () => {
    expect(ticketAttention({ ...base, waitingFor: 'answers' }, 'Plan')).toBe("PP-5 is waiting for your answers to the plan's questions")
    expect(ticketAttention({ ...base, waitingFor: 'manual-review' }, 'Review')).toBe('PP-5 is waiting for your check of Review')
    expect(ticketAttention({ ...base, status: 'stopped', stopReason: 'ci_needs_you' }, 'Watch CI')).toBe('PP-5 stopped in Watch CI: CI needs you')
    expect(ticketAttention({ ...base, status: 'stopped' }, 'Build')).toBe('PP-5 is paused in Build')
    expect(ticketAttention({ ...base, waitingFor: 'slot' }, 'Build')).toBeNull()
    expect(ticketAttention({ ...base, status: 'running' }, 'Build')).toBeNull()
    expect(ticketAttention({ ...base, stage: 'done', status: 'stopped' }, 'Done')).toBeNull()
  })
})

describe('ordering', () => {
  it('puts states first, then newest, and projects with nothing waiting last', () => {
    const row = (key: string, at: string | null) => ({ key, at }) as InboxRow
    expect(sortRows([row('old', '2026-11-29T00:00:00Z'), row('state', null), row('new', '2026-11-30T00:00:00Z')]).map((item) => item.key)).toEqual(['state', 'new', 'old'])
    const project = (name: string, count: number) => ({ name, rows: Array.from({ length: count }, (_, index) => row(`${name}${index}`, null)) }) as InboxProject
    expect(orderProjects([project('quiet', 0), project('busy', 2)]).map((item) => item.name)).toEqual(['busy', 'quiet'])
  })
})
