import { branchName } from './model'
import type { Ticket, TicketParent } from './tickets'

/** The parent's feature branch, named from its key and title the way ticket branches are. */
export function parentBranchName(parent: TicketParent): string {
  return branchName(parent.key, parent.title)
}

/** The branch a ticket's branch in this repo starts from, catches up with and opens its PR against. */
export function ticketBase(ticket: Pick<Ticket, 'baseBranches'>, repo: { name: string; defaultBranch: string }): string {
  return ticket.baseBranches?.[repo.name] ?? repo.defaultBranch
}

/** A run of a column's cards: the sub-issues of one parent together, or one card with no parent. */
export interface ParentGroup<T> {
  parent: TicketParent | null
  items: T[]
}

/**
 * Puts the sub-issues of the same parent together, where the first of them sits in the column's order,
 * and keeps every other card where it was. Each issue is grouped under its direct parent only.
 */
export function groupByParent<T>(items: T[], parentOf: (item: T) => TicketParent | null | undefined): ParentGroup<T>[] {
  const groups: ParentGroup<T>[] = []
  const byParent = new Map<string, ParentGroup<T>>()
  for (const item of items) {
    const parent = parentOf(item) ?? null
    if (!parent) {
      groups.push({ parent: null, items: [item] })
      continue
    }
    const existing = byParent.get(parent.id)
    if (existing) {
      existing.items.push(item)
      continue
    }
    const group = { parent, items: [item] }
    byParent.set(parent.id, group)
    groups.push(group)
  }
  return groups
}

/** Whether every ticket here under this parent (your slices of it) is done: the board says so under the parent. */
export function slicesDone(cards: { ticket: Pick<Ticket, 'stage' | 'linear'> }[], parentId: string): boolean {
  const slices = cards.filter((card) => card.ticket.linear.parent?.id === parentId)
  return slices.length > 0 && slices.every((card) => card.ticket.stage === 'done')
}

/** Whether a search matches the parent's key or title, so searching for a feature finds its sub-issues. */
export function parentMatches(parent: TicketParent | null | undefined, query: string): boolean {
  return Boolean(parent && (parent.key.toLowerCase().includes(query) || parent.title.toLowerCase().includes(query)))
}
