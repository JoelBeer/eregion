/** Reviewing other people's PRs and branches, and the GitHub comment threads shown in a diff. */
import type { AgentReviewBrief } from './agentReview'

export type ReviewState = 'open' | 'merged' | 'closed' | 'removed'

/** A PR or branch you're reviewing in Eregion, in its own detached worktree. */
export interface Review {
  id: number
  projectId: number
  repoId: number
  repo: string
  kind: 'pr' | 'branch'
  prNumber: number | null
  prUrl: string | null
  title: string
  author: string | null
  baseRef: string
  headRef: string
  /** The commit the worktree is on. */
  headSha: string
  /** The latest head seen on GitHub (or origin, for a branch); differs from headSha when the author has pushed. */
  remoteHeadSha: string | null
  state: ReviewState
  createdAt: string
}

/** A review with what's changed since you last looked, for the Reviews screen. */
export interface ReviewSummary extends Review {
  /** Commits pushed that the worktree doesn't have yet; null when unknown. */
  newCommits: number | null
  /** Comments by other people since you last opened the review. */
  newComments: number
  /** Why the latest check on GitHub failed, if it did. */
  checkError: string | null
  /** When you last submitted a review of the PR on GitHub, or null. A review submitted after this one started is done. */
  submittedAt: string | null
  /** The latest agent review of it, if it has had one. */
  agentReview: AgentReviewBrief | null
}

/** An open PR on one of the project's repos where your review is requested. */
export interface ReviewRequest {
  /** owner/name */
  githubRepo: string
  /** The project's repo it belongs to. */
  repo: string
  number: number
  url: string
  title: string
  author: string
  updatedAt: string
  draft: boolean
  /** The review already open in Eregion for it, if there is one. */
  reviewId: number | null
}

export type StartReview = { url: string } | { repoId: number; branch: string }

export interface ReviewComment {
  id: string
  author: string
  body: string
  createdAt: string
  url: string
  /** In your pending review: only you can see it until you submit. */
  pending: boolean
  /** Yours, so you can edit or delete it. */
  mine: boolean
  /** The lines of the diff it was written on (GitHub's diff hunk), for comments on code that has since changed. */
  diffHunk: string | null
}

export interface ReviewThread {
  id: string
  path: string
  /** The line on its side, or null for a comment on the whole file or one whose line no longer exists. */
  line: number | null
  startLine: number | null
  originalLine: number | null
  side: 'LEFT' | 'RIGHT'
  subject: 'line' | 'file'
  resolved: boolean
  outdated: boolean
  canReply: boolean
  canResolve: boolean
  canUnresolve: boolean
  /** The review that started it (its first comment's), so Home can count a review's open comments. */
  reviewId: string | null
  comments: ReviewComment[]
}

export interface ConversationComment {
  id: string
  author: string
  body: string
  createdAt: string
  url: string
}

/** A submitted review's summary: Approved, Changes requested or Commented, with its text. */
export interface ReviewSubmission {
  id: string
  author: string
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED'
  body: string
  submittedAt: string
  url: string
}

/** A PR's description, comments and review threads, as GitHub has them now. */
export interface PrConversation {
  prId: string
  number: number
  url: string
  title: string
  author: string
  body: string
  state: 'open' | 'merged' | 'closed'
  headSha: string
  baseRef: string
  headRef: string
  /** Who you're signed in to GitHub as. */
  viewer: string
  /** Your pending review, which holds your drafts. */
  pendingReviewId: string | null
  threads: ReviewThread[]
  comments: ConversationComment[]
  reviews: ReviewSubmission[]
}

/** The threads of one repo's PR in a diff, or why they couldn't be read. */
export interface RepoThreads {
  repo: string
  conversation: PrConversation | null
  error: string | null
  /** When you last opened this diff before now: comments since then are new. */
  seenAt: string | null
  /** Threads Build has dealt with since they were sent to it: id → the commit that did it. */
  addressed: Record<string, string>
}

export type NewThread = { path: string; body: string; line: number; startLine: number | null; side: 'LEFT' | 'RIGHT' } | { path: string; body: string; file: true }

export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'

