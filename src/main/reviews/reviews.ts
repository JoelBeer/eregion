import type { AgentReviewBrief } from '@shared/agentReview'
import type { EregionApi } from '@shared/api'
import { parseDiffSubject, reviewSubject } from '@shared/diffReview'
import { parseGitSubject } from '@shared/git'
import type { Project, Repo } from '@shared/model'
import { isNewComment, parsePrLink, reviewSlug, type PrConversation, type RepoThreads, type Review, type ReviewSummary } from '@shared/reviews'
import type { Ticket } from '@shared/tickets'
import type { Db } from '../db'
import { readDiffFile, readRepoDiff, type DiffTarget, type DiffTargets } from '../diffs'
import { parseWalkthroughSubject } from '@shared/walkthrough'
import { setViewed } from '../diffViews'
import { FeedbackStore } from '../feedbackStore'
import type { GitHubReviews } from '../integrations/githubReviews'
import type { PrStore } from '../pipeline/prs'
import type { TicketStore } from '../pipeline/stores'
import type { ProjectStore } from '../projects/store'
import type { Runner, RunnerFor } from '../runner/types'
import type { Workspaces } from '../workspace/workspaces'
import type { ReviewStore } from './store'

export type ReviewsApi = Pick<
  EregionApi,
  | 'listReviewRequests'
  | 'listReviews'
  | 'startReview'
  | 'getReview'
  | 'getReviewDiff'
  | 'refreshReview'
  | 'pullReview'
  | 'removeReview'
  | 'getDiffFile'
  | 'setDiffViewed'
  | 'getThreads'
  | 'addReviewThread'
  | 'replyToThread'
  | 'editReviewComment'
  | 'deleteReviewComment'
  | 'resolveThread'
  | 'submitReview'
  | 'addPrComment'
>

export interface ReviewsDeps {
  /** The Git screen's diffs (a commit, or a compare of two tags), which read from the repo's own checkout. */
  gitTargets?: DiffTargets
  db: Db
  store: ReviewStore
  projects: ProjectStore
  tickets: TicketStore
  prs: PrStore
  workspaces: Workspaces
  runnerFor: RunnerFor
  github: GitHubReviews
  /** A ticket's diff repos (its worktrees). */
  ticketTargets(ticket: Ticket): Promise<DiffTarget[]>
  /** Called when a project's reviews change, so the Reviews screen refreshes. */
  changed(projectId: number): void
  /** The latest agent review of a review, for the list. */
  agentBrief?(reviewId: number): AgentReviewBrief | null
  /** A walkthrough's diff (`walkthrough:<id>`, or one change's `walkthrough:<id>:<change>`). */
  walkthroughTargets?(id: number, change: string | null): Promise<DiffTarget[]>
}

/** Where a PR lives, with the runner (as the project's GitHub account) and folder to run gh in. */
interface PrPlace {
  repo: string
  githubRepo: string
  number: number
  runner: Runner
  cwd: string
}

function target(review: Review): { prNumber: number } | { branch: string } {
  return review.kind === 'pr' && review.prNumber !== null ? { prNumber: review.prNumber } : { branch: review.headRef }
}

