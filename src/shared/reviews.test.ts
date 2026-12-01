import { describe, expect, it } from 'vitest'
import { draftCount, hunkLines, isNewComment, openPrComments, parsePrLink, prCommentOutcomes, prCommentsNote, reviewDone, reviewSlug, threadPlacement, waitingRows, type ReviewRequest, type ReviewSummary } from './reviews'

describe('parsePrLink', () => {
  it('reads owner/name and number from PR links', () => {
    expect(parsePrLink('https://github.com/perchpeek/api/pull/321')).toEqual({ githubRepo: 'perchpeek/api', number: 321 })
    expect(parsePrLink('  github.com/perchpeek/web-app/pull/12/files#diff-1 ')).toEqual({ githubRepo: 'perchpeek/web-app', number: 12 })
    expect(parsePrLink('https://github.com/perchpeek/api/issues/3')).toBeNull()
    expect(parsePrLink('https://notgithub.com/a/b/pull/1')).toBeNull()
  })
})

describe('reviewSlug', () => {
  it('names a PR by number and a branch by its name', () => {
    expect(reviewSlug('api', { prNumber: 7 })).toBe('api-pr-7')
    expect(reviewSlug('api', { branch: 'feature/PP-12_Invoices' })).toBe('api-feature-pp-12-invoices')
  })
})

// Old file: a b c d e f g; new file: a B c d x e f g (b changed to B, x added after d).
const patch = ['diff --git a/f.txt b/f.txt', '--- a/f.txt', '+++ b/f.txt', '@@ -1,4 +1,4 @@', ' a', '-b', '+B', ' c', ' d', '@@ -5,2 +5,3 @@', '+x', ' e', ' f', '\\ No newline at end of file'].join('\n')

describe('hunkLines', () => {
  it('lists the new lines the diff shows and puts each old line under a new one', () => {
    const lines = hunkLines(patch)
    expect([...lines.right]).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect([...lines.left]).toEqual([
      [1, 1],
      [2, 1],
      [3, 3],
      [4, 4],
      [5, 6],
      [6, 7]
    ])
  })
})

describe('threadPlacement', () => {
  const lines = hunkLines(patch)
  const thread = (line: number | null, side: 'LEFT' | 'RIGHT' = 'RIGHT', extra: Partial<{ outdated: boolean; subject: 'line' | 'file' }> = {}) => ({ line, side, subject: 'line' as const, outdated: false, ...extra })

  it('draws a thread under its new line, or a removed line under the new line before it', () => {
    expect(threadPlacement(thread(2), lines)).toEqual({ after: 2, note: null })
    expect(threadPlacement(thread(2, 'LEFT'), lines)).toEqual({ after: 1, note: 'On removed line 2' })
  })

  it("lists threads it can't draw: outdated, on a file, or on lines the diff doesn't show", () => {
    expect(threadPlacement(thread(2, 'RIGHT', { outdated: true }), lines)).toBeNull()
    expect(threadPlacement(thread(null, 'RIGHT', { subject: 'file' }), lines)).toBeNull()
    expect(threadPlacement(thread(40), lines)).toBeNull()
  })

  it('draws old-side threads at their own line when a deleted file is shown whole', () => {
    expect(threadPlacement(thread(3, 'LEFT'), lines, 'deleted')).toEqual({ after: 3, note: null })
    expect(threadPlacement(thread(3, 'RIGHT'), lines, 'deleted')).toBeNull()
  })
})

describe('isNewComment', () => {
  it("is new when someone else wrote it after you last looked, and you'd looked before", () => {
    const comment = { createdAt: '2026-11-30T10:00:00Z', author: 'sam', pending: false }
    expect(isNewComment(comment, 'joel', '2026-11-30T09:00:00Z')).toBe(true)
    expect(isNewComment(comment, 'joel', '2026-11-30T11:00:00Z')).toBe(false)
    expect(isNewComment(comment, 'sam', '2026-11-30T09:00:00Z')).toBe(false)
    expect(isNewComment(comment, 'joel', null)).toBe(false)
    expect(isNewComment({ ...comment, pending: true }, 'joel', '2026-11-30T09:00:00Z')).toBe(false)
  })
})

describe('draftCount', () => {
  it('counts your pending comments across threads', () => {
    const comment = (pending: boolean) => ({ pending })
    expect(draftCount({ threads: [{ comments: [comment(true), comment(false)] }, { comments: [comment(true)] }] } as never)).toBe(2)
  })
})