/** owner/name and number from a GitHub PR link (with or without https://, a trailing /files and so on). */
export function parsePrLink(text: string): { githubRepo: string; number: number } | null {
  const match = text.trim().match(/(?:^|\/\/|\b)github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i)
  return match ? { githubRepo: match[1], number: Number(match[2]) } : null
}

/** The folder name and git ref name for a review's worktree. */
export function reviewSlug(repo: string, target: { prNumber: number } | { branch: string }): string {
  if ('prNumber' in target) return `${repo}-pr-${target.prNumber}`
  const branch = target.branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return `${repo}-${branch || 'branch'}`
}

/**
 * The lines a patch shows: on the new side (comments on these go on GitHub's RIGHT side) and on the old side,
 * each old line with the new line it sits under, so a thread on a removed line can be drawn in the new file.
 * GitHub only takes line comments on lines in the PR's diff, which these are.
 */
export function hunkLines(patch: string): { right: Set<number>; left: Map<number, number> } {
  const right = new Set<number>()
  const left = new Map<number, number>()
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const line of patch.split('\n')) {
    const header = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (header) {
      oldLine = Number(header[1])
      newLine = Number(header[2])
      inHunk = true
      continue
    }
    if (!inHunk || line.startsWith('\\')) continue
    if (line.startsWith('diff --git')) {
      inHunk = false
      continue
    }
    if (line.startsWith('+')) right.add(newLine++)
    else if (line.startsWith('-')) left.set(oldLine++, Math.max(newLine - 1, 0))
    else {
      right.add(newLine)
      left.set(oldLine, newLine)
      oldLine++
      newLine++
    }
  }
  return { right, left }
}

/**
 * Where a thread goes in the new file: the line it's drawn under, and a note when it's on a removed line.
 * Null when it can't be drawn there (outdated, on a whole file, or on a line this diff doesn't show), so it's
 * listed beside the diff instead. `view` is 'deleted' when the file is shown whole as it was.
 */
export function threadPlacement(thread: Pick<ReviewThread, 'line' | 'side' | 'subject' | 'outdated'>, lines: { right: Set<number>; left: Map<number, number> }, view: 'diff' | 'deleted' = 'diff'): { after: number; note: string | null } | null {
  if (thread.outdated || thread.subject === 'file' || thread.line === null) return null
  if (view === 'deleted') return thread.side === 'LEFT' && lines.left.has(thread.line) ? { after: thread.line, note: null } : null
  if (thread.side === 'RIGHT') return lines.right.has(thread.line) ? { after: thread.line, note: null } : null
  const after = lines.left.get(thread.line)
  return after === undefined ? null : { after, note: `On removed line ${thread.line}` }
}

/** Whether a comment arrived since you last looked, and isn't yours. */
export function isNewComment(comment: Pick<ReviewComment, 'createdAt' | 'author' | 'pending'>, viewer: string, seenAt: string | null): boolean {
  if (!seenAt || comment.pending || comment.author === viewer) return false
  return new Date(comment.createdAt).getTime() > new Date(seenAt).getTime()
}

/** Your drafts across a PR's threads: the comments a submit will publish. */
export function draftCount(conversation: Pick<PrConversation, 'threads'>): number {
  return conversation.threads.reduce((total, thread) => total + thread.comments.filter((comment) => comment.pending).length, 0)
}

/** An open inline review comment (a thread on a line of code) you can send to Build or resolve. */
export interface PrCommentItem {
  kind: 'thread'
  id: string
  repo: string
  prNumber: number
  prUrl: string
  /** The file and line, for a thread on code. */
  path: string | null
  line: number | null
  author: string
  body: string
  createdAt: string
  /** The code it was written on (GitHub's diff hunk), for a thread. */
  diffHunk: string | null
  /** The rest of the thread, oldest first. */
  replies: { author: string; body: string }[]
  /** The code has changed since; it may already be dealt with. */
  outdated: boolean
  /** Already sent to Build and waiting for the fix to be pushed. */
  sent: boolean
  /** The review that started the thread. */
  reviewId: string | null
}

