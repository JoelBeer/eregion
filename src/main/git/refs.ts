import type { GitBranch, GitRemoteBranch, GitTag } from '@shared/git'
import { compareTags, parseTag } from '@shared/tags'
import type { Runner } from '../runner'
import { gitIn } from '../workspace/git'

export interface RepoRefs {
  branch: string | null
  head: string | null
  /** Without ticket keys, which need the project's tickets. */
  branches: Omit<GitBranch, 'ticketKey'>[]
  remotes: GitRemoteBranch[]
  tags: GitTag[]
}

const SEP = '\x1f'
const FIELDS = ['%(refname)', '%(objectname)', '%(objecttype)', '%(*objectname)', '%(upstream:short)', '%(upstream:track)', '%(creatordate:unix)', '%(HEAD)', '%(symref)', '%(subject)']

/** `[ahead 2, behind 3]`, `[gone]` or nothing, as for-each-ref prints an upstream's track. */
export function parseTrack(track: string): { ahead: number; behind: number; gone: boolean } {
  return {
    ahead: Number(track.match(/ahead (\d+)/)?.[1] ?? 0),
    behind: Number(track.match(/behind (\d+)/)?.[1] ?? 0),
    gone: track.includes('gone')
  }
}

/** Branches checked out in worktrees, from `git worktree list --porcelain`: branch name → worktree path. */
export function parseWorktrees(output: string): Map<string, string> {
  const branches = new Map<string, string>()
  for (const entry of output.split(/\n\s*\n/)) {
    const path = entry.match(/^worktree (.+)$/m)?.[1]
    const branch = entry.match(/^branch refs\/heads\/(.+)$/m)?.[1]
    if (path && branch) branches.set(branch, path)
  }
  return branches
}

/**
 * A repo's branches, origin's branches and tags, read in one `git for-each-ref`, plus which branches are
 * checked out in other worktrees (a ticket's). Nothing is fetched.
 */
export async function readRefs(runner: Runner, path: string): Promise<RepoRefs> {
  const [output, worktrees, branch, head] = await Promise.all([
    gitIn(runner, path, ['for-each-ref', `--format=${FIELDS.join(SEP)}`, 'refs/heads', 'refs/remotes', 'refs/tags']),
    gitIn(runner, path, ['worktree', 'list', '--porcelain']).catch(() => ''),
    runner.exec(['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: path }).then((result) => (result.code === 0 ? result.stdout.trim() : null)),
    runner.exec(['git', 'rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: path }).then((result) => (result.code === 0 ? result.stdout.trim() : null))
  ])
  const elsewhere = parseWorktrees(worktrees)
  const branches: RepoRefs['branches'] = []
  const remotes: GitRemoteBranch[] = []
  const tags: GitTag[] = []
  for (const line of output.split('\n')) {
    if (!line) continue
    const [refname, object, type, peeled, upstream, track, date, current, symref, subject] = line.split(SEP)
    if (symref) continue // origin/HEAD
    if (refname.startsWith('refs/heads/')) {
      const name = refname.slice('refs/heads/'.length)
      const { ahead, behind, gone } = parseTrack(track)
      branches.push({
        name,
        sha: object,
        current: current === '*',
        upstream: upstream || null,
        ahead,
        behind,
        upstreamGone: gone,
        date: Number(date),
        subject,
        // A branch is checked out in one worktree at most, so the current branch's is this checkout.
        worktree: current === '*' ? null : (elsewhere.get(name) ?? null)
      })
    } else if (refname.startsWith('refs/remotes/')) {
      const name = refname.slice('refs/remotes/'.length)
      if (!name.includes('/')) continue
      remotes.push({ name, sha: object, date: Number(date), subject })
    } else if (refname.startsWith('refs/tags/')) {
      const name = refname.slice('refs/tags/'.length)
      const parsed = parseTag(name)
      const annotated = type === 'tag'
      tags.push({
        name,
        sha: annotated ? peeled || object : object,
        annotated,
        date: Number(date),
        subject,
        family: parsed.family,
        version: parsed.versionText,
        prerelease: parsed.prerelease
      })
    }
  }
  branches.sort((a, b) => Number(b.current) - Number(a.current) || b.date - a.date || (a.name < b.name ? -1 : 1))
  remotes.sort((a, b) => b.date - a.date || (a.name < b.name ? -1 : 1))
  // Tags made in the same second (a script tagging several) fall back to version order, highest first.
  tags.sort((a, b) => b.date - a.date || compareTags(parseTag(b.name), parseTag(a.name)))
  return { branch, head, branches, remotes, tags }
}
