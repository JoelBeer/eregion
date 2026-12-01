import type { ConversationComment, NewThread, PrConversation, ReviewComment, ReviewEvent, ReviewSubmission, ReviewThread } from '@shared/reviews'
import type { Runner } from '../runner/types'

/** An open PR where your review is requested, as `gh search prs` reports it. */
export interface RequestedPr {
  githubRepo: string
  number: number
  url: string
  title: string
  author: string
  updatedAt: string
  draft: boolean
}

/** What a PR is, for starting a review: its branches, head and author. */
export interface PrSummary {
  url: string
  title: string
  author: string
  baseRef: string
  headRef: string
  headSha: string
  state: 'open' | 'merged' | 'closed'
}

/** What's happened on a PR, cheaply: for the Reviews screen's "updated" and "new comments". */
export interface PrActivity {
  state: 'open' | 'merged' | 'closed'
  headSha: string
  viewer: string
  comments: { author: string; createdAt: string }[]
  /** When you last submitted a review of it (not a pending one), or null. */
  viewerSubmittedAt: string | null
}

function split(githubRepo: string): { owner: string; name: string } {
  const [owner, name] = githubRepo.split('/')
  if (!owner || !name) throw new Error(`Not an owner/name repo: ${githubRepo}`)
  return { owner, name }
}

function prState(state: string): 'open' | 'merged' | 'closed' {
  return state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'open'
}

const THREAD_FIELDS = `
  id isResolved isOutdated path line startLine originalLine diffSide subjectType viewerCanReply viewerCanResolve viewerCanUnresolve
  comments(first: 100) { nodes { id body createdAt url state diffHunk viewerDidAuthor author { login } pullRequestReview { id } } }`

const CONVERSATION = `
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id number url title body state headRefOid baseRefName headRefName author { login }
      pending: reviews(states: [PENDING], first: 10) { nodes { id author { login } } }
      reviews(last: 50) { nodes { id state body submittedAt url author { login } } }
      comments(last: 100) { nodes { id body createdAt url author { login } } }
      reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${THREAD_FIELDS} } }
    }
  }
}`

const ACTIVITY = `
query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state headRefOid
      comments(last: 100) { nodes { createdAt author { login } } }
      reviews(last: 50) { nodes { state submittedAt author { login } } }
      reviewThreads(last: 100) { nodes { comments(last: 50) { nodes { createdAt state author { login } } } } }
    }
  }
}`

