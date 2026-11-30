import { describe, expect, it } from 'vitest'
import { draftCount, hunkLines, isNewComment, parsePrLink, reviewSlug, threadPlacement } from './reviews'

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
