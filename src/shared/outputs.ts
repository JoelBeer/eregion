/**
 * Readers and checks for the files each stage writes, as defined in the design doc's
 * "How Eregion checks the outputs" table. Each returns what it found plus a list of problems
 * in plain words; an empty list means valid.
 */

export interface PlanRepo {
  name: string
  changes: boolean
  why: string
}

export interface PlanQuestion {
  text: string
  answered: boolean
}

export interface ParsedPlan {
  title: string
  summary: string
  repos: PlanRepo[]
  steps: { repo: string | null; text: string }[]
  questions: PlanQuestion[]
  decisions: string[]
  doneWhen: string[]
  /** Every repo is marked "none": nothing to build, so the ticket can close as no change needed. */
  noChange: boolean
  problems: string[]
}

const PLAN_HEADINGS = ['Affected repos', 'Steps', 'Open questions', 'Decided while planning', 'Done when']

/** Splits markdown into `## Heading` sections. Text before the first one goes under ''. */
export function sections(markdown: string): Map<string, string[]> {
  const result = new Map<string, string[]>([['', []]])
  let current = ''
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const heading = line.match(/^##\s+(.+?)\s*$/)
    if (heading) {
      current = heading[1]
      result.set(current, [])
    } else {
      result.get(current)?.push(line)
    }
  }
  return result
}

/** A list item: "- ", "* ", "1. ", "2) " or "2b. ", with its indent. */
const LIST_ITEM = /^(\s*)(?:[-*]|\d+[a-z]?[.)])\s+(.*)$/

function bullets(lines: string[] | undefined): string[] {
  return (lines ?? []).map((line) => line.match(LIST_ITEM)?.[2]?.trim()).filter((item): item is string => Boolean(item))
}

/** The section's outermost list items only: indented items under one are its details, not items of their own. */
function topLevelBullets(lines: string[] | undefined): string[] {
  const items = (lines ?? []).map((line) => line.match(LIST_ITEM)).filter((match): match is RegExpMatchArray => match !== null && Boolean(match[2].trim()))
  const outer = Math.min(...items.map((match) => match[1].replace(/\t/g, '    ').length))
  return items.filter((match) => match[1].replace(/\t/g, '    ').length === outer).map((match) => match[2].trim())
}

export function parsePlan(markdown: string, repoNames: string[]): ParsedPlan {
  const parts = sections(markdown)
  const problems: string[] = []
  for (const heading of PLAN_HEADINGS) {
    if (!parts.has(heading)) problems.push(`Missing the "## ${heading}" heading`)
  }
  const intro = parts.get('') ?? []
  const title = intro.find((line) => line.startsWith('# '))?.slice(2).trim() ?? ''
  const summary = intro.filter((line) => line.trim() && !line.startsWith('#')).join(' ').trim()

  const repos: PlanRepo[] = []
  for (const item of topLevelBullets(parts.get('Affected repos'))) {
    const match = item.match(/^`?([\w.-]+)`?\s*:\s*(changes|none)\b\s*(?:[·•\-–—:]\s*)?(.*)$/i)
    if (!match) {
      problems.push(`Can't read the repo line "${item}". Use "<repo>: changes · why" or "<repo>: none · why"`)
      continue
    }
    repos.push({ name: match[1], changes: match[2].toLowerCase() === 'changes', why: match[3].trim() })
  }
  if (parts.has('Affected repos')) {
    for (const name of repoNames) {
      const count = repos.filter((repo) => repo.name === name).length
      if (count === 0) problems.push(`${name} isn't listed under Affected repos`)
      if (count > 1) problems.push(`${name} is listed more than once under Affected repos`)
    }
    for (const repo of repos) {
      if (!repoNames.includes(repo.name)) problems.push(`"${repo.name}" isn't a repo in this project`)
    }
  }
  // Nothing to build isn't a problem with the file: it blocks starting Build, and lets the ticket close instead.
  const noChange = repos.length > 0 && !repos.some((repo) => repo.changes)

  const changing = new Set(repos.filter((repo) => repo.changes).map((repo) => repo.name))
  const steps = topLevelBullets(parts.get('Steps')).map((item) => {
    const match = item.match(/^\[([\w.-]+)\]\s*(.*)$/)
    return match ? { repo: match[1], text: match[2] } : { repo: null, text: item }
  })
  for (const step of steps) {
    if (!step.repo) problems.push(`The step "${step.text}" doesn't name a repo in [brackets]`)
    else if (!changing.has(step.repo)) problems.push(`The step "${step.text}" is for ${step.repo}, which isn't marked "changes"`)
  }

  const questions: PlanQuestion[] = []
  for (const line of parts.get('Open questions') ?? []) {
    const match = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/)
    if (match) questions.push({ answered: match[1] !== ' ', text: match[2].trim() })
  }

  return {
    title,
    summary,
    repos,
    steps,
    questions,
    decisions: bullets(parts.get('Decided while planning')),
    doneWhen: bullets(parts.get('Done when')),
    noChange,
    problems
  }
}

