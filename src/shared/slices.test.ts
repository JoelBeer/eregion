import { describe, expect, it } from 'vitest'
import { canSplit, parseSlices } from './slices'

describe('parseSlices', () => {
  it('reads the slices and whether splitting is recommended', () => {
    const parsed = parseSlices(JSON.stringify({ recommended: true, slices: [{ title: 'Invite links', description: 'Make links', plan: '## Steps\n1. Add table' }, { title: 'Accept invites', plan: 'Wire it up' }] }))
    expect(parsed.problems).toEqual([])
    expect(parsed.recommended).toBe(true)
    expect(parsed.slices.map((slice) => slice.title)).toEqual(['Invite links', 'Accept invites'])
    expect(parsed.slices[1].description).toBe('')
  })

  it('says what is wrong', () => {
    expect(parseSlices('nope').problems[0]).toContain("isn't valid JSON")
    expect(parseSlices('{}').problems).toEqual(['slices.json needs a "slices" list'])
    expect(parseSlices(JSON.stringify({ slices: [{ title: 'Only one' }] })).problems).toEqual(['Slice 1 has no "plan"', 'A split needs at least two slices'])
  })
})

describe('canSplit', () => {
  it('takes Linear issues that are not sub-issues themselves', () => {
    expect(canSplit({ linearId: 'id-1', linear: {} })).toBe(true)
    expect(canSplit({ linearId: 'id-1', linear: { parent: { id: 'p', key: 'A-1', title: 'T', url: '', mine: true } } })).toBe(false)
    expect(canSplit({ linearId: 'id-1', linear: { source: 'jira' } })).toBe(false)
    expect(canSplit({ linearId: null, linear: {} })).toBe(false)
  })
})
