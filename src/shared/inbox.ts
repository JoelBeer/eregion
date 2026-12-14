/** Home: what's waiting on you across projects, and the rules for when each row shows. */
import type { PrConversation } from './reviews'
import { STOP_LABELS, type Ticket } from './tickets'

export type InboxKind = 'ticket' | 'review' | 'conflict' | 'review-request'

export type InboxAction = 'resolve-all' | 'send-to-build' | 'resolve-conflicts' | 'dismiss' | 'start-review'

export interface InboxRow {
  /** Stable for the same thing: a review, a comment, a ticket's state. Used to dismiss it. */
  key: string
  kind: InboxKind
  projectId: number
  ticketId: number | null
  ticketKey: string | null
  ticketTitle: string | null
  /** What it is, in words: "Max requested changes on api #42". */
  text: string
  /** A line of what was said, when there's something. */
  detail: string | null
  /** When it happened, for "2 h ago" and the order. */
  at: string | null
  repo: string | null
  prNumber: number | null
  prUrl: string | null
  /** A review's open threads: what Resolve all resolves and Send to Build ticks. The first is where it opens. */
  threadIds: string[]
  /** Couldn't check GitHub for this, and why. */
  error: string | null
  actions: InboxAction[]
}

export interface InboxProject {
  projectId: number
  name: string
  initials: string
  color: string
  rows: InboxRow[]
}

const VERBS = { APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes on', COMMENTED: 'reviewed', DISMISSED: 'reviewed' } as const

/** What a ticket waits on you for, in words; null when it doesn't. `stage` is the current stage's name. */
export function ticketAttention(ticket: Pick<Ticket, 'key' | 'stage' | 'status' | 'waitingFor' | 'stopReason' | 'stopDetail'>, stage: string): string | null {
  if (ticket.stage === 'backlog' || ticket.stage === 'done') return null
  switch (ticket.waitingFor) {
    case 'answers':
      return `${ticket.key} is waiting for your answers to the plan's questions`
    case 'approval':
      return `${ticket.key} is waiting for you to approve ${stage}`
    case 'manual-review':
      return `${ticket.key} is waiting for your check of ${stage}`
    case 'walkthrough':
      return stage === 'Watch CI' ? `${ticket.key} has a CI fix ready for your walkthrough before it's pushed` : `${ticket.key} is ready for your walkthrough`
    case 'ready-for-review':
      return `${ticket.key}'s PRs are open as drafts, waiting for you to mark them ready for review`
    default:
      break
  }
  if (ticket.status === 'stopped' && ticket.stopReason) return `${ticket.key} stopped in ${stage}: ${STOP_LABELS[ticket.stopReason]}`
  if (ticket.status === 'stopped') return `${ticket.key} is paused in ${stage}`
  return null
}

function firstLine(text: string): string | null {
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find(Boolean)
  return line ? (line.length > 140 ? `${line.slice(0, 137)}…` : line) : null
}

export interface PrRowsInput {
  projectId: number
  ticket: Pick<Ticket, 'id' | 'key' | 'title'>
  repo: string
  conversation: PrConversation
  /** Threads Build has dealt with (their fix was pushed). */
  addressed: Set<string>
  /** Rows you dismissed or opened that GitHub doesn't track (`review:<id>`). */
  marks: Set<string>
}

/**
 * The rows a PR on one of your tickets gives Home: one per review by someone else. A review with inline comments
 * stays while any thread it started is neither resolved nor dealt with by Build; a review without them (an approval,
 * say) until you open or dismiss it. Comments on the PR's conversation, outside any review, aren't tracked.
 */
export function prRows(input: PrRowsInput): InboxRow[] {
  const { conversation, ticket, repo } = input
  const base = { projectId: input.projectId, ticketId: ticket.id, ticketKey: ticket.key, ticketTitle: ticket.title, repo, prNumber: conversation.number, prUrl: conversation.url, error: null }
  const rows: InboxRow[] = []
  const pr = `${repo} #${conversation.number}`
  for (const review of conversation.reviews) {
    if (review.author === conversation.viewer || review.state === 'DISMISSED') continue
    const threads = conversation.threads.filter((thread) => thread.reviewId === review.id)
    const key = `review:${review.id}`
    if (threads.length > 0) {
      const open = threads.filter((thread) => !thread.resolved && !input.addressed.has(thread.id))
      if (open.length === 0) continue
      rows.push({
        ...base,
        key,
        kind: 'review',
        text: `${review.author} ${VERBS[review.state]} ${pr}: ${open.length} of ${threads.length} comment${threads.length === 1 ? '' : 's'} open`,
        detail: firstLine(open[0].comments[0]?.body ?? review.body),
        at: review.submittedAt,
        threadIds: open.map((thread) => thread.id),
        actions: ['resolve-all', 'send-to-build']
      })
    } else if (!input.marks.has(key)) {
      rows.push({
        ...base,
        key,
        kind: 'review',
        text: `${review.author} ${VERBS[review.state]} ${pr}`,
        detail: firstLine(review.body),
        at: review.submittedAt,
        threadIds: [],
        actions: ['dismiss']
      })
    }
  }
  return rows
}

/** Newest first, with rows that have no time (ticket states) at the top, since those are waiting now. */
export function sortRows(rows: InboxRow[]): InboxRow[] {
  return [...rows].sort((a, b) => (a.at === null ? -1 : 0) - (b.at === null ? -1 : 0) || (b.at ?? '').localeCompare(a.at ?? ''))
}

/** Projects with something waiting first, in their own order; the rest after. */
export function orderProjects(projects: InboxProject[]): InboxProject[] {
  return [...projects.filter((project) => project.rows.length > 0), ...projects.filter((project) => project.rows.length === 0)]
}
