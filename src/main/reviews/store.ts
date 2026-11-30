import type { Review, ReviewState } from '@shared/reviews'
import type { Db } from '../db'

interface ReviewRow {
  id: number
  project_id: number
  repo_id: number
  repo: string
  kind: 'pr' | 'branch'
  pr_number: number | null
  pr_url: string | null
  title: string
  author: string | null
  base_ref: string
  head_ref: string
  head_sha: string
  remote_head_sha: string | null
  state: ReviewState
  created_at: string
}

function toReview(row: ReviewRow): Review {
  return {
    id: row.id,
    projectId: row.project_id,
    repoId: row.repo_id,
    repo: row.repo,
    kind: row.kind,
    prNumber: row.pr_number,
    prUrl: row.pr_url,
    title: row.title,
    author: row.author,
    baseRef: row.base_ref,
    headRef: row.head_ref,
    headSha: row.head_sha,
    remoteHeadSha: row.remote_head_sha,
    state: row.state,
    createdAt: row.created_at
  }
}

const SELECT = 'SELECT v.*, r.name AS repo FROM reviews v JOIN repos r ON r.id = v.repo_id'

export type NewReview = Omit<Review, 'id' | 'repo' | 'state' | 'createdAt' | 'remoteHeadSha'>

/** The PRs and branches being reviewed, and when each diff's comments were last opened. */
export class ReviewStore {
  constructor(private readonly db: Db) {}

  get(id: number): Review {
    const row = this.db.prepare(`${SELECT} WHERE v.id = ?`).get(id) as ReviewRow | undefined
    if (!row) throw new Error(`No review ${id}`)
    return toReview(row)
  }

  /** The project's reviews, removed ones left out, newest first. */
  list(projectId: number): Review[] {
    return (this.db.prepare(`${SELECT} WHERE v.project_id = ? AND v.state <> 'removed' ORDER BY v.id DESC`).all(projectId) as ReviewRow[]).map(toReview)
  }

  /** The review of a PR or branch that's still in Eregion, if there is one. */
  findActive(repoId: number, target: { prNumber: number } | { branch: string }): Review | null {
    const row = ('prNumber' in target
      ? this.db.prepare(`${SELECT} WHERE v.repo_id = ? AND v.kind = 'pr' AND v.pr_number = ? AND v.state <> 'removed'`).get(repoId, target.prNumber)
      : this.db.prepare(`${SELECT} WHERE v.repo_id = ? AND v.kind = 'branch' AND v.head_ref = ? AND v.state <> 'removed'`).get(repoId, target.branch)) as ReviewRow | undefined
    return row ? toReview(row) : null
  }

  create(review: NewReview): Review {
    const result = this.db
      .prepare(
        `INSERT INTO reviews (project_id, repo_id, kind, pr_number, pr_url, title, author, base_ref, head_ref, head_sha, remote_head_sha)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(review.projectId, review.repoId, review.kind, review.prNumber, review.prUrl, review.title, review.author, review.baseRef, review.headRef, review.headSha, review.headSha)
    return this.get(Number(result.lastInsertRowid))
  }

  update(id: number, changes: Partial<Pick<Review, 'title' | 'author' | 'baseRef' | 'headSha' | 'remoteHeadSha' | 'state'>>): Review {
    const columns: Record<string, string> = { title: 'title', author: 'author', baseRef: 'base_ref', headSha: 'head_sha', remoteHeadSha: 'remote_head_sha', state: 'state' }
    const entries = Object.entries(changes).filter(([key]) => key in columns)
    if (entries.length > 0) {
      this.db.prepare(`UPDATE reviews SET ${entries.map(([key]) => `${columns[key]} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, value]) => value as string | null), id)
    }
    return this.get(id)
  }

  /** When a diff's comments were last opened, before now; and records now. */
  seen(subject: string): string | null {
    const row = this.db.prepare('SELECT seen_at FROM diff_seen WHERE subject = ?').get(subject) as { seen_at: string } | undefined
    return row?.seen_at ?? null
  }

  markSeen(subject: string, at = new Date().toISOString()): void {
    this.db.prepare('INSERT INTO diff_seen (subject, seen_at) VALUES (?, ?) ON CONFLICT (subject) DO UPDATE SET seen_at = excluded.seen_at').run(subject, at)
  }
}
