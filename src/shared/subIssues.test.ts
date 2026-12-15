import { describe, expect, it } from 'vitest'
import { groupByParent, parentMatches, slicesDone } from './subIssues'
import type { TicketParent } from './tickets'

const feature: TicketParent = { id: 'p1', key: 'OATH-1', title: 'Guild invites', url: 'https://linear.app/x/OATH-1', mine: true }
const other: TicketParent = { id: 'p2', key: 'OATH-9', title: 'Quests', url: 'https://linear.app/x/OATH-9', mine: false }

describe('groupByParent', () => {
  it('puts sub-issues of one parent together where the first one sits, keeping other cards in place', () => {
    const items = [
      { key: 'OATH-2', parent: feature },
      { key: 'OATH-5', parent: null },
      { key: 'OATH-3', parent: other },
      { key: 'OATH-4', parent: feature }
    ]
    const groups = groupByParent(items, (item) => item.parent)
    expect(groups.map((group) => [group.parent?.key ?? null, group.items.map((item) => item.key)])).toEqual([
      ['OATH-1', ['OATH-2', 'OATH-4']],
      [null, ['OATH-5']],
      ['OATH-9', ['OATH-3']]
    ])
  })

  it('leaves a column with no sub-issues as it was', () => {
    const groups = groupByParent([{ key: 'A-1' }, { key: 'A-2' }], () => undefined)
    expect(groups).toEqual([
      { parent: null, items: [{ key: 'A-1' }] },
      { parent: null, items: [{ key: 'A-2' }] }
    ])
  })
})

describe('slicesDone', () => {
  const card = (stage: string, parent: TicketParent | null) => ({ ticket: { stage, linear: { parent } } })

  it('is true only when every ticket under the parent is done', () => {
    expect(slicesDone([card('done', feature), card('done', feature), card('build', other)], 'p1')).toBe(true)
    expect(slicesDone([card('done', feature), card('review', feature)], 'p1')).toBe(false)
    expect(slicesDone([card('done', other)], 'p1')).toBe(false)
  })
})

describe('parentMatches', () => {
  it("matches the parent's key or title", () => {
    expect(parentMatches(feature, 'oath-1')).toBe(true)
    expect(parentMatches(feature, 'invites')).toBe(true)
    expect(parentMatches(feature, 'quests')).toBe(false)
    expect(parentMatches(null, 'oath')).toBe(false)
  })
})