/** Reviews of other people's PRs and branches, and the GitHub threads of any diff (a review's or a ticket's PRs). */
/** The reviews API, and the diff targets of any subject (a ticket's or a review's), which code navigation reads too. */
export function createReviewsApi(deps: ReviewsDeps): ReviewsApi & { diffTargets: DiffTargets } {
  const { db, store, projects, tickets, prs, workspaces, runnerFor, github } = deps

  const repoOf = (project: Project, repoId: number): Repo => {
    const repo = project.repos.find((item) => item.id === repoId)
    if (!repo) throw new Error(`Repo ${repoId} isn't in ${project.name}`)
    return repo
  }

  const place = (project: Project, repo: Repo): { runner: Runner; cwd: string } => ({ runner: runnerFor(repo.runtime, project), cwd: repo.path })

  const reviewTargets = async (review: Review): Promise<DiffTarget[]> => {
    const project = projects.get(review.projectId)
    const repo = repoOf(project, review.repoId)
    const path = await workspaces.reviewWorktreePath(project, repo, reviewSlug(repo.name, target(review)))
    return [{ repo: repo.name, repoId: repo.id, mainPath: repo.path, runner: runnerFor(repo.runtime, project), path, base: `origin/${review.baseRef}`, branch: review.headRef }]
  }

  const targets = async (subject: string): Promise<DiffTarget[]> => {
    if (deps.gitTargets && parseGitSubject(subject)) return deps.gitTargets(subject)
    const walk = parseWalkthroughSubject(subject)
    if (walk && deps.walkthroughTargets) return deps.walkthroughTargets(walk.id, walk.change)
    const { kind, id } = parseDiffSubject(subject)
    return kind === 'ticket' ? deps.ticketTargets(tickets.get(id)) : reviewTargets(store.get(id))
  }

  /** The GitHub PRs behind a diff: a review's PR, or the PRs Eregion opened for a ticket (GitLab ones left out). */
  const prPlaces = (subject: string): PrPlace[] => {
    const { kind, id } = parseDiffSubject(subject)
    if (kind === 'review') {
      const review = store.get(id)
      const link = review.prUrl ? parsePrLink(review.prUrl) : null
      if (!link) return []
      const project = projects.get(review.projectId)
      const repo = repoOf(project, review.repoId)
      return [{ repo: repo.name, ...link, ...place(project, repo) }]
    }
    const ticket = tickets.get(id)
    const project = projects.get(ticket.projectId)
    return prs.forTicket(id).flatMap((pr) => {
      const link = parsePrLink(pr.url)
      const repo = project.repos.find((item) => item.id === pr.repoId)
      return link && repo ? [{ repo: repo.name, ...link, ...place(project, repo) }] : []
    })
  }

  const prPlace = (subject: string, repo: string): PrPlace => {
    const found = prPlaces(subject).find((item) => item.repo === repo)
    if (!found) throw new Error(`${repo} has no GitHub PR here`)
    return found
  }

  /** The PR as GitHub has it now, to act on: its id and your pending review. */
  const current = (where: PrPlace): Promise<PrConversation> => github.conversation(where.runner, where.cwd, where.githubRepo, where.number)

  const summarise = async (review: Review): Promise<ReviewSummary> => {
    const summary: ReviewSummary = { ...review, newCommits: null, newComments: 0, checkError: null, submittedAt: null, agentReview: deps.agentBrief?.(review.id) ?? null }
    if (review.state !== 'open') return summary
    try {
      const project = projects.get(review.projectId)
      const repo = repoOf(project, review.repoId)
      const { runner, cwd } = place(project, repo)
      let remote: string | null
      let state: Review['state'] = review.state
      if (review.kind === 'pr' && review.prNumber !== null && review.prUrl) {
        const link = parsePrLink(review.prUrl)
        if (!link) throw new Error(`Not a GitHub PR link: ${review.prUrl}`)
        const activity = await github.activity(runner, cwd, link.githubRepo, link.number)
        remote = activity.headSha
        state = activity.state
        summary.submittedAt = activity.viewerSubmittedAt
        const seenAt = store.seen(reviewSubject(review.id))
        summary.newComments = activity.comments.filter((comment) => isNewComment({ ...comment, pending: false }, activity.viewer, seenAt)).length
      } else {
        remote = await workspaces.remoteReviewHead(project, repo, target(review))
      }
      const updated = store.update(review.id, { remoteHeadSha: remote, state })
      Object.assign(summary, updated)
      if (remote && remote !== review.headSha) summary.newCommits = await workspaces.commitsBetween(project, repo, review.headSha, remote)
      else summary.newCommits = 0
    } catch (error) {
      summary.checkError = (error as Error).message
    }
    return summary
  }

  const fetchInto = async (review: Review): Promise<Review> => {
    const project = projects.get(review.projectId)
    const repo = repoOf(project, review.repoId)
    let baseRef = review.baseRef
    let changes: Partial<Review> = {}
    if (review.kind === 'pr' && review.prNumber !== null && review.prUrl) {
      const link = parsePrLink(review.prUrl)
      if (link) {
        const { runner, cwd } = place(project, repo)
        const pr = await github.summary(runner, cwd, link.githubRepo, link.number)
        baseRef = pr.baseRef
        changes = { title: pr.title, author: pr.author, baseRef: pr.baseRef, state: pr.state }
      }
    }
    const { sha } = await workspaces.fetchReviewWorktree(project, repo, reviewSlug(repo.name, target(review)), target(review), baseRef)
    return store.update(review.id, { ...changes, headSha: sha, remoteHeadSha: sha })
  }

  return {
    diffTargets: targets,
    listReviewRequests: async (projectId) => {
      const project = projects.get(projectId)
      const byGithub = new Map(project.repos.filter((repo) => repo.githubRepo).map((repo) => [(repo.githubRepo as string).toLowerCase(), repo]))
      const first = [...byGithub.values()][0]
      if (!first) return []
      const { runner, cwd } = place(project, first)
      const requested = await github.requested(runner, cwd, [...byGithub.values()].map((repo) => repo.githubRepo as string))
      return requested.flatMap((pr) => {
        const repo = byGithub.get(pr.githubRepo.toLowerCase())
        if (!repo) return []
        return [{ ...pr, repo: repo.name, reviewId: store.findActive(repo.id, { prNumber: pr.number })?.id ?? null }]
      })
    },

    listReviews: async (projectId) => Promise.all(store.list(projectId).map(summarise)),

    startReview: async (projectId, start) => {
      const project = projects.get(projectId)
      if ('url' in start) {
        const link = parsePrLink(start.url)
        if (!link) throw new Error("That isn't a GitHub PR link. It should look like https://github.com/owner/repo/pull/123")
        const repo = project.repos.find((item) => item.githubRepo?.toLowerCase() === link.githubRepo.toLowerCase())
        if (!repo) {
          const elsewhere = projects
            .list()
            .filter((other) => other.id !== projectId)
            .map((other) => projects.get(other.id))
            .filter((other) => other.repos.some((item) => item.githubRepo?.toLowerCase() === link.githubRepo.toLowerCase()))
          throw new Error(`This PR's repo (${link.githubRepo}) isn't in ${project.name}${elsewhere.length ? `. It's in ${elsewhere.map((other) => other.name).join(', ')}` : ''}`)
        }
        const existing = store.findActive(repo.id, { prNumber: link.number })
        if (existing) return existing
        const { runner, cwd } = place(project, repo)
        const pr = await github.summary(runner, cwd, link.githubRepo, link.number)
        const slug = reviewSlug(repo.name, { prNumber: link.number })
        const { sha } = await workspaces.fetchReviewWorktree(project, repo, slug, { prNumber: link.number }, pr.baseRef)
        const review = store.create({ projectId, repoId: repo.id, kind: 'pr', prNumber: link.number, prUrl: pr.url, title: pr.title, author: pr.author, baseRef: pr.baseRef, headRef: pr.headRef, headSha: sha })
        deps.changed(projectId)
        return pr.state === 'open' ? review : store.update(review.id, { state: pr.state })
      }
      const repo = repoOf(project, start.repoId)
      const branch = start.branch.trim().replace(/^origin\//, '')
      if (!branch) throw new Error('Type the name of the branch to review')
      const existing = store.findActive(repo.id, { branch })
      if (existing) return existing
      const slug = reviewSlug(repo.name, { branch })
      const { sha } = await workspaces.fetchReviewWorktree(project, repo, slug, { branch }, repo.defaultBranch)
      const review = store.create({ projectId, repoId: repo.id, kind: 'branch', prNumber: null, prUrl: null, title: branch, author: null, baseRef: repo.defaultBranch, headRef: branch, headSha: sha })
      deps.changed(projectId)
      return review
    },

    getReview: async (reviewId) => store.get(reviewId),

    getReviewDiff: async (reviewId) => {
      const subject = reviewSubject(reviewId)
      return Promise.all((await reviewTargets(store.get(reviewId))).map((item) => readRepoDiff(db, subject, item)))
    },

    refreshReview: async (reviewId) => {
      const summary = await summarise(store.get(reviewId))
      if (summary.checkError) throw new Error(summary.checkError)
      return summary
    },

    pullReview: async (reviewId) => {
      const review = await fetchInto(store.get(reviewId))
      deps.changed(review.projectId)
      return review
    },

    removeReview: async (reviewId) => {
      const review = store.get(reviewId)
      const project = projects.get(review.projectId)
      const repo = repoOf(project, review.repoId)
      await workspaces.removeReviewWorktree(project, repo, reviewSlug(repo.name, target(review)))
      store.update(reviewId, { state: 'removed' })
      deps.changed(review.projectId)
    },

    getDiffFile: async (subject, repo, path, oldPath) => {
      const found = (await targets(subject)).find((item) => item.repo === repo)
      if (!found) throw new Error(`${repo} isn't one of this diff's repos`)
      return readDiffFile(found, path, oldPath)
    },

    setDiffViewed: async (subject, repo, path, blob, viewed) => {
      if (!parseGitSubject(subject)) parseDiffSubject(subject)
      setViewed(db, subject, repo, path, blob, viewed)
    },

    getThreads: async (subject, markSeen) => {
      const seenAt = store.seen(subject)
      if (markSeen) store.markSeen(subject)
      const feedback = new FeedbackStore(db)
      const { kind, id } = parseDiffSubject(subject)
      const addressed = kind === 'ticket' ? feedback.addressed(id) : {}
      return Promise.all(
        prPlaces(subject).map(async (where): Promise<RepoThreads> => {
          try {
            return { repo: where.repo, conversation: await current(where), error: null, seenAt, addressed }
          } catch (error) {
            return { repo: where.repo, conversation: null, error: (error as Error).message, seenAt, addressed }
          }
        })
      )
    },

    addReviewThread: async (subject, repo, thread) => {
      if (!thread.body.trim()) throw new Error('Write a comment first')
      const where = prPlace(subject, repo)
      await github.addThread(where.runner, where.cwd, await current(where), thread)
    },

    replyToThread: async (subject, repo, threadId, body) => {
      if (!body.trim()) throw new Error('Write a reply first')
      const where = prPlace(subject, repo)
      await github.reply(where.runner, where.cwd, await current(where), threadId, body)
    },

    editReviewComment: async (subject, repo, commentId, body) => {
      if (!body.trim()) throw new Error("A comment can't be empty. Delete it instead")
      const where = prPlace(subject, repo)
      await github.editComment(where.runner, where.cwd, commentId, body)
    },

    deleteReviewComment: async (subject, repo, commentId) => {
      const where = prPlace(subject, repo)
      await github.deleteComment(where.runner, where.cwd, commentId)
    },

    resolveThread: async (subject, repo, threadId, resolved) => {
      const where = prPlace(subject, repo)
      await github.resolve(where.runner, where.cwd, threadId, resolved)
    },

    submitReview: async (subject, repo, event, body) => {
      const where = prPlace(subject, repo)
      const conversation = await current(where)
      if (event === 'COMMENT' && !conversation.pendingReviewId && !body.trim()) throw new Error('Write a summary or add a comment first')
      if (event === 'REQUEST_CHANGES' && !body.trim() && !conversation.pendingReviewId) throw new Error('Say what needs to change')
      await github.submit(where.runner, where.cwd, conversation, event, body)
    },

    addPrComment: async (subject, repo, body) => {
      if (!body.trim()) throw new Error('Write a comment first')
      const where = prPlace(subject, repo)
      await github.comment(where.runner, where.cwd, await current(where), body)
    }
  }
}
