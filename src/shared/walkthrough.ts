/**
 * Interactive review (plan 8): a guide agent takes you through a change one stop at a time, out loud. This file is
 * the walkthrough's shape, reading what the guide writes (leniently, and checked against the diff and the ticket's
 * files), the phrases that move you around without asking the guide, and the small rules the screens share.
 */

export const WALKTHROUGH_FILE = 'walkthrough.json'
export const CHANGE_REQUESTS_FILE = 'change-requests.json'
/** Local only, never pushed: sub-agents' changes wait here until you approve them and finish. */
export const SCRATCH_PREFIX = 'eregion/walkthrough/'

export function scratchBranch(ticketKey: string): string {
  return `${SCRATCH_PREFIX}${ticketKey}`
}

export function isScratchBranch(branch: string): boolean {
  return branch.startsWith(SCRATCH_PREFIX)
}

export interface StopRange {
  repo: string
  path: string
  start: number
  end: number
}

export interface Beat {
  text: string
  /** Index into the stop's ranges: what's highlighted while this beat is read. */
  range?: number
}

export type Source =
  | { kind: 'spec'; id: string }
  | { kind: 'plan'; step: string }
  | { kind: 'review'; fix: string }
  | { kind: 'build-notes'; quote: string }
  | { kind: 'reviewer-notes'; quote: string }
  | { kind: 'ticket' }
  | { kind: 'ci'; check: string; quote: string }
  | { kind: 'pr-comment'; thread: string }
  | { kind: 'pr-description'; quote: string }
  | { kind: 'commit'; sha: string }
  | { kind: 'issue'; ref: string }
  | { kind: 'agent-review'; finding: string }
  /** Eregion's own, on a change's stop: the change request it came from. */
  | { kind: 'change'; id: string }

export type Why = { text: string; sources: Source[]; unexplained?: false } | { text: string; sources: []; unexplained: true }

export interface WalkthroughStop {
  /** "s1"…; a change's stop is its change id ("c1"); "x1" is Eregion's own closing stop for hunks the guide left out. */
  id: string
  title: string
  ranges: StopRange[]
  /** Absent until the stop's chunk is written. */
  beats?: Beat[]
  why?: Why
  /** Worth knowing: one point each, read one at a time. */
  notes?: string[]
  skim?: boolean
  /** For a change's stop: the change it shows. */
  change?: string
}

export interface Walkthrough {
  summary: string
  stops: WalkthroughStop[]
}

/** Whether a stop's text is written, so it can be read. */
export function isWritten(stop: WalkthroughStop): boolean {
  return Array.isArray(stop.beats) && stop.beats.length > 0
}

// ---------- Reading what the guide writes ----------

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

function parseRange(value: unknown): StopRange | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const repo = str(item.repo)
  const path = str(item.path)
  const start = Number(item.start)
  const end = Number(item.end ?? item.start)
  if (!repo || !path || !Number.isInteger(start) || !Number.isInteger(end) || start < 0) return null
  return { repo, path, start: Math.min(start, end), end: Math.max(start, end) }
}

const SOURCE_KINDS = new Set(['spec', 'plan', 'review', 'build-notes', 'reviewer-notes', 'ticket', 'ci', 'pr-comment', 'pr-description', 'commit', 'issue', 'agent-review'])

function parseSource(value: unknown): Source | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const kind = str(item.kind)
  if (!kind || !SOURCE_KINDS.has(kind)) return null
  const field = (name: string): string | null => str(item[name]) ?? (typeof item[name] === 'number' ? String(item[name]) : null)
  switch (kind) {
    case 'spec':
      return field('id') ? { kind, id: field('id') as string } : null
    case 'plan':
      return field('step') ? { kind, step: field('step') as string } : null
    case 'review':
      return field('fix') ? { kind, fix: field('fix') as string } : null
    case 'build-notes':
    case 'reviewer-notes':
    case 'pr-description':
      return field('quote') ? { kind, quote: field('quote') as string } : null
    case 'ticket':
      return { kind }
    case 'ci':
      return field('check') && field('quote') ? { kind, check: field('check') as string, quote: field('quote') as string } : null
    case 'pr-comment':
      return field('thread') ? { kind, thread: field('thread') as string } : null
    case 'commit':
      return field('sha') ? { kind, sha: field('sha') as string } : null
    case 'issue':
      return field('ref') ? { kind, ref: field('ref') as string } : null
    case 'agent-review':
      return field('finding') ? { kind, finding: field('finding') as string } : null
  }
  return null
}

