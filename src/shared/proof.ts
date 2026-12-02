/**
 * Proof of work. Plan agrees a list of checks (checks.md): what to do and what to expect, in plain words. The Prove
 * stage runs each one against the ticket's running app and saves the evidence (proof.json and the proof/ folder):
 * for an API check the command, the status and the response; for a UI check a video and a screenshot.
 * Eregion checks the files are there and consistent; it doesn't judge the evidence.
 */
import { sections } from './outputs'

export type CheckKind = 'api' | 'ui'

export interface Check {
  /** C1, C2… */
  id: string
  title: string
  kind: CheckKind | null
  /** The spec behaviours it proves (S1, S2…). */
  covers: string[]
  do: string
  expect: string
  /** What the base branch does today, when a before-and-after comparison makes sense. */
  before: string | null
}

export interface ParsedChecks {
  checks: Check[]
  /** Spec behaviours deliberately left without a check, with the reason. */
  notChecked: { id: string; reason: string }[]
  problems: string[]
}

export const CHECKS_FILE = 'checks.md'
export const PROOF_FILE = 'proof.json'
export const PROOF_DIR = 'proof'

const field = (lines: string[], name: string): string | null => {
  for (const line of lines) {
    const match = line.match(new RegExp(`^\\s*[-*]\\s+\\*{0,2}${name}\\*{0,2}\\s*:\\s*(.*)$`, 'i'))
    if (match) return match[1].trim()
  }
  return null
}

/** checks.md: one `## C1 · title` section per check, and an optional final "Not checked" list. */
export function parseChecks(markdown: string, specIds: string[] | null = null): ParsedChecks {
  const problems: string[] = []
  const checks: Check[] = []
  const notChecked: ParsedChecks['notChecked'] = []
  for (const [heading, lines] of sections(markdown)) {
    if (!heading) continue
    if (/^not checked$/i.test(heading)) {
      for (const line of lines) {
        // "- S3: why", and also "- S3, S4: why" and "- S5 (part): why", where the note says what's left unchecked.
        const match = line.match(/^\s*[-*]\s+\*{0,2}(S\d+(?:\s*(?:,|&|and)\s*S\d+)*)\*{0,2}\s*(?:\(([^)]*)\))?\s*\*{0,2}\s*[:.)\-–—]\s*(.+)$/)
        if (match) {
          const reason = match[2]?.trim() ? `${match[2].trim()}: ${match[3].trim()}` : match[3].trim()
          for (const id of match[1].match(/S\d+/g) ?? []) notChecked.push({ id, reason })
        } else if (/^\s*[-*]\s+\S/.test(line)) problems.push(`Can't read "${line.trim()}" under Not checked. Use "- S3: why it isn't checked"`)
      }
      continue
    }
    const match = heading.match(/^(C\d+)\s*[·:.\-–—]\s*(.+)$/)
    if (!match) {
      problems.push(`Can't read the heading "## ${heading}". Use "## C1 · what it proves"`)
      continue
    }
    const [, id, title] = match
    if (checks.some((check) => check.id === id)) {
      problems.push(`${id} is used twice`)
      continue
    }
    const kindText = (field(lines, 'Kind') ?? '').toLowerCase()
    const kind = kindText === 'api' || kindText === 'ui' ? kindText : null
    if (!kind) problems.push(`${id} needs "- Kind: api" or "- Kind: ui"`)
    const doText = field(lines, 'Do') ?? ''
    const expect = field(lines, 'Expect') ?? ''
    if (!doText) problems.push(`${id} needs a "- Do:" line`)
    if (!expect) problems.push(`${id} needs an "- Expect:" line`)
    const covers = (field(lines, 'Covers') ?? '').match(/S\d+/g) ?? []
    checks.push({ id, title: title.trim(), kind, covers, do: doText, expect, before: field(lines, 'Before') || null })
  }
  if (checks.length === 0) problems.push('It lists no checks. Add at least one "## C1 · …" section')
  if (specIds) {
    for (const check of checks) for (const id of check.covers) if (!specIds.includes(id)) problems.push(`${check.id} covers ${id}, which isn't in spec.md`)
    for (const item of notChecked) if (!specIds.includes(item.id)) problems.push(`Not checked lists ${item.id}, which isn't in spec.md`)
    for (const id of specIds) {
      if (!checks.some((check) => check.covers.includes(id)) && !notChecked.some((item) => item.id === id)) problems.push(`${id} has no check. Cover it, or list it under "## Not checked" with a reason`)
    }
  }
  return { checks, notChecked, problems }
}