export interface ParsedSpec {
  problem: string
  /** The numbered behaviours (S1, S2…) Review checks one by one. */
  behaviours: { id: string; text: string }[]
  problems: string[]
}

const SPEC_HEADINGS = ['Problem', 'Behaviour', 'Contracts', 'Test seams', 'Out of scope']

/** spec.md: what must be true when the ticket is done, as numbered behaviours someone can check. */
export function parseSpec(markdown: string): ParsedSpec {
  const parts = sections(markdown)
  const problems = SPEC_HEADINGS.filter((heading) => !parts.has(heading)).map((heading) => `Missing the "## ${heading}" heading`)
  const behaviours: ParsedSpec['behaviours'] = []
  for (const item of topLevelBullets(parts.get('Behaviour'))) {
    const match = item.match(/^\*{0,2}(S\d+)\*{0,2}\s*[:.)\-–—]\s*(.+)$/)
    if (!match) {
      problems.push(`Can't read the behaviour "${item}". Start it with its id, like "S1: …"`)
      continue
    }
    if (behaviours.some((behaviour) => behaviour.id === match[1])) problems.push(`${match[1]} is used twice`)
    else behaviours.push({ id: match[1], text: match[2].trim() })
  }
  if (parts.has('Behaviour') && behaviours.length === 0) problems.push('The Behaviour section lists nothing to check')
  return { problem: (parts.get('Problem') ?? []).join('\n').trim(), behaviours, problems }
}

/** What stops a spec being approved with the plan: it isn't written, or it isn't valid. */
export function specApprovalBlockers(markdown: string | null): string[] {
  if (markdown === null) return ["spec.md isn't written yet"]
  return parseSpec(markdown).problems.map((problem) => `spec.md: ${problem}`)
}

const NO_REPO_CHANGES = 'No repo is marked "changes"'

function openQuestionBlockers(plan: ParsedPlan): string[] {
  const open = plan.questions.filter((question) => !question.answered).length
  return open > 0 ? [open === 1 ? '1 open question still needs an answer' : `${open} open questions still need an answer`] : []
}

/** Approval needs a valid plan that changes at least one repo, with every question answered. */
export function planApprovalBlockers(plan: ParsedPlan): string[] {
  return [...plan.problems, ...(plan.noChange ? [NO_REPO_CHANGES] : []), ...openQuestionBlockers(plan)]
}

/** Closing as no change needed takes a valid plan with every repo marked "none", no steps, and every question answered. */
export function noChangeBlockers(plan: ParsedPlan): string[] {
  return [
    ...plan.problems,
    ...(plan.noChange ? [] : ['A repo is still marked "changes"']),
    ...(plan.noChange && plan.steps.length > 0 ? ['Steps still lists work, though no repo changes'] : []),
    ...openQuestionBlockers(plan)
  ]
}

/** What goes to the tracker when a ticket closes with nothing to build: what the planner found, and why. */
export function noChangeFindings(plan: ParsedPlan): string {
  const decided = plan.decisions.map((decision) => `- ${decision}`).join('\n')
  return ['**Closed in Eregion: no change needed**', plan.summary, decided].filter(Boolean).join('\n\n')
}

export interface ParsedBuildNotes {
  summary: string
  blocked: string | null
  /** What followed "None" under Blocked: a caveat for the reviewer, not a blocker. */
  blockedNote: string | null
  /** The commit subject for each repo, from "## Commit", for repos whose commit messages are checked. */
  commits: Record<string, string>
  problems: string[]
}

/** "None", "None.", "None. <a note>" or "Nothing — <a note>" mean not blocked; "None of the tests ran" does not. */
const NOT_BLOCKED = /^(none|nothing|n\/a|not blocked)(?:\s*$|\s*[.:;,!—–-]+\s*)/i

const BUILD_HEADINGS = ['Summary', 'Changes', 'Checks run', 'Decisions', 'Deviations from the plan', 'Blocked']

