import type { TagFamily } from '@shared/git'
import type { Palette } from '@shared/robot'
import { assignColours, TAG_COLOURS, type SeenFamily } from '@shared/tags'
import type { Db } from '../db'

interface FamilyRow {
  family: string
  colour: Palette
  chosen: number
}

/**
 * Each project's tag families and their colours. A family gets its colour the first time any of the project's
 * repos is read with a tag of it, and keeps it; you can change it, and that choice is kept too.
 */
export class TagFamilyStore {
  constructor(private readonly db: Db) {}

  list(projectId: number): TagFamily[] {
    return (this.db.prepare('SELECT family, colour, chosen FROM tag_families WHERE project_id = ? ORDER BY rowid').all(projectId) as FamilyRow[]).map(
      (row) => ({ family: row.family, colour: row.colour, chosen: row.chosen === 1 })
    )
  }

  /** Colours any of these families the project hasn't seen, and returns every family the project has. */
  ensure(projectId: number, seen: SeenFamily[]): TagFamily[] {
    const known = this.list(projectId)
    const fresh = assignColours(new Map(known.map((family) => [family.family, family.colour])), seen)
    if (fresh.size > 0) {
      const insert = this.db.prepare('INSERT OR IGNORE INTO tag_families (project_id, family, colour) VALUES (?, ?, ?)')
      this.db.transaction(() => {
        for (const [family, colour] of fresh) insert.run(projectId, family, colour)
      })()
      return this.list(projectId)
    }
    return known
  }

  setColour(projectId: number, family: string, colour: Palette): void {
    if (!TAG_COLOURS.includes(colour)) throw new Error(`"${colour}" isn't one of the tag colours`)
    this.db
      .prepare(
        `INSERT INTO tag_families (project_id, family, colour, chosen) VALUES (?, ?, ?, 1)
         ON CONFLICT (project_id, family) DO UPDATE SET colour = excluded.colour, chosen = 1`
      )
      .run(projectId, family, colour)
  }

  releaseFamily(repoId: number): string | null {
    const row = this.db.prepare('SELECT release_family FROM repos WHERE id = ?').get(repoId) as { release_family: string | null } | undefined
    return row?.release_family ?? null
  }

  /** Null goes back to the family with the most tags. */
  setReleaseFamily(repoId: number, family: string | null): void {
    this.db.prepare('UPDATE repos SET release_family = ? WHERE id = ?').run(family, repoId)
  }
}