function parseWhy(value: unknown): Why | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Record<string, unknown>
  const text = str(item.text)
  if (!text) return undefined
  const sources = Array.isArray(item.sources) ? item.sources.map(parseSource).filter((source): source is Source => source !== null) : []
  if (item.unexplained === true || sources.length === 0) return { text, sources: [], unexplained: true }
  return { text, sources }
}

function parseStop(value: unknown, index: number): WalkthroughStop | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const title = str(item.title)
  if (!title) return null
  const ranges = Array.isArray(item.ranges) ? item.ranges.map(parseRange).filter((range): range is StopRange => range !== null) : []
  const beats = Array.isArray(item.beats)
    ? item.beats
        .map((beat): Beat | null => {
          if (typeof beat === 'string') return beat.trim() ? { text: beat.trim() } : null
          if (!beat || typeof beat !== 'object') return null
          const text = str((beat as Record<string, unknown>).text)
          const range = Number((beat as Record<string, unknown>).range)
          return text ? { text, ...(Number.isInteger(range) && range >= 0 && range < ranges.length ? { range } : {}) } : null
        })
        .filter((beat): beat is Beat => beat !== null)
    : undefined
  const notes = Array.isArray(item.notes) ? item.notes.map(str).filter((note): note is string => note !== null) : typeof item.notes === 'string' && item.notes.trim() ? [item.notes.trim()] : undefined
  const stop: WalkthroughStop = { id: str(item.id) ?? `s${index + 1}`, title, ranges }
  if (beats && beats.length > 0) stop.beats = beats
  const why = parseWhy(item.why)
  if (why) stop.why = why
  if (notes && notes.length > 0) stop.notes = notes
  if (item.skim === true) stop.skim = true
  return stop
}

function parseJson(text: string): { value: unknown; problem: string | null } {
  try {
    return { value: JSON.parse(text), problem: null }
  } catch (error) {
    return { value: null, problem: `It isn't valid JSON: ${(error as Error).message}` }
  }
}

/** walkthrough.json, read leniently: stops without a title are dropped; a missing summary is a problem. */
export function parseWalkthrough(text: string): { walkthrough: Walkthrough | null; problems: string[] } {
  const { value, problem } = parseJson(text)
  if (problem) return { walkthrough: null, problems: [problem] }
  if (!value || typeof value !== 'object') return { walkthrough: null, problems: ['It should be an object with "summary" and "stops"'] }
  const item = value as Record<string, unknown>
  const problems: string[] = []
  const summary = str(item.summary)
  if (!summary) problems.push('"summary" is missing')
  const stops = Array.isArray(item.stops) ? item.stops.map(parseStop).filter((stop): stop is WalkthroughStop => stop !== null) : []
  if (stops.length === 0) problems.push('There are no stops')
  const seen = new Set<string>()
  for (const stop of stops) {
    if (seen.has(stop.id)) problems.push(`Two stops share the id ${stop.id}`)
    seen.add(stop.id)
  }
  if (problems.length > 0) return { walkthrough: null, problems }
  return { walkthrough: { summary: summary as string, stops }, problems: [] }
}

