import type { GitCommit, GitCommitDetail, GitFileChange, GitTagDetail, LogScope, TagPlace } from '@shared/git'
import { compareTags, parseTag, previousTag, type ParsedTag } from '@shared/tags'
import type { Runner } from '../runner'
import { gitIn, gitOk } from '../workspace/git'

const FIELD = '\x1f'
const RECORD = '\x1e'
const FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%s'].join('%x1f') + '%x1e'
/** Git's empty tree, the "parent" of a repo's first commit. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export function parseCommits(output: string): GitCommit[] {
  return output
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ''))
    .filter(Boolean)
    .map((record) => {
      const [sha, parents, author, email, date, subject] = record.split(FIELD)
      return { sha, parents: parents ? parents.split(' ') : [], author, email, date: Number(date), subject: subject ?? '' }
    })
}

function scopeArgs(scope: LogScope): string[] {
  switch (scope.kind) {
    case 'all':
      return ['--branches', '--remotes', '--tags', 'HEAD']
    case 'local':
      return ['--branches', '--tags', 'HEAD']
    case 'head':
      return ['HEAD']
    case 'ref':
      if (scope.ref.startsWith('-')) throw new Error(`"${scope.ref}" isn't a branch or tag`)
      return [scope.ref, '--']
  }
}

/** A page of the graph, newest first in topological order, so a branch's commits stay together. */
export async function readLog(runner: Runner, path: string, scope: LogScope, skip: number, limit: number): Promise<GitCommit[]> {
  const result = await runner.exec(['git', 'log', '--topo-order', `--format=${FORMAT}`, `--skip=${skip}`, `-n`, String(limit), ...scopeArgs(scope)], { cwd: path, timeoutMs: 60_000 })
  if (result.code !== 0) {
    // A repo with no commits yet has no HEAD to start from.
    if (/does not have any commits|unknown revision|bad default revision/.test(result.stderr)) return []
    throw new Error(`git log failed: ${result.stderr.trim()}`)
  }
  return parseCommits(result.stdout)
}

/** Commits in `range` (anything git log takes), newest first. */
export async function logRange(runner: Runner, path: string, args: string[], limit: number): Promise<GitCommit[]> {
  return parseCommits(await gitIn(runner, path, ['log', '--topo-order', `--format=${FORMAT}`, '-n', String(limit), ...args, '--'], 60_000))
}

/** Resolves a branch, tag or sha to its commit. */
export async function resolveCommit(runner: Runner, path: string, ref: string): Promise<string> {
  if (ref.startsWith('-')) throw new Error(`"${ref}" isn't a branch, tag or commit`)
  const result = await runner.exec(['git', 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: path })
  if (result.code !== 0) throw new Error(`There's no branch, tag or commit called "${ref}" here`)
  return result.stdout.trim()
}

export async function countCommits(runner: Runner, path: string, range: string): Promise<number> {
  return Number(await gitIn(runner, path, ['rev-list', '--count', range]))
}

export async function isAncestor(runner: Runner, path: string, ancestor: string, of: string): Promise<boolean> {
  return gitOk(runner, path, ['merge-base', '--is-ancestor', ancestor, of])
}

export function parseNameStatus(output: string): GitFileChange[] {
  const parts = output.split('\0')
  if (parts.at(-1) === '') parts.pop()
  const files: GitFileChange[] = []
  for (let index = 0; index < parts.length; ) {
    const code = parts[index++].trim()
    if (!code) continue
    const status = code[0]
    if (status === 'R' || status === 'C') {
      const oldPath = parts[index++]
      const path = parts[index++]
      files.push({ path, oldPath, status })
    } else files.push({ path: parts[index++], oldPath: null, status })
  }
  return files
}

/** A commit's message, committer and files changed against its first parent. */
export async function readCommit(runner: Runner, path: string, sha: string): Promise<Omit<GitCommitDetail, 'places'>> {
  const full = await resolveCommit(runner, path, sha)
  const [header] = parseCommits(await gitIn(runner, path, ['show', '-s', `--format=${FORMAT}`, full]))
  const [message, committer] = await Promise.all([gitIn(runner, path, ['show', '-s', '--format=%B', full]), gitIn(runner, path, ['show', '-s', '--format=%cn', full])])
  const parent = header.parents[0] ?? EMPTY_TREE
  const files = parseNameStatus(await gitIn(runner, path, ['diff', '--name-status', '-z', '--find-renames', parent, full], 60_000))
  return { ...header, message, committer, files }
}

