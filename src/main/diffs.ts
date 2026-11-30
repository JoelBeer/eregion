import { DELETED_BLOB, isGeneratedPath, languageForPath, viewedState } from '@shared/diffReview'
import { DIFF_FILE_LIMIT, parseDiff, type DiffFile, type DiffFileContents, type ParsedDiffFile, type RepoDiff } from '@shared/ticketDetail'
import type { Db } from './db'
import { viewedBlobs } from './diffViews'
import type { Runner } from './runner/types'
import { blobsAt, branchDiff, fileAt, generatedByAttributes, gitIn, mergeBase } from './workspace/git'

/** One repo of a diff: the worktree, and the base its branch is compared with (three-dot, from the merge base). */
export interface DiffTarget {
  repo: string
  repoId: number
  /** The repo's main checkout (its settings' path), which the worktree was made from. */
  mainPath: string
  runner: Runner
  path: string
  base: string
  branch: string | null
}

/** Finds a diff subject's repos (`ticket:<id>` or `review:<id>`). */
export type DiffTargets = (subject: string) => Promise<DiffTarget[]>

/**
 * One repo's changed files, with each file's blob, viewed mark and generated flag. `extra` adds what only a
 * ticket has: the review issues a file fixes, and where the reviewer notes put it.
 */
export async function readRepoDiff(db: Db, subject: string, target: DiffTarget, extra?: (file: ParsedDiffFile) => Pick<DiffFile, 'fixes' | 'note'>): Promise<RepoDiff> {
  const { repo, runner, path, base, branch } = target
  try {
    const viewed = viewedBlobs(db, subject)
    const head = await gitIn(runner, path, ['rev-parse', 'HEAD'])
    const parsed = parseDiff(await branchDiff(runner, path, base))
    const present = parsed.filter((file) => file.status !== 'deleted').map((file) => file.path)
    const [blobs, attributes] = await Promise.all([blobsAt(runner, path, 'HEAD', present), generatedByAttributes(runner, path, parsed.map((file) => file.path))])
    const files: DiffFile[] = parsed.map((file) => {
      const blob = file.status === 'deleted' ? DELETED_BLOB : (blobs.get(file.path)?.blob ?? DELETED_BLOB)
      return {
        ...file,
        fixes: [],
        note: null,
        ...extra?.(file),
        blob,
        viewed: viewedState(viewed.get(`${repo}/${file.path}`), blob),
        generated: isGeneratedPath(file.path) || attributes.has(file.path)
      }
    })
    return { repo, branch, base, head, files, error: null }
  } catch (error) {
    return { repo, branch, base, head: null, files: [], error: (error as Error).message }
  }
}

/** Both sides of a changed file: at the merge base (under `oldPath` for a rename) and at HEAD. */
export async function readDiffFile(target: DiffTarget, file: string, oldPath: string | null): Promise<DiffFileContents> {
  const { runner, path, base } = target
  const original = oldPath ?? file
  const start = await mergeBase(runner, path, base)
  const [before, after] = await Promise.all([blobsAt(runner, path, start, [original]), blobsAt(runner, path, 'HEAD', [file])])
  const language = languageForPath(file)
  const sizes = [before.get(original)?.size ?? 0, after.get(file)?.size ?? 0]
  if (sizes.some((size) => size > DIFF_FILE_LIMIT)) return { original: null, modified: null, language, tooLarge: true, binary: false }
  const [originalText, modifiedText] = await Promise.all([before.has(original) ? fileAt(runner, path, start, original) : null, after.has(file) ? fileAt(runner, path, 'HEAD', file) : null])
  const binary = [originalText, modifiedText].some((text) => text?.includes('\0'))
  if (binary) return { original: null, modified: null, language, tooLarge: true, binary: true }
  return { original: originalText, modified: modifiedText, language, tooLarge: false, binary: false }
}