/** A later chunk's file: the stops it filled in. */
export function parseChunk(text: string): { stops: WalkthroughStop[]; problems: string[] } {
  const { value, problem } = parseJson(text)
  if (problem) return { stops: [], problems: [problem] }
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as { stops?: unknown }).stops) ? (value as { stops: unknown[] }).stops : null
  if (!list) return { stops: [], problems: ['It should have a "stops" list'] }
  const stops = list.map(parseStop).filter((stop): stop is WalkthroughStop => stop !== null)
  const unwritten = stops.filter((stop) => !isWritten(stop)).map((stop) => stop.id)
  return { stops: stops.filter(isWritten), problems: unwritten.length ? [`${unwritten.join(', ')} ${unwritten.length === 1 ? 'has' : 'have'} no beats`] : [] }
}

/**
 * Fills in stops from a chunk. A chunk never moves a stop's lines (the outline sets them, checked against the
 * diff), and a stop already heard keeps the words you heard. Stops the outline doesn't have are ignored.
 */
export function mergeChunk(walkthrough: Walkthrough, chunk: WalkthroughStop[], heard: ReadonlySet<string> = new Set()): Walkthrough {
  const byId = new Map(chunk.map((stop) => [stop.id, stop]))
  return {
    ...walkthrough,
    stops: walkthrough.stops.map((stop) => {
      const filled = byId.get(stop.id)
      if (!filled || (heard.has(stop.id) && isWritten(stop))) return stop
      const beats = (filled.beats ?? []).map((beat) => (beat.range !== undefined && beat.range >= stop.ranges.length ? { text: beat.text } : beat))
      return { ...stop, beats, why: filled.why ?? stop.why, notes: filled.notes ?? stop.notes, skim: stop.skim ?? filled.skim }
    })
  }
}

// ---------- Checking it against the diff ----------

/** One hunk of a unified diff: the new side's changed lines (`start`..`end`) and the lines it shows (with context). */
export interface DiffHunk {
  repo: string
  path: string
  start: number
  end: number
  shownStart: number
  shownEnd: number
}

/**
 * The hunks of a repo's unified diff (git diff output). A hunk that only deletes lines is anchored at the line
 * after the deletion. Deleted files count by the old file's lines.
 */
export function diffHunks(repo: string, diff: string): DiffHunk[] {
  const hunks: DiffHunk[] = []
  let path: string | null = null
  let oldPath: string | null = null
  let deleted = false
  let current: { shownStart: number; next: number; oldNext: number; changed: number[] } | null = null
  const close = (): void => {
    if (current && path) {
      const changed = current.changed.length > 0 ? current.changed : [current.next]
      hunks.push({ repo, path, start: Math.min(...changed), end: Math.max(...changed), shownStart: current.shownStart, shownEnd: Math.max(current.shownStart, (deleted ? current.oldNext : current.next) - 1) })
    }
    current = null
  }
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      close()
      path = null
      oldPath = null
      deleted = false
      continue
    }
    if (line.startsWith('--- ')) {
      oldPath = line === '--- /dev/null' ? null : line.replace(/^--- (a\/)?/, '')
      continue
    }
    if (line.startsWith('+++ ')) {
      deleted = line === '+++ /dev/null'
      path = deleted ? oldPath : line.replace(/^\+\+\+ (b\/)?/, '')
      continue
    }
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      close()
      const oldStart = Number(header[1])
      const newStart = Number(header[2])
      current = { shownStart: deleted ? oldStart : Math.max(newStart, 1), next: deleted ? oldStart : newStart, oldNext: oldStart, changed: [] }
      continue
    }
    if (!current) continue
    if (deleted) {
      if (line.startsWith('-')) {
        current.changed.push(current.oldNext)
        current.oldNext++
      }
      continue
    }
    if (line.startsWith('+')) {
      current.changed.push(current.next)
      current.next++
    } else if (line.startsWith('-')) {
      current.changed.push(current.next)
      current.oldNext++
    } else if (line.startsWith(' ')) {
      current.next++
      current.oldNext++
    }
  }
  close()
  return hunks
}

const touches = (range: StopRange, hunk: DiffHunk, slack = 0): boolean => range.repo === hunk.repo && range.path === hunk.path && range.start <= hunk.shownEnd + slack && hunk.shownStart - slack <= range.end

