import { describe, expect, it } from 'vitest'
import { TAG_COLOURS } from '@shared/tags'
import { openDatabase } from '../db'
import { TagFamilyStore } from './tagFamilies'

function setup(): { store: TagFamilyStore; projectId: number; otherId: number; repoId: number } {
  const db = openDatabase(':memory:')
  const projectId = Number(db.prepare("INSERT INTO projects (name, initials, color) VALUES ('P', 'P', '#000')").run().lastInsertRowid)
  const otherId = Number(db.prepare("INSERT INTO projects (name, initials, color) VALUES ('Q', 'Q', '#000')").run().lastInsertRowid)
  const repoId = Number(db.prepare("INSERT INTO repos (project_id, name, path, runtime) VALUES (?, 'api', '/api', 'native')").run(projectId).lastInsertRowid)
  return { store: new TagFamilyStore(db), projectId, otherId, repoId }
}

describe('TagFamilyStore', () => {
  it('gives a family a colour once and keeps it, whichever repo sees it next', () => {
    const { store, projectId } = setup()
    store.ensure(projectId, [{ family: 'v…', oldest: 10 }])
    // A second repo of the project, whose p… tags are older than its v… tags.
    const families = store.ensure(projectId, [
      { family: 'p…', oldest: 1 },
      { family: 'v…', oldest: 5 }
    ])
    expect(families).toEqual([
      { family: 'v…', colour: TAG_COLOURS[0], chosen: false },
      { family: 'p…', colour: TAG_COLOURS[1], chosen: false }
    ])
  })

  it('keeps projects apart', () => {
    const { store, projectId, otherId } = setup()
    store.ensure(projectId, [{ family: 'p…', oldest: 1 }])
    expect(store.ensure(otherId, [{ family: 'v…', oldest: 1 }])).toEqual([{ family: 'v…', colour: TAG_COLOURS[0], chosen: false }])
  })

  it('keeps a chosen colour, and frees the old one for new families', () => {
    const { store, projectId } = setup()
    store.ensure(projectId, [{ family: 'v…', oldest: 1 }])
    store.setColour(projectId, 'v…', 'lilac')
    const families = store.ensure(projectId, [
      { family: 'v…', oldest: 1 },
      { family: 'p…', oldest: 2 }
    ])
    expect(families).toContainEqual({ family: 'v…', colour: 'lilac', chosen: true })
    expect(families).toContainEqual({ family: 'p…', colour: TAG_COLOURS[0], chosen: false })
  })

  it('refuses a colour that is not one of the eight', () => {
    const { store, projectId } = setup()
    expect(() => store.setColour(projectId, 'v…', 'red' as never)).toThrow("isn't one of the tag colours")
  })

  it("keeps a repo's release family", () => {
    const { store, repoId } = setup()
    expect(store.releaseFamily(repoId)).toBeNull()
    store.setReleaseFamily(repoId, 'p…')
    expect(store.releaseFamily(repoId)).toBe('p…')
    store.setReleaseFamily(repoId, null)
    expect(store.releaseFamily(repoId)).toBeNull()
  })
})