/** Releases first; pre-releases only when a family has no release around the commit. */
function pick(tags: ParsedTag[], highest: boolean): ParsedTag | null {
  const releases = tags.filter((tag) => tag.prerelease === null)
  const pool = (releases.length > 0 ? releases : tags).sort(compareTags)
  return (highest ? pool.at(-1) : pool[0]) ?? null
}

/**
 * Where a commit sits against each tag family: the release it comes after (with the commits since), and the
 * first release that contains it. The release family comes first; others only when they have a tag around it,
 * and not at all with `onlyRelease`.
 */
export async function tagPlaces(runner: Runner, path: string, sha: string, releaseFamily: string | null, onlyRelease = false): Promise<TagPlace[]> {
  const [merged, containing] = await Promise.all([
    gitIn(runner, path, ['tag', '--merged', sha]).then((out) => out.split('\n').filter(Boolean)),
    gitIn(runner, path, ['tag', '--contains', sha]).then((out) => out.split('\n').filter(Boolean))
  ])
  const byFamily = new Map<string, { before: ParsedTag[]; after: ParsedTag[] }>()
  const add = (name: string, side: 'before' | 'after'): void => {
    const tag = parseTag(name)
    if (!tag.version) return
    const entry = byFamily.get(tag.family) ?? { before: [], after: [] }
    entry[side].push(tag)
    byFamily.set(tag.family, entry)
  }
  merged.forEach((name) => add(name, 'before'))
  containing.forEach((name) => add(name, 'after'))
  if (releaseFamily && !byFamily.has(releaseFamily)) byFamily.set(releaseFamily, { before: [], after: [] })
  if (onlyRelease) for (const family of [...byFamily.keys()]) if (family !== releaseFamily) byFamily.delete(family)
  const places = await Promise.all(
    [...byFamily].map(async ([family, { before, after }]): Promise<TagPlace> => {
      const since = pick(before, true)
      // A tag on this very commit counts as both: it "comes after" nothing new and is first in itself.
      const firstIn = pick(after, false)
      return { family, since: since?.name ?? null, sinceCount: since ? await countCommits(runner, path, `${since.name}..${sha}`) : null, firstIn: firstIn?.name ?? null }
    })
  )
  return places.sort((a, b) => Number(b.family === releaseFamily) - Number(a.family === releaseFamily) || (a.family < b.family ? -1 : 1))
}

/** A tag's annotation, tagger and previous tag in its family. */
export async function readTag(runner: Runner, path: string, name: string, allTags: string[], hasOrigin: boolean): Promise<GitTagDetail> {
  if (name.startsWith('-')) throw new Error(`"${name}" isn't a tag`)
  const ref = `refs/tags/${name}`
  const line = await gitIn(runner, path, ['for-each-ref', '--format=%(objecttype)%1f%(taggername)%1f%(creatordate:unix)', ref])
  if (!line) throw new Error(`There's no tag called "${name}" here`)
  const [type, tagger, date] = line.split(FIELD)
  const annotated = type === 'tag'
  const sha = await resolveCommit(runner, path, ref)
  const message = annotated ? await gitIn(runner, path, ['for-each-ref', '--format=%(contents)', ref]) : await gitIn(runner, path, ['show', '-s', '--format=%s', sha])
  const previousName = previousTag(allTags, name)
  const previous = previousName ? { name: previousName, count: await countCommits(runner, path, `refs/tags/${previousName}..${ref}`) } : null
  let onOrigin: boolean | null = null
  if (hasOrigin) {
    const remote = await runner.exec(['git', 'ls-remote', '--tags', 'origin', ref], { cwd: path, timeoutMs: 30_000 })
    onOrigin = remote.code === 0 ? remote.stdout.trim() !== '' : null
  }
  return { name, sha, annotated, tagger: annotated ? tagger || null : null, date: Number(date), message: message.trim(), previous, onOrigin }
}

/** Origin's URL, or null when the repo has none. */
export async function hasOrigin(runner: Runner, path: string): Promise<boolean> {
  return gitOk(runner, path, ['remote', 'get-url', 'origin'])
}
