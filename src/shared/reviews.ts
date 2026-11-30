/** Reviewing other people's PRs and branches, and the GitHub comment threads shown in a diff. */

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
