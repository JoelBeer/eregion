import type { Db } from './db'

/** A PR comment sent to Build, and what came of it. */
export interface FeedbackRow {
  id: number
  ticketId: number
  repoId: number
  kind: 'thread' | 'comment'
  githubId: string
  /** Its label in Build's note: C1, C2… */
  label: string
  loop: number
  sentAt: string
  sentHeadSha: string | null
  outcome: 'addressed' | 'explained' | null
  note: string | null
  addressedSha: string | null
  replyUrl: string | null
}

interface Row {
  id: number
  ticket_id: number
  repo_id: number
  kind: 'thread' | 'comment'
  github_id: string
  label: string
  loop: number
  sent_at: string
  sent_head_sha: string | null
  outcome: 'addressed' | 'explained' | null
  note: string | null
  addressed_sha: string | null
  reply_url: string | null
}

const toFeedback = (row: Row): FeedbackRow => ({
  id: row.id,
  ticketId: row.ticket_id,
  repoId: row.repo_id,
  kind: row.kind,
  githubId: row.github_id,
  label: row.label,
  loop: row.loop,
  sentAt: row.sent_at,
  sentHeadSha: row.sent_head_sha,
  outcome: row.outcome,
  note: row.note,
  addressedSha: row.addressed_sha,
  replyUrl: row.reply_url
})

/**
 * What GitHub doesn't keep for you: the inline review comments sent back to Build (and whether the fix was pushed),
 * and the Home rows you've cleared yourself (`review:<id>`, an approval opened or dismissed).
 */
export class FeedbackStore {
  constructor(private readonly db: Db) {}

  mark(key: string): void {
    this.db.prepare("INSERT INTO inbox_marks (key) VALUES (?) ON CONFLICT (key) DO UPDATE SET marked_at = datetime('now')").run(key)
  }

  marks(): Set<string> {
    return new Set((this.db.prepare('SELECT key FROM inbox_marks').all() as { key: string }[]).map((row) => row.key))
  }

  record(rows: Omit<FeedbackRow, 'id' | 'sentAt' | 'outcome' | 'note' | 'addressedSha' | 'replyUrl'>[]): void {
    const insert = this.db.prepare('INSERT INTO pr_feedback (ticket_id, repo_id, kind, github_id, label, loop, sent_head_sha) VALUES (?, ?, ?, ?, ?, ?, ?)')
    this.db.transaction(() => {
      for (const row of rows) insert.run(row.ticketId, row.repoId, row.kind, row.githubId, row.label, row.loop, row.sentHeadSha)
    })()
  }

  forTicket(ticketId: number): FeedbackRow[] {
    return (this.db.prepare('SELECT * FROM pr_feedback WHERE ticket_id = ? ORDER BY id').all(ticketId) as Row[]).map(toFeedback)
  }

  /** Sent and not yet dealt with: waiting for Build's fix to be pushed. */
  pending(ticketId: number): FeedbackRow[] {
    return this.forTicket(ticketId).filter((row) => row.outcome === null)
  }

  /** Threads and comments Build dealt with for a ticket: GitHub id → the commit that did it. */
  addressed(ticketId: number): Record<string, string> {
    return Object.fromEntries(this.forTicket(ticketId).filter((row) => row.addressedSha).map((row) => [row.githubId, row.addressedSha as string]))
  }

  settle(id: number, outcome: 'addressed' | 'explained', note: string | null, sha: string, replyUrl: string | null): void {
    this.db.prepare('UPDATE pr_feedback SET outcome = ?, note = ?, addressed_sha = ?, reply_url = ? WHERE id = ?').run(outcome, note, sha, replyUrl, id)
  }
}