/**
 * Keeps the walkthrough to the diff: ranges outside every hunk are dropped (a stop left with none keeps its text,
 * showing its first file), and hunks no stop covers go in a closing stop of Eregion's own, so nothing is skipped
 * without saying so. Returns what was dropped, for the log.
 */
export function checkAgainstDiff(walkthrough: Walkthrough, hunks: DiffHunk[]): { walkthrough: Walkthrough; dropped: string[]; uncovered: DiffHunk[] } {
  const dropped: string[] = []
  const stops = walkthrough.stops.map((stop) => {
    const kept: StopRange[] = []
    const indexMap = new Map<number, number>()
    stop.ranges.forEach((range, index) => {
      if (hunks.some((hunk) => touches(range, hunk, 3))) {
        indexMap.set(index, kept.length)
        kept.push(range)
      } else dropped.push(`${stop.id} ${range.repo}/${range.path}:${range.start}-${range.end}`)
    })
    if (kept.length === stop.ranges.length) return stop
    const beats = stop.beats?.map((beat) => (beat.range === undefined ? beat : indexMap.has(beat.range) ? { ...beat, range: indexMap.get(beat.range) } : { text: beat.text }))
    return { ...stop, ranges: kept, ...(beats ? { beats } : {}) }
  })
  const ranges = stops.flatMap((stop) => stop.ranges)
  const uncovered = hunks.filter((hunk) => !ranges.some((range) => range.repo === hunk.repo && range.path === hunk.path && range.start <= hunk.end && hunk.start <= range.end))
  if (uncovered.length === 0) return { walkthrough: { ...walkthrough, stops }, dropped, uncovered }
  const files = [...new Set(uncovered.map((hunk) => `${hunk.repo}/${hunk.path}`))]
  const closing: WalkthroughStop = {
    id: 'x1',
    title: 'Changes the walkthrough left out',
    ranges: uncovered.map((hunk) => ({ repo: hunk.repo, path: hunk.path, start: hunk.start, end: hunk.end })),
    beats: [{ text: `The guide didn't cover ${files.length === 1 ? 'one file' : `${files.length} files`}, so here ${files.length === 1 ? 'it is' : 'they are'}: ${files.map(fileName).join(', ')}.` }],
    why: { text: "Eregion added this stop so no change goes unseen. There's no reason given for these.", sources: [], unexplained: true },
    skim: true
  }
  return { walkthrough: { ...walkthrough, stops: [...stops.filter((stop) => stop.id !== 'x1'), closing] }, dropped, uncovered }
}

const fileName = (path: string): string => path.split('/').at(-1) ?? path

/** What the guide's reasons can be checked against. Every field is optional: a source with nothing to check against is dropped. */
export interface SourceFiles {
  spec?: string
  plan?: string
  buildNotes?: string
  reviewerNotes?: string
  /** review.json and earlier verdicts, as text: a fix id must appear in it. */
  reviews?: string
  ticket?: string
  /** Failed CI logs, by check name. */
  ciLogs?: Record<string, string>
  /** PR thread ids this walkthrough's send-back addressed. */
  threads?: string[]
  prDescription?: string
  commits?: string[]
  issues?: string[]
  findings?: string[]
}

