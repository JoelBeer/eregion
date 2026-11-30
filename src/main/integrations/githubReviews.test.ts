import { describe, expect, it } from 'vitest'
import type { ExecOptions, ExecResult, Runner } from '../runner/types'
import { GitHubReviews } from './githubReviews'

/** A runner that answers `gh api graphql` from the query's text, recording each request. */
function fakeGh(answer: (request: { query: string; variables: Record<string, unknown> }, argv: string[]) => unknown): { runner: Runner; requests: { query: string; variables: Record<string, unknown> }[]; calls: string[][] } {
  const requests: { query: string; variables: Record<string, unknown> }[] = []
  const calls: string[][] = []
  const runner = {
    exec: async (argv: string[], options?: ExecOptions): Promise<ExecResult> => {
      calls.push(argv)
      const request = options?.input ? (JSON.parse(options.input) as { query: string; variables: Record<string, unknown> }) : { query: '', variables: {} }
      if (options?.input) requests.push(request)
      return { code: 0, stdout: JSON.stringify(answer(request, argv)), stderr: '' }
    }
  } as unknown as Runner
  return { runner, requests, calls }
}

const thread = (id: string, extra: object = {}) => ({
  id,
  isResolved: false,
  isOutdated: false,
  path: 'app/User.php',
  line: 12,
  startLine: null,
  originalLine: 12,
  diffSide: 'RIGHT',
  subjectType: 'LINE',
  viewerCanReply: true,
  viewerCanResolve: true,
  viewerCanUnresolve: false,
  comments: { nodes: [{ id: `${id}-c1`, body: 'Why?', createdAt: '2026-11-30T10:00:00Z', url: 'https://github.com/o/r/pull/7#c1', state: 'SUBMITTED', diffHunk: '@@ -1 +1 @@', viewerDidAuthor: false, author: { login: 'sam' } }] },
  ...extra
})

const pr = (threads: object[], page: { hasNextPage: boolean; endCursor: string | null }, pending: object[] = []) => ({
  data: {
    viewer: { login: 'joel' },
    repository: {
      pullRequest: {
        id: 'PR_1',
        number: 7,
        url: 'https://github.com/o/r/pull/7',
        title: 'Invoices',
        body: 'Adds invoices.',
        state: 'OPEN',
        headRefOid: 'abc',
        baseRefName: 'main',
        headRefName: 'invoices',
        author: { login: 'sam' },
        pending: { nodes: pending },
        reviews: {
          nodes: [
            { id: 'R1', state: 'COMMENTED', body: '', submittedAt: '2026-11-30T10:00:00Z', url: 'u', author: { login: 'sam' } },
            { id: 'R2', state: 'APPROVED', body: '', submittedAt: '2026-11-30T11:00:00Z', url: 'u', author: { login: 'kim' } },
            { id: 'R3', state: 'PENDING', body: '', submittedAt: null, url: 'u', author: { login: 'joel' } }
          ]
        },
        comments: { nodes: [{ id: 'IC1', body: 'Looks big', createdAt: '2026-11-30T09:00:00Z', url: 'u', author: null }] },
        reviewThreads: { pageInfo: page, nodes: threads }
      }
    }
  }
})

