/**
 * Lays out a commit graph in lanes, newest commit first, so the renderer only has to draw. Pages of commits
 * carry on from the lanes the last page left open.
 */

export interface GraphCommit {
  sha: string
  parents: string[]
}

/** A line within one row, between lane columns: from the row's top or its dot, to its dot or its bottom. */
export interface GraphSegment {
  from: number
  fromY: 'top' | 'mid'
  to: number
  toY: 'mid' | 'bottom'
  /** The lane whose colour the line takes. */
  lane: number
}

export interface GraphRow {
  sha: string
  /** The column of the commit's dot. */
  column: number
  segments: GraphSegment[]
  /** Columns in use across the row, for its width. */
  width: number
}

/** The commit each column is waiting for, after the last row laid out; null for a free column. */
export type Lanes = (string | null)[]

export function layoutGraph(commits: GraphCommit[], start: Lanes = []): { rows: GraphRow[]; lanes: Lanes } {
  let lanes = [...start]
  const rows: GraphRow[] = []
  for (const commit of commits) {
    const before = lanes
    let column = before.indexOf(commit.sha)
    if (column === -1) {
      column = before.indexOf(null)
      if (column === -1) column = before.length
    }
    // Every lane that was waiting for this commit ends at its dot.
    const after: Lanes = before.map((sha) => (sha === commit.sha ? null : sha))
    while (after.length <= column) after.push(null)
    const [first, ...others] = commit.parents
    if (first !== undefined && !after.includes(first)) after[column] = first
    for (const parent of others) {
      if (after.includes(parent)) continue
      const free = after.indexOf(null)
      if (free === -1) after.push(parent)
      else after[free] = parent
    }
    while (after.length > 0 && after.at(-1) === null) after.pop()

    const segments: GraphSegment[] = []
    before.forEach((sha, index) => {
      if (sha === null) return
      if (sha === commit.sha) segments.push({ from: index, fromY: 'top', to: column, toY: 'mid', lane: index })
      else segments.push({ from: index, fromY: 'top', to: after.indexOf(sha), toY: 'bottom', lane: index })
    })
    for (const parent of commit.parents) {
      const to = after.indexOf(parent)
      if (to !== -1) segments.push({ from: column, fromY: 'mid', to, toY: 'bottom', lane: to === column ? column : to })
    }
    rows.push({ sha: commit.sha, column, segments, width: Math.max(before.length, after.length, column + 1) })
    lanes = after
  }
  return { rows, lanes }
}