const normal = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[`*_"'’‘“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** Whether a source names something that's really there. */
export function sourceFound(source: Source, files: SourceFiles): boolean {
  const has = (haystack: string | undefined, needle: string): boolean => haystack !== undefined && normal(needle).length > 0 && normal(haystack).includes(normal(needle))
  switch (source.kind) {
    case 'spec':
      return files.spec !== undefined && new RegExp(`\\b${source.id.replace(/[^\w]/g, '')}\\b`).test(files.spec)
    case 'plan': {
      if (files.plan === undefined) return false
      const step = source.step.trim()
      // A step's number ("6", "6."), or its heading or text.
      if (/^\d+\.?$/.test(step)) return new RegExp(`^\\s*(#+\\s*)?${step.replace('.', '')}[.)]\\s`, 'm').test(files.plan)
      return has(files.plan, step)
    }
    case 'review':
      return files.reviews !== undefined && files.reviews.includes(source.fix)
    case 'build-notes':
      return has(files.buildNotes, source.quote)
    case 'reviewer-notes':
      return has(files.reviewerNotes, source.quote)
    case 'ticket':
      return Boolean(files.ticket?.trim())
    case 'ci':
      return has(files.ciLogs?.[source.check], source.quote)
    case 'pr-comment':
      return files.threads?.includes(source.thread) ?? false
    case 'pr-description':
      return has(files.prDescription, source.quote)
    case 'commit':
      return files.commits?.some((sha) => sha.startsWith(source.sha.toLowerCase()) && source.sha.length >= 7) ?? false
    case 'issue':
      return files.issues?.some((ref) => ref.toLowerCase() === source.ref.toLowerCase()) ?? false
    case 'agent-review':
      return files.findings?.includes(source.finding) ?? false
    case 'change':
      return true
  }
}

/** Drops reasons' sources that can't be found; a reason left with none is marked as having none. */
export function checkSources(walkthrough: Walkthrough, files: SourceFiles): { walkthrough: Walkthrough; dropped: string[] } {
  const dropped: string[] = []
  const stops = walkthrough.stops.map((stop) => {
    if (!stop.why || stop.why.unexplained) return stop
    const kept = stop.why.sources.filter((source) => {
      const found = sourceFound(source, files)
      if (!found) dropped.push(`${stop.id} ${sourceLabel(source)}`)
      return found
    })
    if (kept.length === stop.why.sources.length) return stop
    const why: Why = kept.length > 0 ? { text: stop.why.text, sources: kept } : { text: stop.why.text, sources: [], unexplained: true }
    return { ...stop, why }
  })
  return { walkthrough: { ...walkthrough, stops }, dropped }
}

/** How a source is named in the captions. */
export function sourceLabel(source: Source): string {
  switch (source.kind) {
    case 'spec':
      return `Spec ${source.id}`
    case 'plan':
      return /^\d+\.?$/.test(source.step.trim()) ? `Plan step ${source.step.replace('.', '')}` : `Plan: ${clip(source.step, 40)}`
    case 'review':
      return `Review fix ${source.fix}`
    case 'build-notes':
      return 'Build notes'
    case 'reviewer-notes':
      return "Intelligent review's notes"
    case 'ticket':
      return 'Ticket'
    case 'ci':
      return `CI: ${source.check}`
    case 'pr-comment':
      return 'PR comment'
    case 'pr-description':
      return 'PR description'
    case 'commit':
      return `Commit ${source.sha.slice(0, 7)}`
    case 'issue':
      return source.ref
    case 'agent-review':
      return 'Agent review'
    case 'change':
      return `Change request ${source.id.replace(/^c/, '')}`
  }
}

/** The text a source points at, shown when you open its link: the quote, or the spec behaviour's line. */
export function sourceDetail(source: Source, files: SourceFiles): string | null {
  switch (source.kind) {
    case 'spec':
      return files.spec?.split('\n').find((line) => new RegExp(`\\b${source.id}\\b`).test(line))?.trim() ?? null
    case 'plan':
      return source.step
    case 'build-notes':
    case 'reviewer-notes':
    case 'pr-description':
    case 'ci':
      return source.quote
    default:
      return null
  }
}

const clip = (text: string, length: number): string => (text.length > length ? `${text.slice(0, length - 1)}…` : text)

// ---------- Change requests ----------

export interface ChangeRequest {
  id: string
  stopId: string
  summary: string
  instructions: string
  files: { repo: string; path: string; line?: number }[]
  specChange?: { id: string; wording: string }[]
}

