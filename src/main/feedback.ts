import type { EregionApi } from '@shared/api'
import { ticketSubject } from '@shared/diffReview'
import { orderProjects, prRows, sortRows, ticketAttention, type InboxProject, type InboxRow } from '@shared/inbox'
import type { Repo } from '@shared/model'
import { openPrComments, parsePrLink, prCommentOutcomes, prCommentsNote, type PrCommentItem, type RepoThreads } from '@shared/reviews'
import type { Ticket } from '@shared/tickets'
import type { Db } from './db'
import { FeedbackStore } from './feedbackStore'
import type { GitHub } from './integrations/github'
import type { GitHubReviews } from './integrations/githubReviews'
import type { PipelineEngine } from './pipeline/engine'
import type { PrStore, StoredPr } from './pipeline/prs'
import type { TicketStore } from './pipeline/stores'
import type { ProjectStore } from './projects/store'
import type { ReviewsApi } from './reviews/reviews'

export type FeedbackApi = Pick<EregionApi, 'refreshPrs' | 'resolveConflicts' | 'listPrComments' | 'sendBackWithComments' | 'dismissInboxItem' | 'getInbox'>

export interface FeedbackDeps {
  db: Db
  projects: ProjectStore
  tickets: TicketStore
  prs: PrStore
  engine: PipelineEngine
  github: GitHub
  githubReviews: GitHubReviews
  reviews: Pick<ReviewsApi, 'getThreads' | 'listReviewRequests'>
  ticketChanged(ticket: Ticket): void
  /** Home should refresh. */
  inboxChanged(): void
}

/** How long Home reuses what GitHub said about a PR, so opening it twice doesn't ask twice. */
const CACHE_MS = 60_000

const isGitHub = (pr: StoredPr): boolean => parsePrLink(pr.url) !== null

/**
 * PR feedback and merge conflicts, and Home: what GitHub says about each ticket's PRs (merge state, reviews and
 * their inline comments), sending a ticket back to Build with the comments you choose (and replying "Addressed in…"
 * on each once the fix is pushed), and the list across projects of what's waiting on you.
 */