/** What stops checks.md being accepted with the plan: it isn't written, or it isn't valid. */
export function checksApprovalBlockers(markdown: string | null, specIds: string[] | null): string[] {
  if (markdown === null) return ["checks.md isn't written yet"]
  return parseChecks(markdown, specIds).problems.map((problem) => `checks.md: ${problem}`)
}

/** `skipped` is a check that couldn't be run for want of tooling (no Playwright, say): it doesn't fail the proof. */
export type ProofResult = 'pass' | 'fail' | 'skipped'

export interface ProofCheck {
  id: string
  kind: CheckKind
  result: ProofResult
  /** The agent's one-line finding. */
  note: string
  /** API: the exact command, with tokens and passwords replaced by placeholders. */
  command: string | null
  status: number | null
  /** Milliseconds the request took, when the agent timed it. */
  timeMs: number | null
  /** Evidence files, relative to the outputs folder. */
  after: string | null
  before: string | null
  video: string | null
  screenshot: string | null
  trace: string | null
}

export interface Proof {
  pass: number
  verdict: 'pass' | 'fail'
  checks: ProofCheck[]
}

const evidencePath = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value.trim()) return null
  return value.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

/** A path Eregion will read as evidence: inside proof/, with nothing that climbs out of it. */
export function isEvidencePath(path: string): boolean {
  return path.startsWith(`${PROOF_DIR}/`) && !path.split('/').includes('..') && !path.includes('\0')
}

/** Every evidence file a proof names. */
export function evidenceFiles(proof: Proof): string[] {
  return [...new Set(proof.checks.flatMap((check) => [check.after, check.before, check.video, check.screenshot, check.trace]).filter((path): path is string => path !== null))]
}

/**
 * Reads proof.json against the checks it should answer. Valid when there's one entry for every check, each
 * names its evidence inside proof/, and the verdict is fail if, and only if, a check failed.
 */