/** change-requests.json: the guide adds to the list each time you agree a change. */
export function parseChangeRequests(text: string): { requests: ChangeRequest[]; problems: string[] } {
  const { value, problem } = parseJson(text)
  if (problem) return { requests: [], problems: [problem] }
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as { requests?: unknown }).requests) ? (value as { requests: unknown[] }).requests : null
  if (!list) return { requests: [], problems: ['It should be a list of change requests'] }
  const problems: string[] = []
  const requests: ChangeRequest[] = []
  list.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return
    const item = entry as Record<string, unknown>
    const id = str(item.id) ?? `c${index + 1}`
    const summary = str(item.summary)
    const instructions = str(item.instructions) ?? summary
    if (!summary || !instructions) {
      problems.push(`${id} has no summary`)
      return
    }
    const files = Array.isArray(item.files)
      ? item.files.flatMap((file) => {
          if (!file || typeof file !== 'object') return []
          const repo = str((file as Record<string, unknown>).repo)
          const path = str((file as Record<string, unknown>).path)
          const line = Number((file as Record<string, unknown>).line)
          return repo && path ? [{ repo, path, ...(Number.isInteger(line) && line > 0 ? { line } : {}) }] : []
        })
      : []
    const specChange = Array.isArray(item.specChange)
      ? item.specChange.flatMap((change) => {
          if (!change || typeof change !== 'object') return []
          const changeId = str((change as Record<string, unknown>).id)
          const wording = str((change as Record<string, unknown>).wording)
          return changeId && wording ? [{ id: changeId, wording }] : []
        })
      : []
    requests.push({ id, stopId: str(item.stopId) ?? '', summary, instructions, files, ...(specChange.length ? { specChange } : {}) })
  })
  return { requests, problems }
}

/** What a sub-agent writes when it's done: done or not, why, and the commit subject Eregion uses at Finish. */
export interface ChangeNotes {
  done: boolean
  summary: string
  subject: string | null
  why: string | null
}

/** change-<id>.md: "## Summary", "## Commit" (the subject) and "## Change request" (done, or not done and why). */
export function parseChangeNotes(markdown: string): { notes: ChangeNotes | null; problems: string[] } {
  const sections = new Map<string, string>()
  let heading: string | null = null
  for (const line of markdown.split('\n')) {
    const match = /^##\s+(.+?)\s*$/.exec(line)
    if (match) {
      heading = match[1].toLowerCase()
      sections.set(heading, '')
    } else if (heading) sections.set(heading, `${sections.get(heading)}${line}\n`)
  }
  const problems: string[] = []
  const summary = sections.get('summary')?.trim() ?? ''
  const subject = sections.get('commit')?.trim().split('\n')[0]?.replace(/^`|`$/g, '').trim() || null
  const verdict = sections.get('change request')?.trim() ?? ''
  if (!summary) problems.push('The "## Summary" section is missing or empty')
  if (!verdict) problems.push('The "## Change request" section is missing: say "Done", or "Not done" and why')
  if (problems.length) return { notes: null, problems }
  const done = /^done\b/i.test(verdict)
  return { notes: { done, summary, subject, why: done ? null : verdict.replace(/^not done[:.\s-]*/i, '').trim() || verdict }, problems: [] }
}

/** The stops a change touched that you haven't reached yet: they show "Changed by change n. Covered at the end." */
export function stopsChangedBy(stops: WalkthroughStop[], files: { repo: string; path: string }[]): string[] {
  return stops.filter((stop) => !stop.change && stop.ranges.some((range) => files.some((file) => file.repo === range.repo && file.path === range.path))).map((stop) => stop.id)
}

// ---------- Moving around ----------

export type WalkthroughCommand =
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'repeat' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'skip-tests' }
  | { type: 'go-to-stop'; stop: number }
  | { type: 'go-to-file'; name: string }
  | { type: 'cancel-change' }
  | { type: 'approve' }
  | { type: 'reject' }

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 }