describe('GitHubReviews', () => {
  it('reads every page of threads, your pending review and the submitted reviews worth showing', async () => {
    const { runner, requests, calls } = fakeGh((request) =>
      request.variables.after === null
        ? pr([thread('T1')], { hasNextPage: true, endCursor: 'next' }, [{ id: 'PRR_other', author: { login: 'kim' } }, { id: 'PRR_mine', author: { login: 'joel' } }])
        : pr([thread('T2', { isOutdated: true, line: null, diffSide: 'LEFT', comments: { nodes: [{ id: 'd', body: 'Draft', createdAt: '2026-11-30T12:00:00Z', url: 'u', state: 'PENDING', diffHunk: null, viewerDidAuthor: true, author: { login: 'joel' } }] } })], { hasNextPage: false, endCursor: null })
    )
    const conversation = await new GitHubReviews().conversation(runner, '/repo', 'o/r', 7)
    expect(calls[0]).toEqual(['gh', 'api', 'graphql', '--input', '-'])
    expect(requests.map((request) => request.variables)).toEqual([
      { owner: 'o', name: 'r', number: 7, after: null },
      { owner: 'o', name: 'r', number: 7, after: 'next' }
    ])
    expect(conversation).toMatchObject({ prId: 'PR_1', viewer: 'joel', pendingReviewId: 'PRR_mine', author: 'sam', state: 'open', headSha: 'abc' })
    expect(conversation.threads.map((item) => [item.id, item.side, item.outdated, item.line])).toEqual([
      ['T1', 'RIGHT', false, 12],
      ['T2', 'LEFT', true, null]
    ])
    expect(conversation.threads[1].comments[0]).toMatchObject({ pending: true, mine: true, author: 'joel' })
    expect(conversation.comments[0].author).toBe('ghost')
    expect(conversation.reviews.map((review) => review.id)).toEqual(['R1', 'R2'])
  })

  it('starts a pending review for the first draft, then adds the thread to it', async () => {
    const { runner, requests } = fakeGh((request) => (request.query.includes('addPullRequestReview(') ? { data: { addPullRequestReview: { pullRequestReview: { id: 'PRR_new' } } } } : { data: { addPullRequestReviewThread: { thread: { id: 'T' } } } }))
    const github = new GitHubReviews()
    await github.addThread(runner, '/repo', { prId: 'PR_1', pendingReviewId: null }, { path: 'a.php', body: 'Rename this', line: 9, startLine: 7, side: 'RIGHT' })
    expect(requests[0].variables).toEqual({ pr: 'PR_1' })
    expect(requests[1].variables).toEqual({ input: { pullRequestReviewId: 'PRR_new', path: 'a.php', body: 'Rename this', line: 9, side: 'RIGHT', startLine: 7, startSide: 'RIGHT' } })

    requests.length = 0
    await github.addThread(runner, '/repo', { prId: 'PR_1', pendingReviewId: 'PRR_mine' }, { path: 'a.php', body: 'Whole file', file: true })
    expect(requests).toHaveLength(1)
    expect(requests[0].variables).toEqual({ input: { pullRequestReviewId: 'PRR_mine', path: 'a.php', body: 'Whole file', subjectType: 'FILE' } })
  })

  it('puts replies in your pending review when you have one, and submits it or a review of just the summary', async () => {
    const { runner, requests } = fakeGh(() => ({ data: {} }))
    const github = new GitHubReviews()
    await github.reply(runner, '/repo', { pendingReviewId: null }, 'T1', 'Done')
    await github.reply(runner, '/repo', { pendingReviewId: 'PRR_mine' }, 'T1', 'Done')
    expect(requests.map((request) => request.variables.input)).toEqual([
      { pullRequestReviewThreadId: 'T1', body: 'Done' },
      { pullRequestReviewThreadId: 'T1', body: 'Done', pullRequestReviewId: 'PRR_mine' }
    ])
    requests.length = 0
    await github.submit(runner, '/repo', { prId: 'PR_1', pendingReviewId: 'PRR_mine' }, 'APPROVE', 'Nice')
    await github.submit(runner, '/repo', { prId: 'PR_1', pendingReviewId: null }, 'REQUEST_CHANGES', 'Tests, please')
    expect(requests[0].query).toContain('submitPullRequestReview')
    expect(requests[0].variables).toEqual({ id: 'PRR_mine', event: 'APPROVE', body: 'Nice' })
    expect(requests[1].query).toContain('addPullRequestReview(')
    expect(requests[1].variables).toEqual({ pr: 'PR_1', event: 'REQUEST_CHANGES', body: 'Tests, please' })
  })

  it("says what GitHub said when a mutation fails, even though gh printed JSON", async () => {
    const runner = {
      exec: async (): Promise<ExecResult> => ({ code: 1, stdout: JSON.stringify({ data: { resolveReviewThread: null }, errors: [{ message: 'Resource not accessible by integration' }] }), stderr: 'gh: Resource not accessible' })
    } as unknown as Runner
    await expect(new GitHubReviews().resolve(runner, '/repo', 'T1', true)).rejects.toThrow('Resource not accessible by integration')
  })

  it('searches the project repos for PRs waiting for your review', async () => {
    const { runner, calls } = fakeGh(() => [{ number: 3, title: 'Fix', url: 'https://github.com/o/r/pull/3', repository: { nameWithOwner: 'o/r' }, author: { login: 'sam' }, updatedAt: '2026-11-30T10:00:00Z', isDraft: false }])
    expect(await new GitHubReviews().requested(runner, '/repo', ['o/r', 'o/web'])).toEqual([{ githubRepo: 'o/r', number: 3, url: 'https://github.com/o/r/pull/3', title: 'Fix', author: 'sam', updatedAt: '2026-11-30T10:00:00Z', draft: false }])
    expect(calls[0]).toEqual(['gh', 'search', 'prs', '--review-requested=@me', '--state=open', '--limit', '100', '--json', 'number,title,url,repository,author,updatedAt,isDraft', '--repo', 'o/r', '--repo', 'o/web'])
    expect(await new GitHubReviews().requested(runner, '/repo', [])).toEqual([])
  })
})
