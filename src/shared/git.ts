/** What the Git screen reads from a repo: its branches, tags and their families (plan 6). */
import type { Palette } from './robot'

export interface TagFamily {
  /** The tag with `…` for its version (`v…`), or the whole name when it has none. */
  family: string
  colour: Palette
  /** You picked this colour, rather than Eregion handing it out. */
  chosen: boolean
}

export interface GitBranch {
  name: string
  sha: string
  /** Checked out in this repo's own checkout. */
  current: boolean
  /** Its upstream (`origin/main`), if it has one. */
  upstream: string | null
  ahead: number
  behind: number
  /** Its upstream was deleted on origin. */
  upstreamGone: boolean
  /** Its last commit's date, in unix seconds. */
  date: number
  subject: string
  /** Checked out in another worktree (a ticket's), so it can't be switched to here. */
  worktree: string | null
  /** The ticket whose branch this is, when it's one of the project's tickets. */
  ticketKey: string | null
}

export interface GitRemoteBranch {
  /** `origin/feature/invoices` */
  name: string
  sha: string
  date: number
  subject: string
}

export interface GitTag {
  name: string
  /** The commit it points at (peeled, for annotated tags). */
  sha: string
  annotated: boolean
  /** When it was tagged (annotated) or its commit's date (lightweight), in unix seconds. */
  date: number
  /** The annotation's first line, or the commit's subject for a lightweight tag. */
  subject: string
  family: string
  /** The version as written (`1.54.6`), or null. */
  version: string | null
  prerelease: string | null
}

export interface RepoFamily extends TagFamily {
  /** Tags of this family in this repo. */
  count: number
}

export interface GitRefs {
  repoId: number
  /** The checkout's branch, or null when it's on no branch (detached, or a new repo with no commits). */
  branch: string | null
  /** The checkout's commit, or null in a repo with no commits. */
  head: string | null
  branches: GitBranch[]
  remotes: GitRemoteBranch[]
  /** Newest first. */
  tags: GitTag[]
  /** This repo's families, most tags first, each with its project-wide colour. */
  families: RepoFamily[]
  /** The family "since" lines use: the chosen one, or the one with the most tags. */
  releaseFamily: string | null
  releaseFamilyChosen: boolean
}

export interface GitCommit {
  sha: string
  /** First parent first. */
  parents: string[]
  author: string
  email: string
  /** Author date, in unix seconds. */
  date: number
  subject: string
}

/** Which commits the graph shows. */
export type LogScope = { kind: 'all' } | { kind: 'local' } | { kind: 'head' } | { kind: 'ref'; ref: string }

/** Where a commit sits against one tag family. */
export interface TagPlace {
  family: string
  /** The highest-versioned release of the family the commit comes after (or is). */
  since: string | null
  /** Commits after `since` up to and including this one. */
  sinceCount: number | null
  /** The lowest-versioned release of the family that contains the commit. */
  firstIn: string | null
}

export interface GitFileChange {
  path: string
  oldPath: string | null
  /** A, M, D, R (renamed), C (copied) or T (type changed), as git reports it. */
  status: string
}

export interface GitCommitDetail extends GitCommit {
  /** The whole message, subject included. */
  message: string
  committer: string
  /** Against its first parent (against nothing for the first commit). */
  files: GitFileChange[]
  /** Where it sits against the repo's release family (empty when the repo has no tags). Tags on the commit itself come from the refs. */
  places: TagPlace[]
}

export interface GitTagDetail {
  name: string
  sha: string
  annotated: boolean
  /** Who made an annotated tag; null for a lightweight one. */
  tagger: string | null
  date: number
  /** The annotation, or the commit's subject for a lightweight tag. */
  message: string
  /** The previous tag in its family, with the commits between them. */
  previous: { name: string; count: number } | null
  /** Whether origin has this tag; null when the repo has no origin. */
  onOrigin: boolean | null
}

export interface ComparePr {
  number: number
  /** From GitHub, or else from its commit (the squash subject, or "Merged from <branch>"). */
  title: string | null
  author: string | null
  url: string | null
  ticketId: number | null
  ticketKey: string | null
}

export interface GitCompare {
  repoId: number
  from: string
  to: string
  fromSha: string
  toSha: string
  /** Newest first, at most 500. */
  commits: GitCommit[]
  truncated: boolean
  /** All the commits between, even past the 500 shown. */
  commitCount: number
  filesChanged: number
  pullRequests: ComparePr[]
  /** Tickets of this project named in the commits or their branches. */
  tickets: { id: number; key: string; title: string }[]
  /** Why GitHub couldn't be asked for the PRs' titles, if it couldn't. */
  githubError: string | null
}