/**
 * The phrases that move you around without asking the guide, matched on the whole of what Whisper heard, in lower
 * case without punctuation: "next" moves on, "next time use a job" goes to the guide.
 */
export function walkthroughCommand(text: string): WalkthroughCommand | null {
  const said = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(ok|okay|right|so|um|uh|alright) /, '')
    .replace(/ please$/, '')
  if (!said) return null
  if (/^(next|next one|next stop|go on|carry on|continue|keep going|move on|yes carry on|yes go on)$/.test(said)) return { type: 'next' }
  if (/^(back|go back|previous|previous one|previous stop|last one|last stop)$/.test(said)) return { type: 'previous' }
  if (/^(repeat|repeat that|say that again|again|once more|what was that)$/.test(said)) return { type: 'repeat' }
  if (/^(pause|stop|hold on|wait|hang on|stop talking)$/.test(said)) return { type: 'pause' }
  if (/^(resume|play|go|start|unpause|yes|yeah|yep|yes please|sure|ok|okay)$/.test(said)) return { type: 'resume' }
  if (/^(skip|skip the tests|skip tests|skip the test|skip testing)$/.test(said)) return { type: 'skip-tests' }
  if (/^(cancel that change|cancel the change|cancel that|stop that change|scrap that change)$/.test(said)) return { type: 'cancel-change' }
  if (/^(approve|approve it|approve that|approve that change|approve this change|approved)$/.test(said)) return { type: 'approve' }
  if (/^(reject|reject it|reject that|reject that change|reject this change|rejected)$/.test(said)) return { type: 'reject' }
  const stop = /^(?:go to |jump to )?stop (\d+|[a-z]+)$/.exec(said)
  if (stop) {
    const number = /^\d+$/.test(stop[1]) ? Number(stop[1]) : NUMBERS[stop[1]]
    if (number) return { type: 'go-to-stop', stop: number }
  }
  const file = /^(?:go to|jump to|show me|open) (?:the )?([a-z][\w ]{1,40})$/.exec(said)
  if (file && !/^stop\b/.test(file[1])) return { type: 'go-to-file', name: file[1].trim() }
  return null
}

/** The stop a "go to the controller" means: the first whose title or files mention every word. */
export function stopForName(stops: WalkthroughStop[], name: string): number {
  const words = name
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 1)
  const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '')
  return stops.findIndex((stop) => {
    const haystack = squash([stop.title, ...stop.ranges.map((range) => range.path)].join(' '))
    return words.length > 0 && words.every((word) => haystack.includes(squash(word)))
  })
}

