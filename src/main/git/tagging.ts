import type { CreatedTag, DeletedTags, NewTag, TagCheck } from '@shared/git'
import { compareTags, familyTags, parseTag } from '@shared/tags'
import { tagPushTriggers } from '@shared/workflows'
import type { Runner } from '../runner'
import { gitIn } from '../workspace/git'
import { countCommits, hasOrigin, isAncestor, resolveCommit } from './log'

async function tagNames(runner: Runner, path: string): Promise<string[]> {
  return (await gitIn(runner, path, ['tag', '--list'])).split('\n').filter(Boolean)
}

async function validName(runner: Runner, path: string, name: string): Promise<string | null> {
  if (!name.trim()) return 'Give the tag a name'
  if (name.startsWith('-') || (await runner.exec(['git', 'check-ref-format', `refs/tags/${name}`], { cwd: path })).code !== 0) return `"${name}" can't be a tag name`
  return null
}

/** The workflows at a commit that a push of this tag starts, from `.github/workflows`. */
export async function tagWorkflows(runner: Runner, path: string, sha: string, tag: string): Promise<{ file: string; patterns: string[] }[]> {
  const listed = await runner.exec(['git', 'ls-tree', '--name-only', `${sha}:.github/workflows`], { cwd: path })
  if (listed.code !== 0) return []
  const files = listed.stdout.split('\n').filter((file) => /\.ya?ml$/.test(file))
  const found: { file: string; patterns: string[] }[] = []
  for (const file of files) {
    const shown = await runner.exec(['git', 'show', `${sha}:.github/workflows/${file}`], { cwd: path })
    if (shown.code !== 0) continue
    const patterns = tagPushTriggers(shown.stdout, tag)
    if (patterns) found.push({ file, patterns })
  }
  return found
}

/** What creating this tag on this commit means, for the box to say before you create it. */
export async function checkTag(runner: Runner, path: string, sha: string, name: string): Promise<TagCheck> {
  const commit = await resolveCommit(runner, path, sha)
  const names = await tagNames(runner, path)
  let problem = await validName(runner, path, name)
  if (!problem && names.includes(name)) problem = `${name} is already a tag`
  const tag = parseTag(name)
  const others = familyTags(names, tag.family).filter((other) => other.name !== name)
  const highest = others.at(-1) ?? null
  const origin = await hasOrigin(runner, path)
  const [onOrigin, previousCount, after, workflows] = await Promise.all([
    origin ? gitIn(runner, path, ['branch', '-r', '--contains', commit]).then((out) => out.trim() !== '') : Promise.resolve(false),
    highest ? countCommits(runner, path, `refs/tags/${highest.name}..${commit}`) : Promise.resolve(0),
    highest ? isAncestor(runner, path, `refs/tags/${highest.name}`, commit) : Promise.resolve(true),
    problem ? Promise.resolve([]) : tagWorkflows(runner, path, commit, name)
  ])
  // A version lower than the family's highest is out of order however the commits sit.
  const lower = highest && tag.version ? compareTags(tag, highest) < 0 : false
  const releases = others.filter((other) => other.prerelease === null && compareTags(other, tag) < 0)
  return {
    problem,
    previous: highest ? { name: highest.name, count: previousCount } : null,
    notAfter: highest && (!after || lower) ? highest.name : null,
    hasOrigin: origin,
    onOrigin,
    workflows,
    releaseFrom: releases.at(-1)?.name ?? null
  }
}

/** `gh release create` for a tag already on GitHub, with notes from the pull requests since `from`. */
export function releaseArgs(name: string, from: string | null): string[] {
  return ['gh', 'release', 'create', name, '--verify-tag', '--title', name, '--generate-notes', ...(from ? ['--notes-start-tag', from] : [])]
}

/**
 * Makes an annotated tag (its name as the message when none is given), then pushes only that tag and, if asked,
 * makes a GitHub release for it. A refused push leaves the tag here, with git's reason.
 */