export function parseBuildNotes(markdown: string): ParsedBuildNotes {
  const parts = sections(markdown)
  const problems = BUILD_HEADINGS.filter((heading) => !parts.has(heading)).map((heading) => `Missing the "## ${heading}" heading`)
  const summary = (parts.get('Summary') ?? []).join('\n').trim()
  const blockedText = (parts.get('Blocked') ?? []).join('\n').trim().replace(/^[-*]\s+/, '')
  const notBlocked = blockedText.match(NOT_BLOCKED)
  const blocked = !parts.has('Blocked') || blockedText === '' || notBlocked ? null : blockedText
  const blockedNote = notBlocked ? blockedText.slice(notBlocked[0].length).trim() || null : null
  if (parts.has('Summary') && !summary) problems.push('The Summary is empty')
  const commits: Record<string, string> = {}
  for (const item of bullets(parts.get('Commit'))) {
    const match = item.replace(/^`|`$/g, '').match(/^`?([\w.-]+)`?\s*:\s+`?(.+?)`?$/)
    if (match) commits[match[1]] = match[2].trim()
  }
  return { summary, blocked, blockedNote, commits, problems }
}

export type Severity = 'high' | 'medium' | 'low'

export interface ReviewIssue {
  id: string
  severity: Severity
  repo: string
  file: string
  line: number | null
  problem: string
  fix: string
}

/** Review's check of one spec behaviour. */
export interface SpecCheck {
  id: string
  met: boolean
  evidence: string
}

export interface Review {
  loop: number
  verdict: 'pass' | 'fail'
  summary: string
  issues: ReviewIssue[]
  /** The spec audit: every behaviour in spec.md, met or not, with the evidence. Empty without a spec. */
  spec: SpecCheck[]
}

