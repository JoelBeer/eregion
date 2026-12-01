/**
 * Agent reviews: an agent reads a review's PR in its worktree, keeps its steps in progress.json, and writes what
 * it found to findings.json. Eregion then adds each finding to your pending GitHub review as a draft comment, for
 * you to edit, delete or add to before you submit.
 */
import { hunkLines } from './reviews'
import type { Progress } from './progress'

export const FINDINGS_FILE = 'findings.json'

export type FindingSeverity = 'high' | 'medium' | 'low'

/** One thing the agent found, as it wrote it. `line` is on the new side of the diff; null for the whole file. */
export interface Finding {
  id: string
  severity: FindingSeverity
  path: string
  line: number | null
  startLine: number | null
  title: string
  body: string
}

/** What became of a finding: a draft on its line, a draft on its file, kept in Eregion only, or failed to post. */
export type FindingOutcome =
  | { kind: 'line'; line: number; threadId: string | null }
  | { kind: 'file'; threadId: string | null }
  | { kind: 'kept'; reason: string }
  | { kind: 'failed'; reason: string }

export interface PostedFinding extends Finding {
  /** Null until Eregion has tried to add it to your review. */
  outcome: FindingOutcome | null
}

export type AgentReviewState = 'running' | 'posting' | 'done' | 'failed' | 'stopped'

/** The latest agent review of a review, with its steps and findings. */
export interface AgentReview {
  id: number
  reviewId: number
  runId: number | null
  crewId: number | null
  crewName: string
  /** The commit it reviewed. */
  headSha: string
  state: AgentReviewState
  /** The agent's own summary of the PR, from findings.json. */
  summary: string | null
  findings: PostedFinding[]
  /** Its steps, as it keeps them in progress.json. */
  progress: Progress | null
  /** Why it failed, or something to know about how it went (it changed files, which were put back). */
  note: string | null
  createdAt: string
  finishedAt: string | null
}

/** For the review list: whether an agent is on it, and what it found. */
export interface AgentReviewBrief {
  state: AgentReviewState
  findings: number
}

const SEVERITIES: Record<string, FindingSeverity> = { high: 'high', medium: 'medium', low: 'low', critical: 'high', major: 'high', minor: 'low', nit: 'low' }

function lineNumber(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) && number > 0 ? number : null
}

/** Reads findings.json. Findings without a file or anything to say are reported as problems and left out. */
export function parseFindings(text: string | null): { summary: string | null; findings: Finding[]; problems: string[] } {
  if (text === null || !text.trim()) return { summary: null, findings: [], problems: [`It didn't write ${FINDINGS_FILE}`] }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    return { summary: null, findings: [], problems: [`${FINDINGS_FILE} isn't valid JSON: ${(error as Error).message}`] }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { summary: null, findings: [], problems: [`${FINDINGS_FILE} should be a JSON object`] }
  const value = data as { summary?: unknown; findings?: unknown }
  const summary = typeof value.summary === 'string' && value.summary.trim() ? value.summary.trim() : null
  if (value.findings !== undefined && !Array.isArray(value.findings)) return { summary, findings: [], problems: ['"findings" should be a list'] }
  const problems: string[] = []
  const findings: Finding[] = []
  for (const [index, raw] of ((value.findings as unknown[] | undefined) ?? []).entries()) {
    const item = (raw ?? {}) as Record<string, unknown>
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `F${index + 1}`
    const path = typeof item.path === 'string' ? item.path.trim().replace(/^\.?\//, '') : ''
    const title = typeof item.title === 'string' ? item.title.replace(/\s+/g, ' ').trim() : ''
    const body = typeof item.body === 'string' ? item.body.trim() : ''
    if (!path) problems.push(`${id} has no "path"`)
    if (!title && !body) problems.push(`${id} has nothing to say`)
    if (!path || (!title && !body)) continue
    const line = lineNumber(item.line)
    const start = lineNumber(item.startLine ?? item.start_line)
    findings.push({
      id,
      severity: SEVERITIES[String(item.severity ?? '').toLowerCase()] ?? 'medium',
      path,
      line,
      startLine: line !== null && start !== null && start < line ? start : null,
      title: title || body.split('\n')[0].slice(0, 120),
      body
    })
  }
  return { summary, findings, problems }
}

export type FindingPlacement = { kind: 'line'; line: number; startLine: number | null } | { kind: 'file' } | { kind: 'kept'; reason: string }

/**
 * Where a finding can go on GitHub. GitHub only takes line comments on lines in the PR's diff, and only when the
 * diff is of the PR's latest commit (`sameHead`); otherwise it goes on the file, with its line named in the text.
 * `patch` is the file's patch in the review's diff, or undefined when the PR doesn't change that file.
 */
export function findingPlacement(finding: Pick<Finding, 'line' | 'startLine'>, patch: string | undefined, sameHead: boolean): FindingPlacement {
  if (patch === undefined) return { kind: 'kept', reason: "This PR doesn't change that file" }
  if (finding.line === null || !sameHead) return { kind: 'file' }
  const { right } = hunkLines(patch)
  if (!right.has(finding.line)) return { kind: 'file' }
  // A range only if every line of it is in the diff; otherwise just its last line.
  let startLine = finding.startLine
  if (startLine !== null) for (let line = startLine; line < finding.line; line++) if (!right.has(line)) startLine = null
  return { kind: 'line', line: finding.line, startLine }
}

/** The comment's text: its title in bold, then the body; on a whole file, it names its lines first. */
export function findingComment(finding: Pick<Finding, 'title' | 'body' | 'line' | 'startLine'>, placement: FindingPlacement): string {
  const lines = finding.line === null ? null : finding.startLine !== null ? `Lines ${finding.startLine}–${finding.line}` : `Line ${finding.line}`
  const lead = placement.kind === 'file' && lines ? `${lines}: ` : ''
  const body = finding.body && finding.body !== finding.title ? `\n\n${finding.body}` : ''
  return `${lead}**${finding.title}**${body}`
}
