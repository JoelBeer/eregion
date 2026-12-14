import { describe, expect, it } from 'vitest'
import { layoutGraph } from './graph'

const c = (sha: string, ...parents: string[]): { sha: string; parents: string[] } => ({ sha, parents })

describe('layoutGraph', () => {
  it('keeps a straight history in one lane', () => {
    const { rows, lanes } = layoutGraph([c('c', 'b'), c('b', 'a'), c('a')])
    expect(rows.map((row) => row.column)).toEqual([0, 0, 0])
    expect(rows[1].segments).toEqual([
      { from: 0, fromY: 'top', to: 0, toY: 'mid', lane: 0 },
      { from: 0, fromY: 'mid', to: 0, toY: 'bottom', lane: 0 }
    ])
    expect(rows[2].segments).toEqual([{ from: 0, fromY: 'top', to: 0, toY: 'mid', lane: 0 }])
    expect(lanes).toEqual([])
  })

  it('opens a lane for a merge and closes it where the branch started', () => {
    // m merges f2 into main; f2 and f1 are the feature; b is where it branched.
    const { rows } = layoutGraph([c('m', 'a2', 'f2'), c('f2', 'f1'), c('a2', 'b'), c('f1', 'b'), c('b')])
    expect(rows.map((row) => [row.sha, row.column])).toEqual([
      ['m', 0],
      ['f2', 1],
      ['a2', 0],
      ['f1', 1],
      ['b', 0]
    ])
    // The merge commit draws a line to each parent's lane.
    expect(rows[0].segments).toContainEqual({ from: 0, fromY: 'mid', to: 1, toY: 'bottom', lane: 1 })
    // The feature's lane joins main's at f1, whose parent b main's lane is already waiting for.
    expect(rows[3].segments).toContainEqual({ from: 1, fromY: 'mid', to: 0, toY: 'bottom', lane: 0 })
    expect(rows[4].segments).toEqual([{ from: 0, fromY: 'top', to: 0, toY: 'mid', lane: 0 }])
  })

  it('puts a second branch tip in its own lane', () => {
    const { rows } = layoutGraph([c('x', 'b'), c('y', 'b'), c('b')])
    expect(rows.map((row) => row.column)).toEqual([0, 1, 0])
    expect(rows[1].segments).toContainEqual({ from: 0, fromY: 'top', to: 0, toY: 'bottom', lane: 0 })
  })

  it('carries lanes over a page break', () => {
    const all = [c('m', 'a2', 'f1'), c('a2', 'b'), c('f1', 'b'), c('b')]
    const whole = layoutGraph(all).rows
    const first = layoutGraph(all.slice(0, 2))
    const second = layoutGraph(all.slice(2), first.lanes)
    expect([...first.rows, ...second.rows]).toEqual(whole)
  })

  it('draws an octopus merge to every parent', () => {
    const { rows } = layoutGraph([c('o', 'a', 'b', 'c'), c('a'), c('b'), c('c')])
    expect(rows[0].segments.filter((segment) => segment.fromY === 'mid').map((segment) => segment.to)).toEqual([0, 1, 2])
  })

  it('reuses a free column', () => {
    const { rows } = layoutGraph([c('m', 'a', 'f'), c('f', 'a'), c('a', 'z'), c('n', 'z'), c('z')])
    expect(rows.find((row) => row.sha === 'n')?.column).toBe(1)
  })
})