function parseJson(text: string): { value: unknown; problem: string | null } {
  try {
    return { value: JSON.parse(text), problem: null }
  } catch (error) {
    return { value: null, problem: `It isn't valid JSON: ${(error as Error).message}` }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Reads a verdict file. With `specIds` (the behaviours in the ticket's spec.md), the review must audit each one
 * exactly once, and a behaviour that isn't met fails the review as a high issue.
 */
export function parseReview(text: string, repoNames: string[], specIds: string[] = []): { review: Review | null; problems: string[] } {
  const { value, problem } = parseJson(text)
  if (problem) return { review: null, problems: [problem] }
  const problems: string[] = []
  if (!isObject(value)) return { review: null, problems: ['It should be a JSON object'] }
  if (value.verdict !== 'pass' && value.verdict !== 'fail') problems.push('verdict must be "pass" or "fail"')
  if (typeof value.summary !== 'string') problems.push('summary must be text')
  if (!Array.isArray(value.issues)) problems.push('issues must be a list')
  const issues: ReviewIssue[] = []
  const ids = new Set<string>()
  for (const [index, raw] of (Array.isArray(value.issues) ? value.issues : []).entries()) {
    const where = `Issue ${index + 1}`
    if (!isObject(raw)) {
      problems.push(`${where} should be an object`)
      continue
    }
    // Review's ids start with r; a verdict stage you add can use its own letter (c1-1 for a check).
    if (typeof raw.id !== 'string' || !/^[a-z]+\d+-\d+$/i.test(raw.id)) problems.push(`${where}: id should look like r1-1 (a letter, the loop, a dash and a number)`)
    else if (ids.has(raw.id)) problems.push(`${where}: the id ${raw.id} is used twice`)
    else ids.add(raw.id)
    if (!['high', 'medium', 'low'].includes(raw.severity as string)) problems.push(`${where}: severity must be high, medium or low`)
    if (typeof raw.repo !== 'string' || !repoNames.includes(raw.repo)) problems.push(`${where}: repo must be one of ${repoNames.join(', ')}`)
    if (typeof raw.problem !== 'string' || !raw.problem.trim()) problems.push(`${where}: problem is missing`)
    if (typeof raw.fix !== 'string' || !raw.fix.trim()) problems.push(`${where}: fix is missing`)
    if (raw.line !== null && raw.line !== undefined && typeof raw.line !== 'number') problems.push(`${where}: line must be a number or null`)
    issues.push({
      id: String(raw.id ?? ''),
      severity: raw.severity as Severity,
      repo: String(raw.repo ?? ''),
      file: typeof raw.file === 'string' ? raw.file : '',
      line: typeof raw.line === 'number' ? raw.line : null,
      problem: String(raw.problem ?? ''),
      fix: String(raw.fix ?? '')
    })
  }
  const blocking = issues.some((issue) => issue.severity === 'high' || issue.severity === 'medium')
  if (value.verdict === 'pass' && blocking) problems.push('The verdict is pass, but there is a high or medium issue')
  if (value.verdict === 'fail' && !blocking) problems.push('The verdict is fail, but no issue is high or medium')

  const spec: SpecCheck[] = []
  // Only an explicit not-met fails the review; an unreadable status is reported once, on its own.
  const unmet: string[] = []
  if (value.spec !== undefined && !Array.isArray(value.spec)) problems.push('spec must be a list')
  else if (specIds.length > 0 && value.spec === undefined) problems.push(`spec must check every behaviour in spec.md: ${specIds.join(', ')}`)
  for (const [index, raw] of (Array.isArray(value.spec) ? value.spec : []).entries()) {
    const where = `Spec check ${index + 1}`
    if (!isObject(raw)) {
      problems.push(`${where} should be an object`)
      continue
    }
    if (typeof raw.id !== 'string' || !/^S\d+$/.test(raw.id)) problems.push(`${where}: id should be a behaviour from spec.md, like S1`)
    if (raw.status !== 'met' && raw.status !== 'not-met') problems.push(`${where}: status must be "met" or "not-met"`)
    if (typeof raw.evidence !== 'string' || !raw.evidence.trim()) problems.push(`${where}: evidence is missing (what you ran, read or saw)`)
    spec.push({ id: String(raw.id ?? ''), met: raw.status === 'met', evidence: String(raw.evidence ?? '') })
    if (raw.status === 'not-met') unmet.push(String(raw.id ?? ''))
  }
  if (specIds.length > 0) {
    for (const id of specIds) {
      const count = spec.filter((check) => check.id === id).length
      if (count === 0 && Array.isArray(value.spec)) problems.push(`spec has no check for ${id}`)
      if (count > 1) problems.push(`spec checks ${id} more than once`)
    }
    for (const check of spec) if (check.id && !specIds.includes(check.id)) problems.push(`${check.id} isn't a behaviour in spec.md`)
  }
  if (unmet.length > 0 && value.verdict === 'pass') problems.push(`The verdict is pass, but ${unmet.join(', ')} ${unmet.length === 1 ? "isn't" : "aren't"} met`)
  if (unmet.length > 0 && !issues.some((issue) => issue.severity === 'high')) problems.push(`${unmet.join(', ')} ${unmet.length === 1 ? "isn't" : "aren't"} met, so raise ${unmet.length === 1 ? 'it' : 'each'} as a high issue too`)
  const review: Review = { loop: typeof value.loop === 'number' ? value.loop : 1, verdict: value.verdict === 'pass' ? 'pass' : 'fail', summary: String(value.summary ?? ''), issues, spec }
  return { review: problems.length === 0 ? review : null, problems }
}

export interface Fix {
  issueId: string
  fixed: boolean
  files: string[]
  note: string
}

export function parseFixes(text: string, issueIds: string[]): { fixes: Fix[] | null; problems: string[] } {
  const { value, problem } = parseJson(text)
  if (problem) return { fixes: null, problems: [problem] }
  if (!isObject(value) || !Array.isArray(value.fixes)) return { fixes: null, problems: ['It should be an object with a "fixes" list'] }
  const problems: string[] = []
  const fixes: Fix[] = []
  for (const [index, raw] of value.fixes.entries()) {
    if (!isObject(raw)) {
      problems.push(`Entry ${index + 1} should be an object`)
      continue
    }
    const fix: Fix = {
      issueId: String(raw.issueId ?? ''),
      fixed: raw.fixed === true,
      files: Array.isArray(raw.files) ? raw.files.map(String) : [],
      note: typeof raw.note === 'string' ? raw.note : ''
    }
    if (typeof raw.fixed !== 'boolean') problems.push(`Entry ${index + 1}: fixed must be true or false`)
    if (!fix.fixed && !fix.note.trim()) problems.push(`${fix.issueId}: say why it wasn't fixed in note`)
    fixes.push(fix)
  }
  for (const id of issueIds) {
    const count = fixes.filter((fix) => fix.issueId === id).length
    if (count === 0) problems.push(`There's no entry for ${id}`)
    if (count > 1) problems.push(`${id} has more than one entry`)
  }
  for (const fix of fixes) {
    if (!issueIds.includes(fix.issueId)) problems.push(`${fix.issueId} isn't an issue in the review`)
  }
  return { fixes: problems.length === 0 ? fixes : null, problems }
}

export interface PrDescription {
  title: string
  body: string
}

/**
 * Reads pr-<repo>.md. `titleProblems` replaces the default title check for a repo that lints PR titles like
 * commit messages ("<type>(PP-357): <summary>").
 */
export function parsePrDescription(markdown: string, ticketKey: string, titleProblems?: (title: string) => string[]): { description: PrDescription | null; problems: string[] } {
  const lines = markdown.replace(/\r\n/g, '\n').trim().split('\n')
  const problems: string[] = []
  const title = lines[0]?.replace(/^#\s+/, '').trim() ?? ''
  if (!lines[0]?.startsWith('# ')) problems.push('The first line must be "# <title>"')
  if (titleProblems) problems.push(...titleProblems(title).map((problem) => `The title: ${problem}`))
  else {
    if (!title.startsWith(ticketKey)) problems.push(`The title must start with ${ticketKey}`)
    if (title.length > 72) problems.push(`The title is ${title.length} characters; keep it under 72`)
  }
  const parts = sections(markdown)
  for (const heading of ['Summary', 'Changes', 'How to test', 'Linked']) {
    if (!parts.has(heading)) problems.push(`Missing the "## ${heading}" heading`)
  }
  return { description: problems.length === 0 ? { title, body: lines.slice(1).join('\n').trim() } : null, problems }
}

const NOTES_HEADINGS = ['Start here', 'Worth a second look', 'Safe to skim']

/** Reads reviewer-notes.md: each repo's section (everything under "## <repo>"), by repo name. */
export function parseReviewerNotes(markdown: string, repoNames: string[]): { repos: Record<string, string> | null; problems: string[] } {
  const problems: string[] = []
  const repos: Record<string, string> = {}
  for (const [heading, lines] of sections(markdown)) {
    if (heading === '') continue
    if (!repoNames.includes(heading)) {
      problems.push(`"## ${heading}" isn't one of this project's repos (${repoNames.join(', ')})`)
      continue
    }
    const text = lines.join('\n').trim()
    const parts = new Map<string, string[]>()
    let current = ''
    for (const line of lines) {
      const sub = line.match(/^###\s+(.+?)\s*$/)
      if (sub) parts.set((current = sub[1]), [])
      else parts.get(current)?.push(line)
    }
    for (const sub of NOTES_HEADINGS) if (!parts.has(sub)) problems.push(`${heading}: missing the "### ${sub}" heading`)
    if (parts.has('Start here') && bullets(parts.get('Start here')).length === 0) problems.push(`${heading}: Start here has no changes in it`)
    repos[heading] = text
  }
  if (Object.keys(repos).length === 0 && problems.length === 0) problems.push('No repo has a "## <repo>" section')
  return { repos: problems.length === 0 ? repos : null, problems }
}

export interface CiFix {
  pr: string
  check: string
  attempt: number
  result: 'fixed' | 'needs-you'
  cause: string
  files: string[]
  note: string
}

export function parseCiFix(text: string, expected: { pr: string; check: string; attempt: number }): { fix: CiFix | null; problems: string[] } {
  const { value, problem } = parseJson(text)
  if (problem) return { fix: null, problems: [problem] }
  if (!isObject(value)) return { fix: null, problems: ['It should be a JSON object'] }
  const problems: string[] = []
  if (value.result !== 'fixed' && value.result !== 'needs-you') problems.push('result must be "fixed" or "needs-you"')
  if (value.pr !== expected.pr) problems.push(`pr should be "${expected.pr}"`)
  if (value.check !== expected.check) problems.push(`check should be "${expected.check}"`)
  if (value.attempt !== expected.attempt) problems.push(`attempt should be ${expected.attempt}`)
  if (typeof value.cause !== 'string' || !value.cause.trim()) problems.push('cause is missing')
  const files = Array.isArray(value.files) ? value.files.map(String) : []
  if (value.result === 'fixed' && files.length === 0) problems.push('A fix must list the files it changed')
  if (value.result === 'needs-you' && files.length > 0) problems.push('needs-you must not list changed files')
  const fix: CiFix = { pr: String(value.pr), check: String(value.check), attempt: Number(value.attempt), result: value.result === 'fixed' ? 'fixed' : 'needs-you', cause: String(value.cause ?? ''), files, note: String(value.note ?? '') }
  return { fix: problems.length === 0 ? fix : null, problems }
}