const SUMMARY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { url title state headRefOid baseRefName headRefName author { login } }
  }
}`

interface CommentNode {
  id: string
  body: string
  createdAt: string
  url: string
  state?: 'PENDING' | 'SUBMITTED'
  diffHunk?: string
  viewerDidAuthor?: boolean
  author: { login: string } | null
  pullRequestReview?: { id: string } | null
}

interface ThreadNode {
  id: string
  isResolved: boolean
  isOutdated: boolean
  path: string
  line: number | null
  startLine: number | null
  originalLine: number | null
  diffSide: 'LEFT' | 'RIGHT'
  subjectType: 'LINE' | 'FILE'
  viewerCanReply: boolean
  viewerCanResolve: boolean
  viewerCanUnresolve: boolean
  comments: { nodes: CommentNode[] }
}

interface ConversationData {
  viewer: { login: string }
  repository: {
    pullRequest: {
      id: string
      number: number
      url: string
      title: string
      body: string
      state: string
      headRefOid: string
      baseRefName: string
      headRefName: string
      author: { login: string } | null
      pending: { nodes: { id: string; author: { login: string } | null }[] }
      reviews: { nodes: { id: string; state: ReviewSubmission['state'] | 'PENDING'; body: string; submittedAt: string | null; url: string; author: { login: string } | null }[] }
      comments: { nodes: CommentNode[] }
      reviewThreads: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ThreadNode[] }
    } | null
  } | null
}

const GHOST = 'ghost'

function toThread(node: ThreadNode): ReviewThread {
  return {
    id: node.id,
    path: node.path,
    line: node.line,
    startLine: node.startLine,
    originalLine: node.originalLine,
    side: node.diffSide === 'LEFT' ? 'LEFT' : 'RIGHT',
    subject: node.subjectType === 'FILE' ? 'file' : 'line',
    resolved: node.isResolved,
    outdated: node.isOutdated,
    canReply: node.viewerCanReply,
    canResolve: node.viewerCanResolve,
    canUnresolve: node.viewerCanUnresolve,
    reviewId: node.comments.nodes[0]?.pullRequestReview?.id ?? null,
    comments: node.comments.nodes.map(
      (comment): ReviewComment => ({
        id: comment.id,
        author: comment.author?.login ?? GHOST,
        body: comment.body,
        createdAt: comment.createdAt,
        url: comment.url,
        pending: comment.state === 'PENDING',
        mine: comment.viewerDidAuthor ?? false,
        diffHunk: comment.diffHunk ?? null
      })
    )
  }
}

/**
 * Reading and writing PR reviews on GitHub, through `gh api graphql` in the repo's runtime as the project's GitHub
 * account. Your drafts live in your pending review on GitHub, so Eregion keeps no copy of them.
 */
export class GitHubReviews {
  private async graphql<T>(runner: Runner, cwd: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const result = await runner.exec(['gh', 'api', 'graphql', '--input', '-'], { cwd, timeoutMs: 60_000, input: JSON.stringify({ query, variables }) })
    let parsed: { data?: T; errors?: { message: string }[] } = {}
    try {
      parsed = JSON.parse(result.stdout) as typeof parsed
    } catch {
      /* Not JSON: the error is in stderr. */
    }
    if (parsed.errors?.length) throw new Error(parsed.errors.map((error) => error.message).join('; '))
    if (result.code !== 0 || !parsed.data) throw new Error((result.stderr || result.stdout).trim() || 'gh api graphql failed')
    return parsed.data
  }

  /** Open PRs on these repos where your review is requested. */
  async requested(runner: Runner, cwd: string, githubRepos: string[]): Promise<RequestedPr[]> {
    if (githubRepos.length === 0) return []
    const args = ['search', 'prs', '--review-requested=@me', '--state=open', '--limit', '100', '--json', 'number,title,url,repository,author,updatedAt,isDraft']
    for (const repo of githubRepos) args.push('--repo', repo)
    const result = await runner.exec(['gh', ...args], { cwd, timeoutMs: 60_000 })
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || 'gh search prs failed')
    const rows = JSON.parse(result.stdout || '[]') as { number: number; title: string; url: string; repository: { nameWithOwner: string }; author: { login: string } | null; updatedAt: string; isDraft: boolean }[]
    return rows.map((row) => ({ githubRepo: row.repository.nameWithOwner, number: row.number, url: row.url, title: row.title, author: row.author?.login ?? GHOST, updatedAt: row.updatedAt, draft: row.isDraft }))
  }

  async summary(runner: Runner, cwd: string, githubRepo: string, number: number): Promise<PrSummary> {
    const data = await this.graphql<{ repository: { pullRequest: { url: string; title: string; state: string; headRefOid: string; baseRefName: string; headRefName: string; author: { login: string } | null } | null } | null }>(runner, cwd, SUMMARY, { ...split(githubRepo), number })
    const pr = data.repository?.pullRequest
    if (!pr) throw new Error(`There's no PR #${number} on ${githubRepo}, or this GitHub account can't see it`)
    return { url: pr.url, title: pr.title, author: pr.author?.login ?? GHOST, baseRef: pr.baseRefName, headRef: pr.headRefName, headSha: pr.headRefOid, state: prState(pr.state) }
  }

  /** The PR's description, comments, submitted reviews and every review thread (paged), with your pending review. */
  async conversation(runner: Runner, cwd: string, githubRepo: string, number: number): Promise<PrConversation> {
    const threads: ReviewThread[] = []
    let after: string | null = null
    let first: ConversationData | null = null
    for (let page = 0; page < 20; page++) {
      const data: ConversationData = await this.graphql<ConversationData>(runner, cwd, CONVERSATION, { ...split(githubRepo), number, after })
      const pr = data.repository?.pullRequest
      if (!pr) throw new Error(`There's no PR #${number} on ${githubRepo}, or this GitHub account can't see it`)
      first ??= data
      threads.push(...pr.reviewThreads.nodes.map(toThread))
      if (!pr.reviewThreads.pageInfo.hasNextPage) break
      after = pr.reviewThreads.pageInfo.endCursor
    }
    const data = first as ConversationData
    const pr = data.repository?.pullRequest as NonNullable<NonNullable<ConversationData['repository']>['pullRequest']>
    const viewer = data.viewer.login
    return {
      prId: pr.id,
      number: pr.number,
      url: pr.url,
      title: pr.title,
      author: pr.author?.login ?? GHOST,
      body: pr.body,
      state: prState(pr.state),
      headSha: pr.headRefOid,
      baseRef: pr.baseRefName,
      headRef: pr.headRefName,
      viewer,
      pendingReviewId: pr.pending.nodes.find((review) => review.author?.login === viewer)?.id ?? null,
      threads,
      comments: pr.comments.nodes.map((comment): ConversationComment => ({ id: comment.id, author: comment.author?.login ?? GHOST, body: comment.body, createdAt: comment.createdAt, url: comment.url })),
      // Every submitted review, including ones that only left line comments; the conversation shows the ones with
      // something to say, and Home counts each one's open comments.
      reviews: pr.reviews.nodes
        .filter((review) => review.state !== 'PENDING' && review.submittedAt)
        .map((review): ReviewSubmission => ({ id: review.id, author: review.author?.login ?? GHOST, state: review.state as ReviewSubmission['state'], body: review.body, submittedAt: review.submittedAt as string, url: review.url }))
    }
  }

  async activity(runner: Runner, cwd: string, githubRepo: string, number: number): Promise<PrActivity> {
    type Data = { viewer: { login: string }; repository: { pullRequest: { state: string; headRefOid: string; comments: { nodes: { createdAt: string; author: { login: string } | null }[] }; reviews?: { nodes: { state: string; submittedAt: string | null; author: { login: string } | null }[] }; reviewThreads: { nodes: { comments: { nodes: { createdAt: string; state: string; author: { login: string } | null }[] } }[] } } | null } | null }
    const data = await this.graphql<Data>(runner, cwd, ACTIVITY, { ...split(githubRepo), number })
    const pr = data.repository?.pullRequest
    if (!pr) throw new Error(`There's no PR #${number} on ${githubRepo}, or this GitHub account can't see it`)
    const comments = [
      ...pr.comments.nodes.map((comment) => ({ author: comment.author?.login ?? GHOST, createdAt: comment.createdAt })),
      ...pr.reviewThreads.nodes.flatMap((thread) => thread.comments.nodes.filter((comment) => comment.state !== 'PENDING').map((comment) => ({ author: comment.author?.login ?? GHOST, createdAt: comment.createdAt })))
    ]
    const submitted = (pr.reviews?.nodes ?? [])
      .filter((review) => review.author?.login === data.viewer.login && review.state !== 'PENDING' && review.submittedAt)
      .map((review) => review.submittedAt as string)
      .sort()
    return { state: prState(pr.state), headSha: pr.headRefOid, viewer: data.viewer.login, comments, viewerSubmittedAt: submitted.at(-1) ?? null }
  }

  /** Your pending review on the PR, made if you have none yet. */
  private async pendingReview(runner: Runner, cwd: string, conversation: Pick<PrConversation, 'prId' | 'pendingReviewId'>): Promise<string> {
    if (conversation.pendingReviewId) return conversation.pendingReviewId
    const data = await this.graphql<{ addPullRequestReview: { pullRequestReview: { id: string } } }>(
      runner,
      cwd,
      'mutation($pr: ID!) { addPullRequestReview(input: { pullRequestId: $pr }) { pullRequestReview { id } } }',
      { pr: conversation.prId }
    )
    return data.addPullRequestReview.pullRequestReview.id
  }

  /**
   * A new thread as a draft in your pending review: on a line or range, or on the whole file. Returns the pending
   * review (made if you had none) and the new thread.
   */
  async addThread(runner: Runner, cwd: string, conversation: Pick<PrConversation, 'prId' | 'pendingReviewId'>, thread: NewThread): Promise<{ reviewId: string; threadId: string | null }> {
    const review = await this.pendingReview(runner, cwd, conversation)
    const input: Record<string, unknown> = { pullRequestReviewId: review, path: thread.path, body: thread.body }
    if ('file' in thread) input.subjectType = 'FILE'
    else {
      input.line = thread.line
      input.side = thread.side
      if (thread.startLine !== null && thread.startLine < thread.line) {
        input.startLine = thread.startLine
        input.startSide = thread.side
      }
    }
    const data = await this.graphql<{ addPullRequestReviewThread: { thread: { id: string } | null } | null }>(
      runner,
      cwd,
      'mutation($input: AddPullRequestReviewThreadInput!) { addPullRequestReviewThread(input: $input) { thread { id } } }',
      { input }
    )
    return { reviewId: review, threadId: data?.addPullRequestReviewThread?.thread?.id ?? null }
  }

  /**
   * A reply. With a pending review it joins your drafts, as on GitHub; otherwise it's posted straight away.
   */
  async reply(runner: Runner, cwd: string, conversation: Pick<PrConversation, 'pendingReviewId'>, threadId: string, body: string): Promise<void> {
    const input: Record<string, unknown> = { pullRequestReviewThreadId: threadId, body }
    if (conversation.pendingReviewId) input.pullRequestReviewId = conversation.pendingReviewId
    await this.graphql(runner, cwd, 'mutation($input: AddPullRequestReviewThreadReplyInput!) { addPullRequestReviewThreadReply(input: $input) { comment { id } } }', { input })
  }

  async editComment(runner: Runner, cwd: string, commentId: string, body: string): Promise<void> {
    await this.graphql(runner, cwd, 'mutation($id: ID!, $body: String!) { updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { pullRequestReviewComment { id } } }', { id: commentId, body })
  }

  async deleteComment(runner: Runner, cwd: string, commentId: string): Promise<void> {
    await this.graphql(runner, cwd, 'mutation($id: ID!) { deletePullRequestReviewComment(input: { id: $id }) { pullRequestReview { id } } }', { id: commentId })
  }

  async resolve(runner: Runner, cwd: string, threadId: string, resolved: boolean): Promise<void> {
    const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
    await this.graphql(runner, cwd, `mutation($id: ID!) { ${mutation}(input: { threadId: $id }) { thread { id } } }`, { id: threadId })
  }

  /** Submits your pending review with a summary, or, with no drafts, sends a review of just the summary. */
  async submit(runner: Runner, cwd: string, conversation: Pick<PrConversation, 'prId' | 'pendingReviewId'>, event: ReviewEvent, body: string): Promise<void> {
    if (conversation.pendingReviewId) {
      await this.graphql(runner, cwd, 'mutation($id: ID!, $event: PullRequestReviewEvent!, $body: String) { submitPullRequestReview(input: { pullRequestReviewId: $id, event: $event, body: $body }) { pullRequestReview { id } } }', {
        id: conversation.pendingReviewId,
        event,
        body
      })
      return
    }
    await this.graphql(runner, cwd, 'mutation($pr: ID!, $event: PullRequestReviewEvent!, $body: String) { addPullRequestReview(input: { pullRequestId: $pr, event: $event, body: $body }) { pullRequestReview { id } } }', {
      pr: conversation.prId,
      event,
      body
    })
  }

  /** A comment on the PR's conversation, not tied to a line. Posted straight away. */
  async comment(runner: Runner, cwd: string, conversation: Pick<PrConversation, 'prId'>, body: string): Promise<void> {
    await this.graphql(runner, cwd, 'mutation($id: ID!, $body: String!) { addComment(input: { subjectId: $id, body: $body }) { commentEdge { node { id } } } }', { id: conversation.prId, body })
  }
}