export function parseProof(text: string, checks: Pick<Check, 'id' | 'kind'>[]): { proof: Proof | null; problems: string[] } {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    return { proof: null, problems: [`It isn't valid JSON (${(error as Error).message})`] }
  }
  const value = (data ?? {}) as Record<string, unknown>
  if (!Array.isArray(value.checks)) return { proof: null, problems: ['It needs a "checks" list'] }
  const problems: string[] = []
  const entries: ProofCheck[] = []
  for (const [index, raw] of value.checks.entries()) {
    const item = (raw ?? {}) as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const name = id || `entry ${index + 1}`
    const expected = checks.find((check) => check.id === id)
    if (!expected) {
      problems.push(`${name} isn't a check in checks.md`)
      continue
    }
    if (entries.some((entry) => entry.id === id)) {
      problems.push(`${id} is listed twice`)
      continue
    }
    const kind = item.kind === 'api' || item.kind === 'ui' ? item.kind : (expected.kind ?? 'api')
    if (expected.kind && item.kind !== expected.kind) problems.push(`${id} should have "kind": "${expected.kind}", as checks.md says`)
    const result = item.result === 'pass' || item.result === 'fail' || item.result === 'skipped' ? item.result : null
    if (!result) problems.push(`${id} needs "result": "pass", "fail" or "skipped"`)
    const note = typeof item.note === 'string' ? item.note.trim() : ''
    if (!note) problems.push(`${id} needs a "note": one line on what you found`)
    const entry: ProofCheck = {
      id,
      kind,
      result: result ?? 'fail',
      note,
      command: typeof item.command === 'string' && item.command.trim() ? item.command.trim() : null,
      status: typeof item.status === 'number' ? item.status : null,
      timeMs: typeof item.timeMs === 'number' ? item.timeMs : null,
      after: evidencePath(item.after),
      before: evidencePath(item.before),
      video: evidencePath(item.video),
      screenshot: evidencePath(item.screenshot),
      trace: evidencePath(item.trace)
    }
    for (const path of [entry.after, entry.before, entry.video, entry.screenshot, entry.trace]) {
      if (path !== null && !isEvidencePath(path)) problems.push(`${id}: "${path}" must be a file inside ${PROOF_DIR}/`)
    }
    if (entry.result !== 'skipped') {
      if (kind === 'api' && !entry.command) problems.push(`${id} is an api check, so it needs the "command" you ran`)
      if (kind === 'api' && !entry.after) problems.push(`${id} is an api check, so it needs "after": the saved response`)
      if (kind === 'ui' && !entry.video && !entry.screenshot) problems.push(`${id} is a ui check, so it needs a "video" or at least a "screenshot"`)
    }
    entries.push(entry)
  }
  for (const check of checks) if (!entries.some((entry) => entry.id === check.id)) problems.push(`${check.id} has no entry. A check you couldn't run is "fail" (or "skipped" when the tooling is missing), with the reason in its note`)
  const failed = entries.some((entry) => entry.result === 'fail')
  if (value.verdict !== 'pass' && value.verdict !== 'fail') problems.push('It needs "verdict": "pass" or "fail"')
  else if ((value.verdict === 'fail') !== failed) problems.push(failed ? 'A check failed, so the verdict must be "fail"' : 'No check failed, so the verdict must be "pass"')
  if (problems.length > 0) return { proof: null, problems }
  return { proof: { pass: typeof value.pass === 'number' ? value.pass : 1, verdict: failed ? 'fail' : 'pass', checks: entries }, problems: [] }
}

/** What a failed proof asks Build to fix, as the "issues" Build answers in fixes.json: one per failed check. */
export function proofIssues(proof: Proof, checks: Check[]): { id: string; text: string }[] {
  return proof.checks
    .filter((entry) => entry.result === 'fail')
    .map((entry) => {
      const check = checks.find((item) => item.id === entry.id)
      return { id: entry.id, text: `${entry.id} · ${check?.title ?? ''}: expected ${check?.expect ?? 'the check to pass'}. Found: ${entry.note}` }
    })
}

/** How the evidence file is shown, from its name. */
export function evidenceKind(path: string): 'json' | 'video' | 'image' | 'text' | 'other' {
  const lower = path.toLowerCase()
  if (lower.endsWith('.json')) return 'json'
  if (/\.(webm|mp4)$/.test(lower)) return 'video'
  if (/\.(png|jpe?g|gif|webp)$/.test(lower)) return 'image'
  if (/\.(txt|html?|xml|md|log)$/.test(lower)) return 'text'
  return 'other'
}

export const EVIDENCE_MIME: Record<string, string> = { webm: 'video/webm', mp4: 'video/mp4', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

/** One piece of evidence, as the ticket's Proof tab gets it. */
export interface EvidenceFile {
  path: string
  /** A text file's contents (JSON is formatted when it parses). */
  text: string | null
  /** A video or image, as a data: URL the page can show. */
  dataUrl: string | null
  /** Why there's nothing to show: missing, or too big. */
  problem: string | null
}

/** One line of a before-and-after comparison. */
export interface DiffLine {
  kind: 'same' | 'removed' | 'added'
  text: string
}

/** A line-by-line comparison of two texts (formatted JSON, here): what the base branch returned, and what the ticket does. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  // Longest common subsequence, from the ends backwards.
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i] })
      i++
      j++
    } else if (table[i + 1][j] >= table[i][j + 1]) lines.push({ kind: 'removed', text: a[i++] })
    else lines.push({ kind: 'added', text: b[j++] })
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++] })
  while (j < b.length) lines.push({ kind: 'added', text: b[j++] })
  return lines
}

/** JSON set out for reading; anything that isn't JSON comes back as it was. */
export function formatJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}