export function createFeedbackApi(deps: FeedbackDeps): FeedbackApi {
  const { db, projects, tickets, prs, engine } = deps
  const store = new FeedbackStore(db)
  const cache = new Map<string, { at: number; value: Promise<unknown> }>()
  const cached = <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as Promise<T>
    const value = load()
    cache.set(key, { at: Date.now(), value })
    value.catch(() => cache.delete(key))
    return value
  }
  const forget = (ticketId: number): void => {
    for (const key of [...cache.keys()]) if (key.endsWith(`|${ticketId}`)) cache.delete(key)
  }

  const repoOf = (ticket: Ticket, repoId: number): Repo => {
    const repo = engine.project(ticket).repos.find((item) => item.id === repoId)
    if (!repo) throw new Error(`Repo ${repoId} isn't in the project`)
    return repo
  }

  /** Asks GitHub about each open PR of a ticket and saves it: merge state, head, state. Logs a new conflict. */
  const refresh = async (ticketId: number): Promise<StoredPr[]> => {
    const ticket = tickets.get(ticketId)
    const runner = engine.runner(engine.project(ticket))
    for (const pr of prs.forTicket(ticketId).filter((item) => item.state === 'open')) {
      const repo = repoOf(ticket, pr.repoId)
      const info = await deps.github.viewPr(runner, repo.path, pr.url)
      const saved = prs.save(ticketId, pr.repoId, info, pr.autofix)
      if (saved.mergeable === 'conflicting' && pr.mergeable !== 'conflicting') tickets.log(ticketId, 'github', `${pr.repo} #${pr.number} has merge conflicts with ${pr.base}`)
      if (saved.mergeable === 'clean' && pr.mergeable === 'conflicting') tickets.log(ticketId, 'github', `${pr.repo} #${pr.number} merges cleanly again`)
    }
    return prs.forTicket(ticketId)
  }

  const threadsOf = (ticketId: number): Promise<RepoThreads[]> => cached(`threads|${ticketId}`, () => deps.reviews.getThreads(ticketSubject(ticketId), false))

  /** The ticket's open inline review comments, for the picker. */
  const openComments = async (ticketId: number, fresh: boolean): Promise<PrCommentItem[]> => {
    if (fresh) forget(ticketId)
    const sent = new Set(store.pending(ticketId).map((row) => row.githubId))
    const addressed = new Set(Object.keys(store.addressed(ticketId)))
    return (await threadsOf(ticketId)).flatMap((entry) => (entry.conversation ? openPrComments(entry.repo, entry.conversation, addressed, sent) : []))
  }

  /**
   * Once Build's fix for the comments sent to it is pushed (the PR's head moved on and the ticket is back in Watch
   * CI or done), each comment gets Build's answer as a reply: "Addressed in <sha>", or why it wasn't changed.
   */
  const settle = async (ticketId: number): Promise<void> => {
    const pending = store.pending(ticketId)
    if (pending.length === 0) return
    const ticket = tickets.get(ticketId)
    const kind = engine.stage(ticket)?.kind
    if (ticket.stage !== 'done' && kind !== 'ci') return
    const notes = (await engine.readOutput(ticket, 'build-notes.md')) ?? ''
    const outcomes = prCommentOutcomes(notes, pending.map((row) => row.label))
    const runner = engine.runner(engine.project(ticket))
    const byPr = new Map(prs.forTicket(ticketId).map((pr) => [pr.repoId, pr]))
    for (const row of pending) {
      const pr = byPr.get(row.repoId)
      const link = pr ? parsePrLink(pr.url) : null
      if (!pr || !link || !pr.headSha || pr.headSha === row.sentHeadSha) continue
      const outcome = outcomes.get(row.label) ?? { outcome: 'addressed' as const, note: null }
      const short = pr.headSha.slice(0, 7)
      const text = outcome.outcome === 'addressed' ? `Addressed in [${short}](${pr.url}/commits/${pr.headSha}).` : `Not changed: ${outcome.note ?? 'see the build notes'}.`
      const repo = repoOf(ticket, row.repoId)
      try {
        await deps.githubReviews.reply(runner, repo.path, { pendingReviewId: null }, row.githubId, text)
        store.settle(row.id, outcome.outcome, outcome.note, pr.headSha, null)
        tickets.log(ticketId, 'github', `Replied on ${pr.repo} #${pr.number} to ${row.label}: ${outcome.outcome === 'addressed' ? `addressed in ${short}` : 'not changed'}`)
      } catch (error) {
        tickets.log(ticketId, 'warning', `Couldn't reply on ${pr.repo} #${pr.number} to ${row.label}: ${(error as Error).message}`)
      }
    }
    forget(ticketId)
  }

  /** Home's rows for one project. Each GitHub question that fails gives a row with its error instead. */
  const projectRows = async (projectId: number): Promise<InboxRow[]> => {
    const project = projects.get(projectId)
    const rows: InboxRow[] = []
    const marks = store.marks()
    const blank = { repo: null, prNumber: null, prUrl: null, threadIds: [], error: null, detail: null }
    const active = tickets.list(projectId).filter((ticket) => ticket.stage !== 'backlog')
    await Promise.all(
      active.map(async (ticket) => {
        const stage = engine.stage(ticket)
        const waiting = ticketAttention(ticket, stage?.name ?? ticket.stage)
        if (waiting) rows.push({ ...blank, key: `ticket:${ticket.id}:${ticket.waitingFor ?? ticket.stopReason ?? 'paused'}`, kind: 'ticket', projectId, ticketId: ticket.id, ticketKey: ticket.key, ticketTitle: ticket.title, text: waiting, at: null, actions: [] })
        const open = prs.forTicket(ticket.id).filter((pr) => pr.state === 'open' && isGitHub(pr))
        if (open.length === 0) return
        const base = { ...blank, projectId, ticketId: ticket.id, ticketKey: ticket.key, ticketTitle: ticket.title }
        try {
          const saved = await cached(`prs|${ticket.id}`, async () => {
            const result = await refresh(ticket.id)
            await settle(ticket.id)
            return result
          })
          for (const pr of saved.filter((item) => item.state === 'open' && item.mergeable === 'conflicting')) {
            rows.push({ ...base, key: `conflict:${pr.id}`, kind: 'conflict', repo: pr.repo, prNumber: pr.number, prUrl: pr.url, text: `${pr.repo} #${pr.number} has merge conflicts with ${pr.base}`, at: pr.mergeableCheckedAt, actions: ['resolve-conflicts'] })
          }
        } catch (error) {
          rows.push({ ...base, key: `prs-error:${ticket.id}`, kind: 'conflict', text: `Couldn't check ${ticket.key}'s PRs on GitHub`, at: null, error: (error as Error).message, actions: [] })
        }
        try {
          const addressed = new Set(Object.keys(store.addressed(ticket.id)))
          for (const entry of await threadsOf(ticket.id)) {
            if (entry.error) rows.push({ ...base, key: `threads-error:${ticket.id}:${entry.repo}`, kind: 'review', repo: entry.repo, text: `Couldn't read ${entry.repo}'s PR comments on GitHub`, at: null, error: entry.error, actions: [] })
            if (entry.conversation) rows.push(...prRows({ projectId, ticket, repo: entry.repo, conversation: entry.conversation, addressed, marks }))
          }
        } catch (error) {
          rows.push({ ...base, key: `threads-error:${ticket.id}`, kind: 'review', text: `Couldn't read ${ticket.key}'s PR comments on GitHub`, at: null, error: (error as Error).message, actions: [] })
        }
      })
    )
    if (project.repos.some((repo) => repo.githubRepo)) {
      try {
        const requests = await cached(`requests|project-${projectId}`, () => deps.reviews.listReviewRequests(projectId))
        for (const request of requests) {
          rows.push({ ...blank, key: `request:${request.url}`, kind: 'review-request', projectId, ticketId: null, ticketKey: null, ticketTitle: null, repo: request.repo, prNumber: request.number, prUrl: request.url, text: `${request.author} asked for your review of ${request.repo} #${request.number}`, detail: request.title, at: request.updatedAt, actions: ['start-review'] })
        }
      } catch (error) {
        rows.push({ ...blank, key: `requests-error:${projectId}`, kind: 'review-request', projectId, ticketId: null, ticketKey: null, ticketTitle: null, text: "Couldn't ask GitHub which PRs are waiting for your review", at: null, error: (error as Error).message, actions: [] })
      }
    }
    return sortRows(rows)
  }

  return {
    refreshPrs: async (ticketId) => {
      forget(ticketId)
      await refresh(ticketId)
      await settle(ticketId)
      deps.ticketChanged(tickets.get(ticketId))
      deps.inboxChanged()
    },

    resolveConflicts: async (ticketId) => {
      const conflicting = (await refresh(ticketId)).filter((pr) => pr.state === 'open' && pr.mergeable === 'conflicting')
      if (conflicting.length === 0) throw new Error("GitHub doesn't report merge conflicts on this ticket's PRs (any more)")
      await engine.resolveConflicts(ticketId)
      forget(ticketId)
      deps.inboxChanged()
    },

    listPrComments: async (ticketId) => openComments(ticketId, true),

    sendBackWithComments: async (ticketId, picks, note) => {
      if (picks.length === 0) throw new Error('Pick at least one comment')
      const ticket = tickets.get(ticketId)
      const open = await openComments(ticketId, true)
      const chosen = picks.map((pick) => open.find((item) => item.kind === pick.kind && item.id === pick.id && item.repo === pick.repo)).filter((item): item is PrCommentItem => Boolean(item))
      if (chosen.length === 0) throw new Error('Those comments are resolved or gone already')
      const labelled = chosen.map((item, index) => ({ ...item, label: `C${index + 1}` }))
      const project = engine.project(ticket)
      const byRepo = new Map(prs.forTicket(ticketId).map((pr) => [pr.repo, pr]))
      await engine.sendBack(ticketId, prCommentsNote(labelled, note))
      store.record(
        labelled.map((item) => {
          const repo = project.repos.find((entry) => entry.name === item.repo) as Repo
          return { ticketId, repoId: repo.id, kind: item.kind, githubId: item.id, label: item.label, loop: ticket.loop + 1, sentHeadSha: byRepo.get(item.repo)?.headSha ?? null }
        })
      )
      forget(ticketId)
      deps.inboxChanged()
    },

    dismissInboxItem: async (key) => {
      store.mark(key)
      deps.inboxChanged()
    },

    getInbox: async () => {
      const list = projects.list()
      const result: InboxProject[] = await Promise.all(
        list.map(async (summary) => ({ projectId: summary.id, name: summary.name, initials: summary.initials, color: summary.color, rows: await projectRows(summary.id) }))
      )
      return orderProjects(result)
    }
  }
}
