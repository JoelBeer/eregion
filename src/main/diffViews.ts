import type { Db } from './db'

/** The blob you marked viewed for each file of a diff, by `<repo>/<path>`. */
export function viewedBlobs(db: Db, subject: string): Map<string, string> {
  const rows = db.prepare('SELECT repo, path, blob FROM diff_views WHERE subject = ?').all(subject) as { repo: string; path: string; blob: string }[]
  return new Map(rows.map((row) => [`${row.repo}/${row.path}`, row.blob]))
}

/** Marks a file viewed as it is at `blob`, or clears the mark. */
export function setViewed(db: Db, subject: string, repo: string, path: string, blob: string, viewed: boolean): void {
  if (viewed) {
    db.prepare(
      `INSERT INTO diff_views (subject, repo, path, blob) VALUES (?, ?, ?, ?)
       ON CONFLICT (subject, repo, path) DO UPDATE SET blob = excluded.blob, viewed_at = datetime('now')`
    ).run(subject, repo, path, blob)
  } else {
    db.prepare('DELETE FROM diff_views WHERE subject = ? AND repo = ? AND path = ?').run(subject, repo, path)
  }
}
