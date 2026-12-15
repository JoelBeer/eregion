import type { Runner } from '../runner'

export class GitError extends Error {}

export async function gitIn(runner: Runner, cwd: string, args: string[], timeoutMs = 120_000): Promise<string> {
  const result = await runner.exec(['git', ...args], { cwd, timeoutMs })
  if (result.code !== 0) {
    throw new GitError(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`)
  }
  return result.stdout.trim()
}

export async function gitOk(runner: Runner, cwd: string, args: string[]): Promise<boolean> {
  return (await runner.exec(['git', ...args], { cwd, timeoutMs: 60_000 })).code === 0
}

/**
 * The ref new work starts from: origin/<branch> after a fetch, or the local branch when the
 * repo has no origin or the fetch fails (offline). Returns the ref and whether the fetch worked.
 */
export async function baseRef(runner: Runner, mainPath: string, branch: string): Promise<{ ref: string; fetched: boolean }> {
  let fetched = false
  if (await gitOk(runner, mainPath, ['remote', 'get-url', 'origin'])) {
    fetched = (await runner.exec(['git', 'fetch', '--prune', 'origin', branch], { cwd: mainPath, timeoutMs: 120_000 })).code === 0
  }
  if (await gitOk(runner, mainPath, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])) {
    return { ref: `origin/${branch}`, fetched }
  }
  return { ref: branch, fetched }
}

/**
 * The path with its symlinks resolved, the way git lists worktrees: on macOS a temp folder under /var is
 * /private/var to git. A path that doesn't exist yet keeps its missing end on its nearest existing folder.
 */
export async function physicalPath(runner: Runner, path: string): Promise<string> {
  const script = 'p=$1; rest=; while [ ! -d "$p" ] && [ "$p" != / ] && [ "$p" != . ]; do rest=/$(basename "$p")$rest; p=$(dirname "$p"); done; printf %s "$(cd "$p" && pwd -P)$rest"'
  const result = await runner.exec(['sh', '-c', script, 'sh', path])
  return result.code === 0 && result.stdout.trim() ? result.stdout.trim().replace(/^\/\//, '/') : path
}

/** Whether git has a worktree at `path`, however the path reaches it. */
async function isWorktree(runner: Runner, mainPath: string, path: string): Promise<boolean> {
  const known = await worktreePaths(runner, mainPath)
  return known.includes(path) || known.includes(await physicalPath(runner, path))
}

/** Worktree paths git knows about for a repo. */
export async function worktreePaths(runner: Runner, mainPath: string): Promise<string[]> {
  const output = await gitIn(runner, mainPath, ['worktree', 'list', '--porcelain'])
  return output
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
}

export async function branchExists(runner: Runner, mainPath: string, branch: string): Promise<boolean> {
  return gitOk(runner, mainPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
}

/**
 * Makes sure a worktree exists at `path`: on `branch` (created from `base` when new), or detached
 * at `base` when `branch` is null. An existing worktree is reused, and a detached one is switched
 * onto the branch when the ticket now needs to change that repo.
 */
export async function ensureWorktree(runner: Runner, mainPath: string, path: string, base: string, branch: string | null): Promise<'created' | 'reused' | 'switched'> {
  if (await isWorktree(runner, mainPath, path)) {
    if (!branch) return 'reused'
    const current = await gitIn(runner, path, ['branch', '--show-current'])
    if (current === branch) return 'reused'
    if (await branchExists(runner, mainPath, branch)) {
      await gitIn(runner, path, ['switch', branch])
    } else {
      await gitIn(runner, path, ['switch', '-c', branch])
    }
    return 'switched'
  }
  await gitIn(runner, mainPath, ['worktree', 'prune'])
  if (!branch) {
    await gitIn(runner, mainPath, ['worktree', 'add', '--detach', path, base])
  } else if (await branchExists(runner, mainPath, branch)) {
    await gitIn(runner, mainPath, ['worktree', 'add', path, branch])
  } else {
    await gitIn(runner, mainPath, ['worktree', 'add', '-b', branch, path, base])
  }
  return 'created'
}

export async function removeWorktree(runner: Runner, mainPath: string, path: string): Promise<void> {
  if (await isWorktree(runner, mainPath, path)) {
    await gitIn(runner, mainPath, ['worktree', 'remove', '--force', path])
  }
  await gitIn(runner, mainPath, ['worktree', 'prune'])
}

/** Files changed in a worktree, as `git status --porcelain` lines. */
export async function changedFiles(runner: Runner, path: string): Promise<string[]> {
  const output = await gitIn(runner, path, ['status', '--porcelain'])
  return output ? output.split('\n') : []
}

/** Throws away uncommitted changes in a worktree, including new files. */
export async function discardChanges(runner: Runner, path: string): Promise<void> {
  await gitIn(runner, path, ['reset', '--hard', '--quiet'])
  await gitIn(runner, path, ['clean', '-fdq'])
}

/** Commits everything in a worktree. Returns the new commit's short sha, or null when there was nothing to commit. */
export async function commitAll(runner: Runner, path: string, subject: string, body: string): Promise<string | null> {
  await gitIn(runner, path, ['add', '-A'])
  if ((await runner.exec(['git', 'diff', '--cached', '--quiet'], { cwd: path })).code === 0) return null
  const args = ['commit', '--quiet', '-m', subject]
  if (body.trim()) args.push('-m', body.trim())
  await gitIn(runner, path, args)
  return gitIn(runner, path, ['rev-parse', '--short', 'HEAD'])
}

export async function hasOrigin(runner: Runner, path: string): Promise<boolean> {
  return gitOk(runner, path, ['remote', 'get-url', 'origin'])
}

/**
 * Brings a ticket branch up to date with the same branch on origin, which CI or a person may have pushed to
 * (a linter's fix commit, say). Commits only the worktree has aren't pushed yet, so they're replayed on top:
 * this rebase never needs a force push. Uncommitted work is stashed and put back. Does nothing when the branch
 * isn't on origin yet or the fetch fails (offline). A rebase that conflicts is aborted, so the worktree is unchanged.
 * Returns what changed, or null when nothing did.
 */
export async function syncWithOrigin(runner: Runner, path: string, branch: string): Promise<string | null> {
  if (!(await hasOrigin(runner, path))) return null
  const fetched = await runner.exec(['git', 'fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { cwd: path, timeoutMs: 120_000 })
  if (fetched.code !== 0) return null
  const remote = `origin/${branch}`
  const behind = Number(await gitIn(runner, path, ['rev-list', '--count', `HEAD..${remote}`]))
  if (behind === 0) return null
  const ahead = Number(await gitIn(runner, path, ['rev-list', '--count', `${remote}..HEAD`]))
  const count = (n: number): string => `${n} ${n === 1 ? 'commit' : 'commits'}`
  const result = await runner.exec(['git', 'rebase', '--autostash', '--quiet', remote], { cwd: path, timeoutMs: 120_000 })
  if (result.code !== 0) {
    await runner.exec(['git', 'rebase', '--abort'], { cwd: path })
    throw new GitError(`${remote} has ${count(behind)} this worktree doesn't, and its own ${count(ahead)} don't rebase cleanly onto them, so nothing changed: ${(result.stdout || result.stderr).trim().split('\n').slice(-6).join(' ')}`)
  }
  return ahead === 0 ? `pulled ${count(behind)} from ${remote}` : `pulled ${count(behind)} from ${remote} and rebased ${count(ahead)} on top`
}

/** Pushes the branch to origin, setting upstream. Never forces. */
export async function pushBranch(runner: Runner, path: string, branch: string): Promise<void> {
  await gitIn(runner, path, ['push', '--quiet', '-u', 'origin', branch], 180_000)
}

/**
 * Brings a worktree up to date with its base: merges the base into the ticket branch (never a
 * rebase, since the branch may already be pushed), or moves a read-only worktree to the base.
 * Uncommitted work is left alone. A merge that conflicts is aborted, so the worktree is unchanged.
 */
export async function updateFromBase(runner: Runner, path: string, ref: string, onTicketBranch: boolean): Promise<string> {
  const behind = Number(await gitIn(runner, path, ['rev-list', '--count', `HEAD..${ref}`]))
  if (behind === 0) return `already up to date with ${ref}`
  const commits = `${behind} ${behind === 1 ? 'commit' : 'commits'}`
  if (!onTicketBranch) {
    await gitIn(runner, path, ['checkout', '--quiet', '--detach', ref])
    return `moved to ${ref} (${commits})`
  }
  const result = await runner.exec(['git', 'merge', '--no-edit', ref], { cwd: path, timeoutMs: 120_000 })
  if (result.code !== 0) {
    await runner.exec(['git', 'merge', '--abort'], { cwd: path })
    throw new GitError(`${ref} doesn't merge cleanly into this ticket's branch, so nothing changed: ${(result.stdout || result.stderr).trim().split('\n').slice(-6).join(' ')}`)
  }
  return `merged ${commits} from ${ref}`
}

/**
 * The files a ticket has added or changed in a worktree, to open in an editor: on its branch since the base,
 * and not yet committed (new files too). Deleted files are left out, since there's nothing to open.
 */
export async function filesToReview(runner: Runner, path: string, base: string): Promise<string[]> {
  const committed = await gitIn(runner, path, ['diff', '--name-only', '--diff-filter=d', `${base}...HEAD`], 60_000)
  const status = await runner.exec(['git', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: path, timeoutMs: 60_000 })
  if (status.code !== 0) throw new GitError(`git status failed: ${(status.stderr || status.stdout).trim()}`)
  const uncommitted: string[] = []
  const entries = status.stdout.split('\0')
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry.length < 4) continue
    const code = entry.slice(0, 2)
    // A rename or copy is followed by the path it came from.
    if (code.includes('R') || code.includes('C')) index++
    if (!code.includes('D')) uncommitted.push(entry.slice(3))
  }
  return [...new Set([...committed.split('\n'), ...uncommitted].map((file) => file.trim()).filter(Boolean))]
}

/** The diff of the ticket branch against its base, for the Diff tab. */
export async function branchDiff(runner: Runner, path: string, base: string, head = 'HEAD'): Promise<string> {
  return gitIn(runner, path, ['diff', '--no-color', '--find-renames', ...diffRange(base, head)], 60_000)
}

/** `base...head`, or the two as they are when base is git's empty tree (a first commit), which has no merge base. */
function diffRange(base: string, head: string): string[] {
  return base === EMPTY_TREE_SHA ? [base, head] : [`${base}...${head}`]
}

const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** Where the branch left its base: the left side of `base...HEAD`, which is what the Diff tab compares against. */
export async function mergeBase(runner: Runner, path: string, base: string, head = 'HEAD'): Promise<string> {
  if (base === EMPTY_TREE_SHA) return base
  return gitIn(runner, path, ['merge-base', base, head], 60_000)
}

/** The blob and size of each file at a commit; files missing there are left out. One git call, paths on stdin. */
export async function blobsAt(runner: Runner, path: string, rev: string, files: string[]): Promise<Map<string, { blob: string; size: number }>> {
  const blobs = new Map<string, { blob: string; size: number }>()
  const wanted = files.filter((file) => !file.includes('\n'))
  if (wanted.length === 0) return blobs
  const result = await runner.exec(['git', 'cat-file', '--batch-check'], { cwd: path, timeoutMs: 60_000, input: wanted.map((file) => `${rev}:${file}`).join('\n') + '\n' })
  if (result.code !== 0) throw new GitError(`git cat-file failed: ${(result.stderr || result.stdout).trim()}`)
  const lines = result.stdout.split('\n')
  wanted.forEach((file, index) => {
    const match = lines[index]?.match(/^([0-9a-f]{40,64}) blob (\d+)$/)
    if (match) blobs.set(file, { blob: match[1], size: Number(match[2]) })
  })
  return blobs
}

/** A file's content at a commit, untrimmed; null when it isn't there. */
export async function fileAt(runner: Runner, path: string, rev: string, file: string): Promise<string | null> {
  const result = await runner.exec(['git', 'show', `${rev}:${file}`], { cwd: path, timeoutMs: 60_000 })
  return result.code === 0 ? result.stdout : null
}

/** The files `.gitattributes` marks linguist-generated. Paths go on stdin, so long lists are fine. */
export async function generatedByAttributes(runner: Runner, path: string, files: string[]): Promise<Set<string>> {
  const generated = new Set<string>()
  if (files.length === 0) return generated
  const result = await runner.exec(['git', 'check-attr', '--stdin', '-z', 'linguist-generated'], { cwd: path, timeoutMs: 60_000, input: files.join('\0') + '\0' })
  if (result.code !== 0) return generated
  const parts = result.stdout.split('\0')
  for (let index = 0; index + 2 < parts.length; index += 3) {
    if (parts[index + 2] === 'set' || parts[index + 2] === 'true') generated.add(parts[index])
  }
  return generated
}

/**
 * The branch a sub-issue's ticket branch starts from: its parent's feature branch when that is on origin, or
 * when the parent is yours, in which case Eregion first creates it on origin from the default branch. A parent
 * that isn't yours and has no branch yet gives the default branch: Eregion never makes a branch for someone else.
 * Without an origin, local branches stand in for origin's.
 */
export async function parentBase(runner: Runner, mainPath: string, options: { parentBranch: string; defaultBranch: string; create: boolean }): Promise<{ branch: string; created: boolean }> {
  const { parentBranch, defaultBranch, create } = options
  if (await hasOrigin(runner, mainPath)) {
    const listed = await runner.exec(['git', 'ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${parentBranch}`], { cwd: mainPath, timeoutMs: 60_000 })
    if (listed.code === 0) return { branch: parentBranch, created: false }
    // 2 is ls-remote's "no such branch"; anything else (offline, no access) isn't an answer.
    if (listed.code !== 2) throw new GitError(`Couldn't check origin for the parent's branch ${parentBranch}: ${(listed.stderr || listed.stdout).trim()}`)
    if (!create) return { branch: defaultBranch, created: false }
    const { ref } = await baseRef(runner, mainPath, defaultBranch)
    await gitIn(runner, mainPath, ['push', 'origin', `${ref}:refs/heads/${parentBranch}`])
    return { branch: parentBranch, created: true }
  }
  if (await branchExists(runner, mainPath, parentBranch)) return { branch: parentBranch, created: false }
  if (!create) return { branch: defaultBranch, created: false }
  await gitIn(runner, mainPath, ['branch', parentBranch, defaultBranch])
  return { branch: parentBranch, created: true }
}
