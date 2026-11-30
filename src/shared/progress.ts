/**
 * progress.json: the steps an agent says it will take for a stage, kept up to date as it works, so the ticket
 * can show what's done, what it's on now and what's left. It's Eregion's own format, so it works for every agent.
 * It's only for watching: nothing depends on it, and a missing or broken file just shows no steps.
 */

export type StepStatus = 'pending' | 'in_progress' | 'done'

export interface ProgressStep {
  title: string
  status: StepStatus
}

export interface Progress {
  steps: ProgressStep[]
  /** One or two sentences on where things stand, or what was done once it's finished. */
  summary: string | null
}

export const PROGRESS_FILE = 'progress.json'

const STATUSES: Record<string, StepStatus> = {
  pending: 'pending',
  todo: 'pending',
  in_progress: 'in_progress',
  'in-progress': 'in_progress',
  doing: 'in_progress',
  active: 'in_progress',
  done: 'done',
  completed: 'done',
  complete: 'done'
}

/** Reads progress.json leniently. Null when there's nothing to show. */
export function parseProgress(source: string | null): Progress | null {
  if (!source) return null
  let data: unknown
  try {
    data = JSON.parse(source)
  } catch {
    return null
  }
  const raw = (data as { steps?: unknown } | null)?.steps
  if (!Array.isArray(raw)) return null
  const steps: ProgressStep[] = []
  for (const item of raw) {
    const value = (item ?? {}) as Record<string, unknown>
    const title = typeof value.title === 'string' ? value.title.replace(/\s+/g, ' ').trim() : ''
    if (!title) continue
    steps.push({ title, status: STATUSES[String(value.status ?? '').toLowerCase()] ?? 'pending' })
  }
  if (steps.length === 0) return null
  const summary = (data as { summary?: unknown }).summary
  return { steps, summary: typeof summary === 'string' && summary.trim() ? summary.trim() : null }
}

/** How far along it is, for the heading: how many steps are done, and the one it's on. */
export function progressCounts(progress: Progress): { done: number; total: number; current: ProgressStep | null } {
  return {
    done: progress.steps.filter((step) => step.status === 'done').length,
    total: progress.steps.length,
    current: progress.steps.find((step) => step.status === 'in_progress') ?? null
  }
}