describe('PR comments for Build', () => {
  const conversation = {
    number: 42,
    url: 'https://github.com/o/api/pull/42',
    viewer: 'joel',
    threads: [
      { id: 'T1', path: 'app/A.php', line: 12, originalLine: 12, resolved: false, outdated: false, reviewId: 'R1', comments: [{ author: 'max', body: 'Rename this', createdAt: '2026-11-30T10:00:00Z', diffHunk: '@@ -1 +1 @@\n-a\n+b' }, { author: 'joel', body: 'Which name?', createdAt: '2026-11-30T11:00:00Z', diffHunk: null }] },
      { id: 'T2', path: 'app/B.php', line: null, originalLine: 4, resolved: true, outdated: false, reviewId: 'R1', comments: [{ author: 'max', body: 'Done?', createdAt: '2026-11-30T10:00:00Z', diffHunk: null }] }
    ],
    comments: [
      { id: 'IC1', author: 'kim', body: 'Add a test', createdAt: '2026-11-30T12:00:00Z', url: 'u' },
      { id: 'IC2', author: 'joel', body: 'Mine', createdAt: '2026-11-30T12:00:00Z', url: 'u' }
    ]
  } as never

  it("lists unresolved inline threads, marking ones already sent, and leaves out the PR's conversation comments", () => {
    const items = openPrComments('api', conversation, new Set(), new Set(['T1']))
    expect(items.map((item) => [item.kind, item.id, item.path, item.line, item.sent])).toEqual([['thread', 'T1', 'app/A.php', 12, true]])
    expect(items[0].replies).toEqual([{ author: 'joel', body: 'Which name?' }])
    expect(openPrComments('api', conversation, new Set(['T1']), new Set())).toEqual([])
  })

  it("writes Build's note with each comment's label, place, code and thread, and reads Build's answers back", () => {
    const items = openPrComments('api', conversation, new Set(), new Set()).map((item, index) => ({ ...item, label: `C${index + 1}` }))
    const note = prCommentsNote(items, 'Keep it small.')
    expect(note.startsWith('Keep it small.\n\n## PR comments to address')).toBe(true)
    expect(note).not.toContain('kim')
    expect(note).toContain('### C1 · api #42 · app/A.php:12\n```diff\n@@ -1 +1 @@\n-a\n+b\n```\n> max: Rename this\n> joel: Which name?')
    const outcomes = prCommentOutcomes('# Build notes\n\n## PR comments\n- C1: addressed\n- c2: Not changed: the name is used by the API clients\n\n## Blocked\nNone\n', ['C1', 'C2', 'C3'])
    expect([...outcomes]).toEqual([
      ['C1', { outcome: 'addressed', note: null }],
      ['C2', { outcome: 'explained', note: 'the name is used by the API clients' }],
      ['C3', { outcome: 'addressed', note: null }]
    ])
  })
})

describe('waitingRows', () => {
  const summary = (id: number, changes: Partial<ReviewSummary> = {}): ReviewSummary => ({
    id,
    projectId: 1,
    repoId: 1,
    repo: 'app',
    kind: 'pr',
    prNumber: id,
    prUrl: `https://github.com/o/app/pull/${id}`,
    title: `PR ${id}`,
    author: 'sam',
    baseRef: 'main',
    headRef: `feature-${id}`,
    headSha: 'a',
    remoteHeadSha: 'a',
    state: 'open',
    createdAt: '2026-12-01 09:00:00',
    newCommits: 0,
    newComments: 0,
    checkError: null,
    submittedAt: null,
    agentReview: null,
    ...changes
  })
  const request = (number: number, reviewId: number | null): ReviewRequest => ({ githubRepo: 'o/app', repo: 'app', number, url: `https://github.com/o/app/pull/${number}`, title: `PR ${number}`, author: 'sam', updatedAt: '2026-12-01T09:00:00Z', draft: false, reviewId })

  it('lists requested PRs with their reviews, then open reviews you started yourself, leaving out finished ones', () => {
    const rows = waitingRows(
      [request(1, 1), request(2, null)],
      [
        summary(1),
        summary(3, { kind: 'branch', prNumber: null, prUrl: null }),
        summary(4, { submittedAt: '2026-12-01T10:00:00Z' }),
        summary(5, { state: 'merged' }),
        summary(6, { submittedAt: '2026-11-30T10:00:00Z' })
      ]
    )
    expect(rows.map((row) => [row.request?.number ?? null, row.review?.id ?? null])).toEqual([
      [1, 1],
      [2, null],
      [null, 3],
      [null, 6]
    ])
  })

  it('counts a review as done once you submit on GitHub after starting it here', () => {
    expect(reviewDone({ createdAt: '2026-12-01 09:00:00', submittedAt: null })).toBe(false)
    expect(reviewDone({ createdAt: '2026-12-01 09:00:00', submittedAt: '2026-12-01T09:00:00Z' })).toBe(true)
    expect(reviewDone({ createdAt: '2026-12-01 09:00:00', submittedAt: '2026-12-01T08:59:59Z' })).toBe(false)
  })
})
