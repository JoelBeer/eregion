import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { buildFileTree, type TreeFolder } from '@shared/diffReview'
import { fuzzyFilter } from '@shared/nav'
import type { DiffFile } from '@shared/ticketDetail'
import { errorMessage } from '../../hooks'
import { STATUS_LETTER } from './FileTree'

/** Every tracked file of a diff's repos, loaded when first needed. */
export function useRepoFiles(subject: string, repos: string[], wanted: boolean): { files: Map<string, string[]>; error: string | null } {
  const [files, setFiles] = useState<Map<string, string[]>>(new Map())
  const [error, setError] = useState<string | null>(null)
  const key = repos.join('|')
  useEffect(() => {
    if (!wanted) return
    let cancelled = false
    Promise.all(repos.map(async (repo) => [repo, await window.eregion.navFiles(subject, repo)] as const)).then(
      (result) => !cancelled && setFiles(new Map(result)),
      (caught: unknown) => !cancelled && setError(errorMessage(caught))
    )
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, key, wanted])
  return { files, error }
}

/** A repo whose files to list, with the ones changed on its branch (none on the Files screen). */
export interface FilesRepo {
  repo: string
  files: Pick<DiffFile, 'path' | 'status'>[]
}

function Folder({ repo, folder, depth, changed, current, onOpen }: { repo: string; folder: TreeFolder<string>; depth: number; changed: Map<string, string>; current: string | null; onOpen(repo: string, path: string): void }): ReactElement {
  // A folder holding the open file opens, so the file can be seen in the tree.
  const holdsCurrent = current !== null && current.startsWith(`${repo}/${folder.path}/`)
  const [open, setOpen] = useState(holdsCurrent)
  useEffect(() => {
    if (holdsCurrent) setOpen(true)
  }, [holdsCurrent])
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} style={{ display: 'flex', gap: 6, width: '100%', padding: `2px 8px 2px ${8 + depth * 12}px`, border: 'none', background: 'none', cursor: 'pointer', font: 'inherit', fontSize: 13, color: 'var(--ink-600)', textAlign: 'left' }}>
        <span aria-hidden style={{ width: 12 }}>{open ? '▾' : '▸'}</span>
        <span className="mono">{folder.name}/</span>
      </button>
      {open && <Contents repo={repo} folder={folder} depth={depth + 1} changed={changed} current={current} onOpen={onOpen} />}
    </div>
  )
}

function Contents({ repo, folder, depth, changed, current, onOpen }: { repo: string; folder: TreeFolder<string>; depth: number; changed: Map<string, string>; current: string | null; onOpen(repo: string, path: string): void }): ReactElement {
  return (
    <>
      {folder.folders.map((child) => (
        <Folder key={child.path} repo={repo} folder={child} depth={depth} changed={changed} current={current} onOpen={onOpen} />
      ))}
      {folder.files.map((file) => (
        <FileButton key={file.item} repo={repo} path={file.item} label={file.name} depth={depth} changed={changed.get(file.item)} selected={current === `${repo}/${file.item}`} onOpen={onOpen} />
      ))}
    </>
  )
}

function FileButton({ repo, path, label, depth, changed, selected, onOpen }: { repo: string; path: string; label: string; depth: number; changed?: string; selected: boolean; onOpen(repo: string, path: string): void }): ReactElement {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected) button.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  return (
    <button
      ref={button}
      type="button"
      title={changed ? `${path} (changed on this branch)` : path}
      onClick={() => onOpen(repo, path)}
      style={{ display: 'flex', gap: 6, alignItems: 'center', width: '100%', padding: `2px 8px 2px ${8 + depth * 12}px`, border: 'none', borderRadius: 6, background: selected ? 'var(--primary-50, #E4F1F8)' : 'none', cursor: 'pointer', font: 'inherit', fontSize: 13, textAlign: 'left' }}
    >
      <span aria-hidden style={{ width: 12 }} />
      <span className="mono" style={{ fontSize: 11, fontWeight: 600, width: 10, color: 'var(--primary-700)' }}>
        {changed ?? ''}
      </span>
      <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: changed ? 600 : 400 }}>
        {label}
      </span>
    </button>
  )
}

/**
 * The whole worktree, not just the changed files: folders start closed (but the open file's), a filter narrows it,
 * and files changed on the branch are marked with their status letter.
 */
export function AllFiles({ subject, repos, current, onOpen }: { subject: string; repos: FilesRepo[]; current: string | null; onOpen(repo: string, path: string): void }): ReactElement {
  const names = useMemo(() => repos.map((repo) => repo.repo), [repos])
  const { files, error } = useRepoFiles(subject, names, true)
  const [filter, setFilter] = useState('')
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 4px 16px' }}>
      <input className="input" aria-label="Filter files" placeholder="Filter files" value={filter} onChange={(event) => setFilter(event.target.value)} style={{ margin: '0 4px 4px', fontSize: 13 }} />
      {error && <span className="error-text" style={{ padding: '0 8px' }}>{error}</span>}
      {files.size === 0 && !error && <span className="muted" style={{ padding: '0 8px', fontSize: 13 }}>Loading…</span>}
      {repos.map((repo) => {
        const list = files.get(repo.repo)
        if (!list) return null
        const changed = new Map(repo.files.map((file) => [file.path, STATUS_LETTER[file.status]]))
        return (
          <section key={repo.repo} aria-label={`${repo.repo} files`}>
            {repos.length > 1 && <h2 style={{ fontSize: 14, padding: '6px 8px 2px' }}>{repo.repo}</h2>}
            {filter.trim() ? (
              fuzzyFilter(filter, list, 100).map((path) => <FileButton key={path} repo={repo.repo} path={path} label={path} depth={0} changed={changed.get(path)} selected={current === `${repo.repo}/${path}`} onOpen={onOpen} />)
            ) : (
              <Contents repo={repo.repo} folder={buildFileTree(list, (path) => path)} depth={0} changed={changed} current={current} onOpen={onOpen} />
            )}
          </section>
        )
      })}
    </div>
  )
}
