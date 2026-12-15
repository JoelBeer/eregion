import type { Mood } from './robot'

export interface LinearComment {
  author: string
  body: string
  createdAt: string
}

/** What came in from the ticket's tracker (Linear, GitHub, Jira or GitLab), refreshed on each poll. */
export interface LinearData {
  state?: string
  priority?: string
  /** Linear's priority as a number: 0 no priority, 1 urgent, 2 high, 3 medium, 4 low. Orders the Backlog. */
  priorityLevel?: number | null
  estimate?: number | null
  labels?: string[]
  comments?: LinearComment[]
  assignee?: string | null
  /** The assignee's id in the tracker, for telling whether it's still assigned to whoever this project imports for. */
  assigneeId?: string | null
  /** Which tracker the issue is in. Tickets from before sources came from Linear. */
  source?: 'linear' | 'github-issues' | 'jira' | 'gitlab-issues'
  /** Imported by a sync and not started yet: the card shows "New". */
  isNew?: boolean
  /** Assigned to someone else in Linear after work started here. */
  reassigned?: boolean
  pulledAt?: string
  /** The issue this one is a sub-issue of (its direct parent), shown for context. Null or absent when it has none. */
  parent?: TicketParent | null
}

/** A sub-issue's parent in the tracker. It isn't a ticket itself unless it was imported on its own. */
export interface TicketParent {
  id: string
  key: string
  title: string
  url: string
  /** Assigned to the account Eregion is connected as: only then can it be planned, split or given a branch. */
  mine: boolean
}

export type TicketStatus = 'idle' | 'running' | 'needs_you' | 'stopped' | 'done'
export type StopReason = 'blocked' | 'stuck' | 'setup_failed' | 'loop_limit' | 'ci_needs_you'
/** What a ticket that needs you is waiting for, when it isn't stopped. */
export type WaitingFor = 'answers' | 'approval' | 'manual-review' | 'ready-for-review' | 'slot' | 'walkthrough'

export type StageLoops = Record<string, { failures: number; extra: number }>

/** How many times a stage's work has failed on this ticket, and how many it's allowed. */
export function stageLoops(ticket: Pick<Ticket, 'loops'>, stageId: string, maxLoops: number): { failures: number; allowed: number } {
  const entry = ticket.loops[stageId] ?? { failures: 0, extra: 0 }
  return { failures: entry.failures, allowed: maxLoops + entry.extra }
}

export interface Ticket {
  id: number
  projectId: number
  linearId: string | null
  key: string
  title: string
  url: string | null
  description: string
  linear: LinearData
  pipelineVersion: number | null
  /** A stage id from the ticket's pipeline, or 'backlog' / 'done'. */
  stage: string
  status: TicketStatus
  stopReason: StopReason | null
  stopDetail: string | null
  waitingFor: WaitingFor | null
  /** Pass number: 1 the first time, one more each time the work goes back round. */
  loop: number
  /** Per stage id: how many times its work failed, and the extra loops you allowed past its limit. */
  loops: StageLoops
  /** The stage whose failed work sent the ticket back, until that stage passes. */
  returnedFrom: string | null
  /** Checks Watch CI treats as passing for this ticket, by name: it neither fixes them nor waits for them. */
  ignoredChecks: string[]
  slot: number | null
  branch: string | null
  affectedRepos: string[]
  /**
   * By repo name, the branch the ticket branch starts from and its PR targets, when it isn't the repo's default
   * branch: a sub-issue's parent's feature branch. Chosen when the worktree is first made. See ticketBase.
   */
  baseBranches: Record<string, string>
  currentRunId: number | null
  planApprovedAt: string | null
  /** How a finished ticket ended, when it wasn't by merging: closed in Plan because nothing needed changing, or split into sub-issues. */
  outcome: 'no-change' | 'split' | null
  createdAt: string
  updatedAt: string
}

export const STOP_LABELS: Record<StopReason, string> = {
  blocked: 'Blocked',
  stuck: 'Stuck',
  setup_failed: 'Setup failed',
  loop_limit: 'Loop limit',
  ci_needs_you: 'CI needs you'
}

/** A ticket as the board shows it. */
export interface TicketCard {
  ticket: Ticket
  crewId: number | null
  pill: { status: 'running' | 'needsYou' | 'failed' | 'passed' | 'idle' | 'backlog' | 'neutral' | 'fixing' | 'waiting'; label: string } | null
  mood: Mood
  bubble: string | null
  tags: string[]
  links: { label: string; url: string }[]
  openUrl: string | null
}

/** Whether Linear gave the ticket a priority (urgent to low), the one the Backlog is ordered by. */
export function hasPriority(linear: LinearData): boolean {
  return priorityRank(linear) < 5
}

/** Where a ticket's priority puts it in the Backlog: urgent first, low last, and after those the ones with no priority. */
function priorityRank(linear: LinearData): number {
  const level = linear.priorityLevel
  return typeof level === 'number' && level >= 1 && level <= 4 ? level : 5
}

/**
 * Orders Backlog tickets by their Linear priority, highest first. The sort is stable, so tickets of the same
 * priority keep the order they came in.
 */
export function byPriority<T>(items: T[], linear: (item: T) => LinearData): T[] {
  return [...items].sort((a, b) => priorityRank(linear(a)) - priorityRank(linear(b)))
}