export interface CheckoutStatus {
  repoId: number
  branch: string | null
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  /** Tracked files changed, staged or not. These stop a switch. */
  changed: number
  untracked: number
  /** A merge, rebase, cherry-pick, revert or bisect in progress. */
  operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect' | null
  /** Branches you've switched to here, newest first. */
  recent: string[]
  /** What else reads this checkout's files, to say before a switch. */
  readers: string[]
}

export type SwitchRequest = { kind: 'branch'; branch: string } | { kind: 'track'; remoteBranch: string } | { kind: 'create'; name: string; from: string }

export interface SwitchResult {
  branch: string
  /** The stash message, when your changes were stashed first. */
  stashed: string | null
}

export interface TagCheck {
  /** Why the name can't be used ("v1.54.7 is already a tag"), or null. */
  problem: string | null
  /** The highest tag of the name's family other than this one, and the commits from it to this commit. */
  previous: { name: string; count: number } | null
  /** Set when the commit doesn't come after the family's highest tag. */
  notAfter: string | null
  hasOrigin: boolean
  /** Whether the commit is on an origin branch already. */
  onOrigin: boolean
  /** GitHub workflows at this commit that a push of this tag starts. */
  workflows: { file: string; patterns: string[] }[]
  /** The tag a GitHub release's notes start from. */
  releaseFrom: string | null
}

export interface NewTag {
  sha: string
  name: string
  message: string
  push: boolean
  release: boolean
}

export interface CreatedTag {
  name: string
  pushed: boolean
  pushError: string | null
  releaseUrl: string | null
  releaseError: string | null
}

export interface DeletedTags {
  /** Deleted from this checkout. */
  deleted: string[]
  /** Deleted from origin (GitHub). */
  deletedFromOrigin: string[]
  /** Why origin refused, when it did; the tags it still has were left here too. */
  originError: string | null
}

export interface TicketGitCommit extends GitCommit {
  /** On the ticket's branch, on the base since the branch point, or the branch point itself. */
  side: 'branch' | 'base' | 'point'
  /** The stage that made it, from its subject ("Build pass 2", "CI fix 1"). */
  stage: string | null
}

export interface TicketGitRepo {
  repo: string
  repoId: number
  base: string
  branch: string
  /** Why it couldn't be read ("No branch yet"), or null. */
  error: string | null
  branchPoint: string | null
  /** The release tag the branch point comes after. */
  since: string | null
  /** Commits on the base since the branch point. */
  baseAhead: number
  commits: TicketGitCommit[]
}

/** Where a review's PR branch sits: into its base, so many commits after the last release. */
export interface ReviewGitPlace {
  since: string | null
  count: number | null
}

/** What the Files screen shows: a branch, tag or commit resolved to its commit. */
export interface BrowseRef {
  repoId: number
  /** As asked for (a branch, tag or sha), or null for your checkout's current commit. */
  ref: string | null
  sha: string
  /** `browse:<repoId>:<sha>`, for reading files and following the code. */
  subject: string
  /** Whether a language server can follow the code: only when your checkout is on this commit. */
  navigable: boolean
  /** Your checkout's branch, or null when it's on no branch. */
  checkoutBranch: string | null
  /** Your checkout's commit. */
  checkoutSha: string | null
  /** Files changed in your checkout, which a language server reads as they are on disk. */
  checkoutChanged: number
}

/** The diff of one commit against its first parent. */
export function commitSubject(repoId: number, sha: string): string {
  return `commit:${repoId}:${sha}`
}

/** The diff between two branches, tags or commits (from where `to` left `from`, as for a branch). */
export function compareSubject(repoId: number, from: string, to: string): string {
  return `compare:${repoId}:${encodeURIComponent(from)}..${encodeURIComponent(to)}`
}

/** The files of a repo at one commit, for the Files screen. */
export function browseSubject(repoId: number, sha: string): string {
  return `browse:${repoId}:${sha}`
}

export type GitSubject = { kind: 'commit'; repoId: number; sha: string } | { kind: 'compare'; repoId: number; from: string; to: string } | { kind: 'browse'; repoId: number; sha: string }

/** A commit, compare or browse subject, or null for any other (a ticket's, a review's). */
export function parseGitSubject(subject: string): GitSubject | null {
  const commit = subject.match(/^commit:(\d+):([0-9a-fA-F]{4,64})$/)
  if (commit) return { kind: 'commit', repoId: Number(commit[1]), sha: commit[2] }
  const browse = subject.match(/^browse:(\d+):([0-9a-fA-F]{4,64})$/)
  if (browse) return { kind: 'browse', repoId: Number(browse[1]), sha: browse[2] }
  // Git names can't hold "..", so the first one splits from and to.
  const compare = subject.match(/^compare:(\d+):(.+)$/)
  const split = compare ? compare[2].indexOf('..') : -1
  if (compare && split > 0) return { kind: 'compare', repoId: Number(compare[1]), from: decodeURIComponent(compare[2].slice(0, split)), to: decodeURIComponent(compare[2].slice(split + 2)) }
  return null
}