/** The inline review comments a PR has open: its unresolved threads. Comments on the PR's conversation aren't included. */
export function openPrComments(repo: string, conversation: PrConversation, addressed: Set<string>, sent: Set<string>): PrCommentItem[] {
  const base = { repo, prNumber: conversation.number, prUrl: conversation.url }
  return conversation.threads
    .filter((thread) => !thread.resolved && !addressed.has(thread.id) && thread.comments.length > 0)
    .map((thread): PrCommentItem => {
      const [first, ...rest] = thread.comments
      return {
        ...base,
        kind: 'thread',
        id: thread.id,
        path: thread.path,
        line: thread.line ?? thread.originalLine,
        author: first.author,
        body: first.body,
        createdAt: first.createdAt,
        diffHunk: first.diffHunk,
        replies: rest.map((reply) => ({ author: reply.author, body: reply.body })),
        outdated: thread.outdated,
        sent: sent.has(thread.id),
        reviewId: thread.reviewId
      }
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/**
 * Build's note for PR comments to act on: your own note first, then each comment with a label (C1, C2…), where it
 * is, the code it was written on and the whole thread. Build answers each label in build-notes.md.
 */
export function prCommentsNote(items: (PrCommentItem & { label: string })[], note: string): string {
  const lines: string[] = []
  if (note.trim()) lines.push(note.trim(), '')
  lines.push(
    '## PR comments to address',
    'Reviewers left these comments on the PRs. Address each one in the code, or leave it and say why. In build-notes.md, add a "## PR comments" section with one line per label: "- C1: addressed", or "- C2: not changed: <why>".',
    ''
  )
  for (const item of items) {
    const where = item.path ? `${item.path}${item.line ? `:${item.line}` : ''}` : 'the PR conversation'
    lines.push(`### ${item.label} · ${item.repo} #${item.prNumber} · ${where}${item.outdated ? ' (on code that has changed since)' : ''}`)
    if (item.diffHunk) lines.push('```diff', ...item.diffHunk.split('\n').slice(-8), '```')
    lines.push(...`${item.author}: ${item.body}`.split('\n').map((line) => `> ${line}`))
    for (const reply of item.replies) lines.push(...`${reply.author}: ${reply.body}`.split('\n').map((line) => `> ${line}`))
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}

/** Build's answers in build-notes.md's "## PR comments" section, by label. Labels it didn't answer count as addressed. */
export function prCommentOutcomes(buildNotes: string, labels: string[]): Map<string, { outcome: 'addressed' | 'explained'; note: string | null }> {
  const outcomes = new Map<string, { outcome: 'addressed' | 'explained'; note: string | null }>()
  const section = /^##\s+PR comments\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(buildNotes)?.[1] ?? ''
  for (const line of section.split('\n')) {
    const match = /^\s*[-*]\s*(C\d+)\s*:\s*(.*)$/i.exec(line)
    if (!match) continue
    const answer = match[2].trim()
    const explained = /^not changed\b/i.exec(answer)
    outcomes.set(match[1].toUpperCase(), explained ? { outcome: 'explained', note: answer.replace(/^not changed\s*[:,-]?\s*/i, '') || null } : { outcome: 'addressed', note: null })
  }
  for (const label of labels) if (!outcomes.has(label)) outcomes.set(label, { outcome: 'addressed', note: null })
  return outcomes
}

/** A review is done once you've submitted a review of its PR on GitHub after starting it here. */
export function reviewDone(review: Pick<ReviewSummary, 'submittedAt' | 'createdAt'>): boolean {
  if (!review.submittedAt) return false
  return new Date(review.submittedAt).getTime() >= new Date(`${review.createdAt.replace(' ', 'T')}Z`).getTime()
}

/**
 * What's waiting for your review: PRs where GitHub says your review is requested, then the reviews you started
 * here from a link or a branch that aren't done yet. Merged, closed and submitted ones drop off.
 */
export function waitingRows(requests: ReviewRequest[], reviews: ReviewSummary[]): { request: ReviewRequest | null; review: ReviewSummary | null }[] {
  const byId = new Map(reviews.map((review) => [review.id, review]))
  const requested = requests.map((request) => ({ request, review: request.reviewId !== null ? (byId.get(request.reviewId) ?? null) : null }))
  const shown = new Set(requested.flatMap((row) => (row.review ? [row.review.id] : [])))
  const others = reviews.filter((review) => !shown.has(review.id) && review.state === 'open' && !reviewDone(review)).map((review) => ({ request: null, review }))
  return [...requested, ...others]
}
