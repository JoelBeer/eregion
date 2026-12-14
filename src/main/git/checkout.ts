import type { CheckoutStatus, SwitchRequest, SwitchResult } from '@shared/git'
import type { Runner } from '../runner'
import { gitIn } from '../workspace/git'
import { hasOrigin } from './log'
import { parseWorktrees } from './refs'

export type CheckoutState = Omit<CheckoutStatus, 'repoId' | 'recent' | 'readers'>

/** `git status --porcelain=v2 --branch`: the branch, its upstream and ahead/behind, and what's changed. */
export function parseStatus(output: string): Omit<CheckoutState, 'operation'> {
  let branch: string | null = null
  let head: string | null = null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  let changed = 0
  let untracked = 0
  for (const line of output.split('\n')) {
    if (line.startsWith('# branch.oid ')) head = line.slice(13) === '(initial)' ? null : line.slice(13)
    else if (line.startsWith('# branch.head ')) branch = line.slice(14) === '(detached)' ? null : line.slice(14)
    else if (line.startsWith('# branch.upstream ')) upstream = line.slice(18)
    else if (line.startsWith('# branch.ab ')) {
      const match = line.match(/\+(\d+) -(\d+)/)
      if (match) [ahead, behind] = [Number(match[1]), Number(match[2])]
    } else if (/^[12u] /.test(line)) changed++
    else if (line.startsWith('? ')) untracked++
  }
  return { branch, head, upstream, ahead, behind, changed, untracked }
}

const OPERATIONS: [string, CheckoutState['operation']][] = [
  ['MERGE_HEAD', 'merge'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['BISECT_LOG', 'bisect']
]

export async function readCheckout(runner: Runner, path: string): Promise<CheckoutState> {
  const status = parseStatus(await gitIn(runner, path, ['status', '--porcelain=v2', '--branch'], 60_000))
  const script = `d=$(git rev-parse --git-dir) || exit 1; for f in ${OPERATIONS.map(([file]) => file).join(' ')}; do [ -e "$d/$f" ] && echo "$f"; done; true`
  const found = await runner.exec(['sh', '-c', script], { cwd: path })
  const first = found.stdout.split('\n').find(Boolean)
  const operation = OPERATIONS.find(([file]) => file === first)?.[1] ?? null
  return { ...status, operation }
}

const OPERATION_WORDS: Record<NonNullable<CheckoutState['operation']>, string> = {
  merge: 'a merge',
  rebase: 'a rebase',
  'cherry-pick': 'a cherry-pick',
  revert: 'a revert',
  bisect: 'a bisect'
}

function files(count: number): string {
  return `${count} changed file${count === 1 ? '' : 's'}`
}

/** A name git will take for a branch. */
async function checkBranchName(runner: Runner, path: string, name: string): Promise<void> {
  if (!name.trim() || name.startsWith('-') || (await runner.exec(['git', 'check-ref-format', '--branch', name], { cwd: path })).code !== 0) {
    throw new Error(`"${name}" can't be a branch name`)
  }
}

/**
 * Switches the checkout's branch. Refuses with changed files unless `stash` (they're stashed with a message
 * saying where they came from, untracked files included, and left there), during a merge or rebase, and for a
 * branch checked out in another worktree.
 */
export async function switchBranch(runner: Runner, path: string, repoName: string, request: SwitchRequest, stash: boolean): Promise<SwitchResult> {
  const state = await readCheckout(runner, path)
  if (state.operation) throw new Error(`${repoName} is in the middle of ${OPERATION_WORDS[state.operation]}. Finish or abort it first.`)
  const target = request.kind === 'branch' ? request.branch : request.kind === 'create' ? request.name : request.remoteBranch.split('/').slice(1).join('/')
  if (request.kind === 'branch' && target === state.branch) return { branch: target, stashed: null }
  if (request.kind !== 'create') {
    const elsewhere = parseWorktrees(await gitIn(runner, path, ['worktree', 'list', '--porcelain'])).get(target)
    if (elsewhere && request.kind === 'branch') throw new Error(`${target} is checked out in another worktree (${elsewhere}), so it can't be checked out here too.`)
  }
  if (request.kind === 'create') await checkBranchName(runner, path, request.name)
  if (request.kind === 'track' && (await runner.exec(['git', 'rev-parse', '--verify', '--quiet', `refs/heads/${target}`], { cwd: path })).code === 0) {
    // A local branch of that name already exists: switch to it rather than make another.
    return switchBranch(runner, path, repoName, { kind: 'branch', branch: target }, stash)
  }

  let stashed: string | null = null
  if (state.changed > 0) {
    if (!stash) throw new Error(`Your checkout of ${repoName} has ${files(state.changed)}. Commit them, or stash them and switch.`)
    stashed = `Eregion: before switching to ${target}`
    await gitIn(runner, path, ['stash', 'push', '--include-untracked', '-m', stashed])
  }
  const args =
    request.kind === 'branch' ? ['switch', request.branch] : request.kind === 'track' ? ['switch', '--track', request.remoteBranch] : ['switch', '-c', request.name, request.from]
  const result = await runner.exec(['git', ...args], { cwd: path, timeoutMs: 120_000 })
  if (result.code !== 0) {
    const reason = (result.stderr || result.stdout).trim()
    throw new Error(stashed ? `${reason}\nYour changes are in the stash as "${stashed}".` : reason)
  }
  return { branch: target, stashed }
}

/** Fetches origin's branches and tags. Tags deleted on origin are kept here. */
export async function fetchOrigin(runner: Runner, path: string): Promise<void> {
  if (!(await hasOrigin(runner, path))) throw new Error("This repo has no origin to fetch from")
  await gitIn(runner, path, ['fetch', 'origin', '--prune', '--tags'], 300_000)
}

/** Brings the checkout's branch up to its upstream, fast-forward only. */
export async function pullFastForward(runner: Runner, path: string): Promise<string> {
  const state = await readCheckout(runner, path)
  if (!state.branch) throw new Error("The checkout isn't on a branch")
  if (!state.upstream) throw new Error(`${state.branch} has no upstream to pull from`)
  if (state.operation) throw new Error(`The checkout is in the middle of ${OPERATION_WORDS[state.operation]}`)
  if (state.behind === 0) return `${state.branch} is up to date with ${state.upstream}`
  if (state.ahead > 0) throw new Error(`${state.branch} and ${state.upstream} have both moved on (${state.ahead} ahead, ${state.behind} behind), so it can't be fast-forwarded. Merge or rebase it yourself.`)
  const result = await runner.exec(['git', 'merge', '--ff-only', '@{u}'], { cwd: path, timeoutMs: 120_000 })
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim())
  return `Pulled ${state.behind} commit${state.behind === 1 ? '' : 's'} into ${state.branch}`
}