export async function createTag(runner: Runner, path: string, tag: NewTag, ghRunner: Runner = runner): Promise<CreatedTag> {
  const check = await checkTag(runner, path, tag.sha, tag.name)
  if (check.problem) throw new Error(check.problem)
  const commit = await resolveCommit(runner, path, tag.sha)
  await gitIn(runner, path, ['tag', '-a', tag.name, '-m', tag.message.trim() || tag.name, commit])
  const created: CreatedTag = { name: tag.name, pushed: false, pushError: null, releaseUrl: null, releaseError: null }
  if (!tag.push) return created
  if (!check.hasOrigin) return { ...created, pushError: 'This repo has no origin to push to' }
  const pushed = await runner.exec(['git', 'push', 'origin', `refs/tags/${tag.name}`], { cwd: path, timeoutMs: 180_000 })
  if (pushed.code !== 0) return { ...created, pushError: (pushed.stderr || pushed.stdout).trim() }
  created.pushed = true
  if (tag.release) {
    const release = await ghRunner.exec(releaseArgs(tag.name, check.releaseFrom), { cwd: path, timeoutMs: 120_000 })
    if (release.code === 0) created.releaseUrl = release.stdout.trim().split('\n').at(-1) ?? null
    else created.releaseError = (release.stderr || release.stdout).trim()
  }
  return created
}

/** Pushes a tag that's only here, after a push that failed. */
export async function pushTag(runner: Runner, path: string, name: string): Promise<void> {
  if (name.startsWith('-')) throw new Error(`"${name}" isn't a tag`)
  await gitIn(runner, path, ['push', 'origin', `refs/tags/${name}`], 180_000)
}

/** The tags origin has, or null when the repo has no origin. Throws when origin can't be reached. */
export async function originTagNames(runner: Runner, path: string): Promise<Set<string> | null> {
  if (!(await hasOrigin(runner, path))) return null
  const result = await runner.exec(['git', 'ls-remote', '--tags', '--refs', 'origin'], { cwd: path, timeoutMs: 60_000 })
  if (result.code !== 0) throw new Error(`Couldn't read origin's tags: ${(result.stderr || result.stdout).trim()}`)
  return new Set(
    result.stdout
      .split('\n')
      .map((line) => line.split('\t')[1]?.replace(/^refs\/tags\//, ''))
      .filter((name): name is string => Boolean(name))
  )
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

/**
 * Deletes tags here and, with `fromOrigin`, on origin too: origin first (one push per 100), then here. With
 * `fromOrigin`, a tag is only deleted here once origin no longer has it, so a refused push leaves those tags as
 * they were, with git's reason. Without it, origin isn't touched (a fetch brings its tags back).
 */
export async function deleteTags(runner: Runner, path: string, names: string[], fromOrigin: boolean): Promise<DeletedTags> {
  const wanted = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
  if (wanted.length === 0) throw new Error('No tags to delete')
  for (const name of wanted) {
    if (name.startsWith('-') || (await runner.exec(['git', 'check-ref-format', `refs/tags/${name}`], { cwd: path })).code !== 0) throw new Error(`"${name}" isn't a tag name`)
  }
  const local = new Set(await tagNames(runner, path))
  let remote: Set<string> | null = null
  if (fromOrigin) {
    try {
      remote = await originTagNames(runner, path)
    } catch (error) {
      throw new Error(`${(error as Error).message}. Nothing was deleted.`)
    }
  }
  const unknown = wanted.filter((name) => !local.has(name) && !remote?.has(name))
  if (unknown.length > 0) throw new Error(`There's no tag called ${unknown.join(', ')} ${fromOrigin ? 'here or on origin' : 'here'}`)

  const result: DeletedTags = { deleted: [], deletedFromOrigin: [], originError: null }
  const onOrigin = wanted.filter((name) => remote?.has(name))
  for (const group of chunks(onOrigin, 100)) {
    const pushed = await runner.exec(['git', 'push', 'origin', '--delete', ...group.map((name) => `refs/tags/${name}`)], { cwd: path, timeoutMs: 180_000 })
    if (pushed.code !== 0) {
      result.originError = (pushed.stderr || pushed.stdout).trim()
      break
    }
    result.deletedFromOrigin.push(...group)
  }
  const goneFromOrigin = new Set(result.deletedFromOrigin)
  const here = wanted.filter((name) => local.has(name) && (!remote?.has(name) || goneFromOrigin.has(name)))
  for (const group of chunks(here, 100)) {
    await gitIn(runner, path, ['tag', '-d', ...group])
    result.deleted.push(...group)
  }
  return result
}
