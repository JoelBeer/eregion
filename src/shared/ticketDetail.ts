import type { Environment } from './environment'
import type { Fix, ParsedBuildNotes, ParsedPlan, ParsedSpec, Review } from './outputs'
import type { StageConfig } from './pipeline'
import type { Progress } from './progress'
import type { ParsedChecks, Proof } from './proof'
import type { QuestionCard } from './questions'
import type { ParsedSlices } from './slices'
import type { RunSummary } from './runs'
import type { TicketCard } from './tickets'

export interface TicketDetail {
  card: TicketCard
  stages: StageConfig[]
  runs: RunSummary[]
  environment: Environment | null
  log: { ts: string; kind: string; message: string }[]
}

export interface TicketOutputs {
  dir: string
  plan: { markdown: string; parsed: ParsedPlan; blockers: string[]; /** What stops it closing as no change needed. */ noChangeBlockers: string[] } | null
  /** The planner's proposed split into sub-issues (slices.json), for a ticket that can be split. */
  slices: ParsedSlices | null
  /** The planner's questions as cards, from questions.json. Null when there's no file, or it can't be used: the questions then show as plain text. */
  questions: QuestionCard[] | null
  /** The current stage's steps, as its agent keeps them in progress.json. Null when it keeps none. */
  progress: Progress | null
  /** checks.md, when Plan writes one: the checks a Prove stage runs. */
  checks: { markdown: string; parsed: ParsedChecks } | null
  /** proof.json, from the Prove stage. `proof` is null while the file has problems. */
  proof: { text: string; proof: Proof | null; problems: string[] } | null
  /** spec.md, when the ticket has one. */
  spec: { markdown: string; parsed: ParsedSpec } | null
  buildNotes: { markdown: string; parsed: ParsedBuildNotes } | null
  review: { text: string; review: Review | null; problems: string[] } | null
  fixes: { text: string; fixes: Fix[] | null; problems: string[] } | null
  /** reviewer-notes.md, from Intelligent review. */
  reviewerNotes: string | null
  /** build-log.md, written once the PRs are open. */
  buildLog: string | null
  /** Each changed repo's PR description (pr-<repo>.md), by repo name. */
  prDescriptions: Record<string, string>
  /** Earlier versions kept in history/, newest last. */
  history: string[]
}

export type DiffStatus = 'added' | 'modified' | 'deleted' | 'renamed'

/** Whether you've read a file: `changed` when you marked it viewed and a later commit changed it. */
export type ViewedState = 'no' | 'yes' | 'changed'

/** Where reviewer-notes.md puts a file: under Start here, Worth a second look or Safe to skim. */
export type ReviewerNoteTag = 'start-here' | 'second-look' | 'skim'

export interface ParsedDiffFile {
  path: string
  /** The path it had at the base, for a renamed file. */
  oldPath: string | null
  status: DiffStatus
  binary: boolean
  additions: number
  deletions: number
  patch: string
}

export interface DiffFile extends ParsedDiffFile {
  /** Review issues this file's changes fix, from fixes.json. */
  fixes: { issueId: string; severity: string }[]
  /** The file's blob on the branch (`deleted` for a deleted file): what Mark as viewed records. */
  blob: string
  viewed: ViewedState
  /** Matches the generated-file rules or `.gitattributes`' linguist-generated. */
  generated: boolean
  /** Where reviewer-notes.md puts it, with its place in the notes (Start here files keep the notes' order). */
  note: { tag: ReviewerNoteTag; order: number } | null
}

export interface RepoDiff {
  repo: string
  branch: string | null
  base: string
  /** The commit the worktree is on: comments go on lines only when it's the PR's head. */
  head: string | null
  files: DiffFile[]
  error: string | null
}

/** Both sides of a changed file, for the diff editor. */
export interface DiffFileContents {
  /** The file at the merge base; null for an added file. */
  original: string | null
  /** The file on the branch; null for a deleted file. */
  modified: string | null
  /** Monaco's language id. */
  language: string
  /** Over the size limit or binary, so only the patch is shown. */
  tooLarge: boolean
  binary: boolean
}

/** The largest file the diff editor shows; bigger ones show their patch. */
export const DIFF_FILE_LIMIT = 1024 * 1024

/** Undoes git's quoting of unusual paths ("a/caf\303\251.txt"). */
function unquote(path: string): string {
  if (!path.startsWith('"')) return path
  const bytes: number[] = []
  const inner = path.slice(1, -1)
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index]
    if (char !== '\\') {
      bytes.push(...new TextEncoder().encode(char))
      continue
    }
    const next = inner[++index]
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(inner.slice(index, index + 3), 8))
      index += 2
    } else bytes.push(({ n: 10, t: 9, '"': 34, '\\': 92 } as Record<string, number>)[next] ?? next.charCodeAt(0))
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

/** Splits `git diff` output into files with their status and line counts. */
export function parseDiff(diff: string): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = []
  const chunks = diff.split(/^diff --git /m).filter((chunk) => chunk.trim())
  for (const chunk of chunks) {
    const lines = chunk.split('\n')
    const header = lines[0]
    let path: string | null = null
    let oldPath: string | null = null
    let status: DiffStatus = 'modified'
    let binary = false
    let additions = 0
    let deletions = 0
    let inHunk = false
    for (const line of lines.slice(1)) {
      if (!inHunk) {
        if (line.startsWith('new file mode')) status = 'added'
        else if (line.startsWith('deleted file mode')) status = 'deleted'
        else if (line.startsWith('rename from ')) oldPath = unquote(line.slice(12))
        else if (line.startsWith('rename to ')) {
          path = unquote(line.slice(10))
          status = 'renamed'
        } else if (line.startsWith('+++ ') && line !== '+++ /dev/null') path = unquote(line.slice(4)).replace(/^b\//, '')
        else if (line.startsWith('--- ') && line !== '--- /dev/null' && status === 'deleted') path ??= unquote(line.slice(4)).replace(/^a\//, '')
        else if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true
        else if (line.startsWith('@@')) inHunk = true
        continue
      }
      if (line.startsWith('+')) additions++
      else if (line.startsWith('-')) deletions++
    }
    const quoted = header.match(/ ("b\/.*")$/)?.[1]
    path ??= quoted ? unquote(quoted).slice(2) : (header.match(/ b\/(.+)$/)?.[1] ?? header)
    files.push({ path, oldPath: status === 'renamed' ? oldPath : null, status, binary, additions, deletions, patch: `diff --git ${chunk}` })
  }
  return files
}
