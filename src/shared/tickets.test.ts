import { describe, expect, it } from 'vitest'
import { byPriority, type LinearData } from './tickets'

const ticket = (key: string, linear: LinearData) => ({ key, linear })
const keys = (tickets: { key: string }[]) => tickets.map((item) => item.key)

describe('byPriority', () => {
  it('puts urgent first, low last, and tickets with no priority after those', () => {
    const tickets = [ticket('none', { priorityLevel: 0 }), ticket('low', { priorityLevel: 4 }), ticket('urgent', { priorityLevel: 1 }), ticket('medium', { priorityLevel: 3 }), ticket('high', { priorityLevel: 2 })]
    expect(keys(byPriority(tickets, (item) => item.linear))).toEqual(['urgent', 'high', 'medium', 'low', 'none'])
  })

  it('keeps the incoming order within a priority, and treats tickets without one (manual, other trackers, not synced yet) as no priority', () => {
    const tickets = [ticket('manual', {}), ticket('high-a', { priorityLevel: 2 }), ticket('none', { priorityLevel: 0 }), ticket('high-b', { priorityLevel: 2 }), ticket('jira', { priority: 'High', priorityLevel: null })]
    expect(keys(byPriority(tickets, (item) => item.linear))).toEqual(['high-a', 'high-b', 'manual', 'none', 'jira'])
  })

  it('leaves the list it was given alone', () => {
    const tickets = [ticket('low', { priorityLevel: 4 }), ticket('urgent', { priorityLevel: 1 })]
    byPriority(tickets, (item) => item.linear)
    expect(keys(tickets)).toEqual(['low', 'urgent'])
  })
})