/** Whether a stop is about tests, for "skip the tests". */
export function isTestStop(stop: WalkthroughStop): boolean {
  if (stop.ranges.length === 0) return /\btests?\b/i.test(stop.title)
  return stop.ranges.every((range) => /(^|\/)(tests?|spec|__tests__)\//i.test(range.path) || /\.(test|spec)\.\w+$|Test\.php$/.test(range.path))
}

// ---------- Reading aloud ----------

/** What's read for a stop, in order, each with the range it highlights: its beats, its reason, then each point worth knowing. */
export function stopScript(stop: WalkthroughStop): { text: string; range?: number; part: 'beat' | 'why' | 'note'; index: number }[] {
  const lines: { text: string; range?: number; part: 'beat' | 'why' | 'note'; index: number }[] = []
  stop.beats?.forEach((beat, index) => lines.push({ text: beat.text, range: beat.range, part: 'beat', index }))
  if (stop.why) lines.push({ text: stop.why.text, part: 'why', index: 0 })
  stop.notes?.forEach((note, index) => lines.push({ text: note, part: 'note', index }))
  return lines
}

/** About how many minutes the walkthrough takes to read, at a speaking speed (1 is normal: about 170 words a minute). An unwritten stop counts as 45 seconds. */
export function estimatedMinutes(walkthrough: Walkthrough, rate = 1): number {
  const words = (text: string): number => text.split(/\s+/).filter(Boolean).length
  let seconds = (words(walkthrough.summary) / (170 * rate)) * 60
  for (const stop of walkthrough.stops) {
    if (!isWritten(stop)) seconds += 45
    else seconds += (stopScript(stop).reduce((sum, line) => sum + words(line.text), 0) / (170 * rate)) * 60
  }
  return Math.max(1, Math.round(seconds / 60))
}

/**
 * The stops to write next: those not yet written within `ahead` stops after where you are, and the one you're on.
 * Empty when there's nothing to write yet.
 */
export function stopsToWrite(stops: WalkthroughStop[], at: number, ahead = 2): string[] {
  return stops
    .slice(Math.max(at, 0), Math.max(at, 0) + ahead + 1)
    .filter((stop) => !isWritten(stop))
    .map((stop) => stop.id)
}

// ---------- What the screens are given ----------

export type WalkthroughKind = 'stage' | 'ci-fix' | 'pr'
export type WalkthroughState = 'preparing' | 'ready' | 'finishing' | 'finished' | 'failed'
export type ChangeState = 'queued' | 'running' | 'checking' | 'ready' | 'approved' | 'rejected' | 'failed' | 'cancelled' | 'dropped' | 'posted' | 'deleted'

export interface WalkthroughChange {
  id: string
  stopId: string
  summary: string
  instructions: string
  specChange: { id: string; wording: string }[]
  state: ChangeState
  runId: number | null
  note: string | null
  /** Repos it changed, for its diff. */
  repos: string[]
  /** For a colleague's PR: where the draft comment went. */
  comment: { path: string; line: number | null } | null
}

export interface WalkthroughView {
  id: number
  kind: WalkthroughKind
  ticketId: number | null
  reviewId: number | null
  state: WalkthroughState
  /** Why it failed, or a note from Eregion (sources dropped, a stop added). */
  note: string | null
  guideRunId: number | null
  guideName: string
  /** The run writing the next stops, while one is. */
  chunkRunId: number | null
  /** Stops being written now. */
  writing: string[]
  walkthrough: Walkthrough | null
  stopId: string | null
  seen: string[]
  changes: WalkthroughChange[]
  /** Stops a change has touched since: "Changed by change n. Covered at the end." */
  changedBy: Record<string, string>
  /** The diff subject for the walkthrough's range; a change's diff is `${subject}:${changeId}`. */
  subject: string
  /** What the reasons can be opened to: the spec's behaviour lines and quotes. */
  sources: SourceFiles
  /** For a CI fix: the check it fixes. */
  ciFix: { check: string; pr: string } | null
  minutes: number
}

/** Whether Finish can go ahead: every change settled, and every change's stop seen. Otherwise why not. */
export function finishBlocker(view: Pick<WalkthroughView, 'changes' | 'seen' | 'walkthrough'>): { reason: string; stopId: string | null } | null {
  const busy = view.changes.find((change) => change.state === 'queued' || change.state === 'running' || change.state === 'checking')
  if (busy) return { reason: `Change ${busy.id.replace(/^c/, '')} is still ${busy.state === 'queued' ? 'queued' : busy.state === 'checking' ? 'being checked' : 'running'}`, stopId: busy.id }
  const waiting = view.changes.find((change) => change.state === 'ready')
  if (waiting) return { reason: `Change ${waiting.id.replace(/^c/, '')} needs approving or rejecting`, stopId: waiting.id }
  const failed = view.changes.find((change) => change.state === 'failed')
  if (failed) return { reason: `Change ${failed.id.replace(/^c/, '')} failed: try it again or drop it`, stopId: failed.id }
  return null
}

export function walkthroughSubject(id: number, change?: string): string {
  return change ? `walkthrough:${id}:${change}` : `walkthrough:${id}`
}

export function parseWalkthroughSubject(subject: string): { id: number; change: string | null } | null {
  const match = /^walkthrough:(\d+)(?::(c\d+))?$/.exec(subject)
  return match ? { id: Number(match[1]), change: match[2] ?? null } : null
}
