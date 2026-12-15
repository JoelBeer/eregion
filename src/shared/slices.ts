import type { Ticket } from './tickets'

/** Beside plan.md: the planner's proposed split of a large feature into sub-issues. */
export const SLICES_FILE = 'slices.json'

/** One proposed sub-issue: what it's called, what it's for, and its part of the plan. */
export interface Slice {
  title: string
  description: string
  plan: string
}

export interface ParsedSlices {
  slices: Slice[]
  /** The planner recommends splitting rather than building the ticket as one. */
  recommended: boolean
  problems: string[]
}

/**
 * Whether Plan may propose splitting this ticket: a Linear issue that isn't a sub-issue itself, since Eregion goes
 * one level deep. It's assigned to you, or it wouldn't be in your Backlog.
 */
export function canSplit(ticket: Pick<Ticket, 'linearId' | 'linear'>): boolean {
  return ticket.linearId !== null && (ticket.linear.source ?? 'linear') === 'linear' && !ticket.linear.parent
}

export function parseSlices(text: string): ParsedSlices {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { slices: [], recommended: false, problems: [`slices.json isn't valid JSON: ${(error as Error).message}`] }
  }
  const problems: string[] = []
  const root = raw as { recommended?: unknown; slices?: unknown }
  if (!root || typeof root !== 'object' || !Array.isArray(root.slices)) return { slices: [], recommended: false, problems: ['slices.json needs a "slices" list'] }
  const slices: Slice[] = []
  root.slices.forEach((item: unknown, index) => {
    const entry = (item ?? {}) as Record<string, unknown>
    const name = `Slice ${index + 1}`
    const text = (key: string): string => (typeof entry[key] === 'string' ? (entry[key] as string).trim() : '')
    const slice = { title: text('title'), description: text('description'), plan: text('plan') }
    for (const key of ['title', 'plan'] as const) if (!slice[key]) problems.push(`${name} has no "${key}"`)
    slices.push(slice)
  })
  if (slices.length < 2) problems.push('A split needs at least two slices')
  return { slices, recommended: root.recommended === true, problems }
}

/** Added to the Plan stage's prompt for a ticket that can be split. */
export const SLICES_PROMPT = `Splitting a large feature. If this ticket is a large feature that would go better as several small pull requests, one after another, you may propose splitting it into sub-issues. Don't propose it for a small change or a one-off fix.
- Still write plan.md for the whole feature as usual.
- Also write {{outputs.dir}}/slices.json: {"recommended": true, "slices": [{"title": "...", "description": "...", "plan": "..."}]}. Two or more slices, in the order they should be built. Each "plan" is that slice's part of the plan in markdown, complete enough for someone to build it alone. Set "recommended" to false if you think building it as one ticket is still the better choice.
- Say in your message whether you recommend splitting, and why. {{user.name}} chooses: Eregion creates the sub-issues in Linear only once they approve the split.`
