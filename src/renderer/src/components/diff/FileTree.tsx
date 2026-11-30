import { useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { diffGroups, type TreeFolder } from '@shared/diffReview'
import type { DiffFile, DiffStatus, RepoDiff, ViewedState } from '@shared/ticketDetail'

export const STATUS_LETTER: Record<DiffStatus, string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' }
const STATUS_NAME: Record<DiffStatus, string> = { added: 'Added', modified: 'Changed', deleted: 'Deleted', renamed: 'Renamed' }
const STATUS_COLOUR: Record<DiffStatus, string> = { added: 'var(--primary-700)', modified: 'var(--ink-600)', deleted: 'var(--red-700, #B42318)', renamed: '#2F6F8F' }

export function fileKey(repo: string, path: string): string {
  return `${repo}/${path}`
}

interface Props {
  repos: RepoDiff[]
  viewed: Map<string, ViewedState>
  selected: string | null
  onSelect(key: string): void
  /** Repos whose Generated group is open. */
  generatedOpen: Set<string>
  onToggleGenerated(repo: string): void
  /** Shown beside each repo's name (Open in editor). */
  repoActions?: (repo: RepoDiff) => ReactNode
  /** Open comment threads per file. */
  commentCounts?: Map<string, number>
}

function ViewedMark({ state }: { state: ViewedState }): ReactElement {
  if (state === 'yes') return <span title="Viewed" style={{ color: 'var(--primary-700)', width: 12 }}>✓</span>
  if (state === 'changed') return <span title="Changed since you viewed it" style={{ color: 'var(--amber-800)', width: 12 }}>●</span>
  return <span aria-hidden style={{ width: 12 }} />
}

function FileRow({ repo, file, label, depth, viewed, selected, onSelect, comments }: { repo: string; file: DiffFile; label: string; depth: number; viewed: ViewedState; selected: boolean; onSelect(key: string): void; comments: number }): ReactElement {
  const key = fileKey(repo, file.path)
  return (
    <button
      type="button"
      data-file={key}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(key)}
      title={`${file.path}${file.oldPath ? ` (renamed from ${file.oldPath})` : ''}`}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        width: '100%',
        padding: `3px 8px 3px ${8 + depth * 12}px`,
        border: 'none',
        borderRadius: 6,
        background: selected ? 'var(--primary-50, #E4F1F8)' : 'none',
        cursor: 'pointer',
        font: 'inherit',
        fontSize: 13,
        textAlign: 'left',
        color: viewed === 'yes' ? 'var(--ink-600)' : 'var(--ink-900)'
      }}
    >
      <ViewedMark state={viewed} />
      <span className="mono" title={STATUS_NAME[file.status]} style={{ fontSize: 11, fontWeight: 600, color: STATUS_COLOUR[file.status], width: 10 }}>
        {STATUS_LETTER[file.status]}
      </span>
      <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {label}
      </span>
      {comments > 0 && <span title={`${comments} open comment thread${comments === 1 ? '' : 's'}`} style={{ fontSize: 11, color: '#2F6F8F' }}>💬{comments}</span>}
      {file.fixes.length > 0 && <span title="Fixes a review issue" style={{ fontSize: 11, color: '#2F6F8F' }}>⚑</span>}
      <span className="mono" style={{ fontSize: 11, color: 'var(--primary-700)' }}>+{file.additions}</span>
      <span className="mono" style={{ fontSize: 11, color: 'var(--red-700, #B42318)' }}>−{file.deletions}</span>
    </button>
  )
}

const groupHeading: CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: 0.4, textTransform: 'uppercase', color: 'var(--ink-600)', padding: '10px 8px 4px' }

function Folder({ folder, depth, row }: { folder: TreeFolder<DiffFile>; depth: number; row: (file: DiffFile, label: string, depth: number) => ReactNode }): ReactElement {
  const [open, setOpen] = useState(true)
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        style={{ display: 'flex', gap: 6, alignItems: 'center', width: '100%', padding: `3px 8px 3px ${8 + depth * 12}px`, border: 'none', background: 'none', cursor: 'pointer', font: 'inherit', fontSize: 13, color: 'var(--ink-600)', textAlign: 'left' }}
      >
        <span aria-hidden style={{ width: 12 }}>{open ? '▾' : '▸'}</span>
        <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{folder.name}/</span>
      </button>
      {open && <FolderContents folder={folder} depth={depth + 1} row={row} />}
    </div>
  )
}

function FolderContents({ folder, depth, row }: { folder: TreeFolder<DiffFile>; depth: number; row: (file: DiffFile, label: string, depth: number) => ReactNode }): ReactElement {
  return (
    <>
      {folder.folders.map((child) => (
        <Folder key={child.path} folder={child} depth={depth} row={row} />
      ))}
      {folder.files.map((file) => row(file.item, file.name, depth))}
    </>
  )
}

/**
 * The changed files of each repo: Start here (from the reviewer notes), the rest by folder, Safe to skim, and
 * Generated, which starts collapsed.
 */
export function FileTree({ repos, viewed, selected, onSelect, generatedOpen, onToggleGenerated, repoActions, commentCounts }: Props): ReactElement {
  return (
    <nav aria-label="Changed files" style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '4px 4px 16px' }}>
      {repos.map((repo) => {
        const groups = diffGroups(repo.files)
        const row = (file: DiffFile, label: string, depth: number): ReactNode => {
          const key = fileKey(repo.repo, file.path)
          return <FileRow key={key} repo={repo.repo} file={file} label={label} depth={depth} viewed={viewed.get(key) ?? file.viewed} selected={selected === key} onSelect={onSelect} comments={commentCounts?.get(key) ?? 0} />
        }
        return (
          <section key={repo.repo} aria-label={`${repo.repo} files`} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8, padding: '8px 8px 2px' }}>
              <h2 style={{ fontSize: 15 }}>{repo.repo}</h2>
              <span className="mono muted" style={{ fontSize: 12 }}>
                {repo.base} … {repo.branch}
              </span>
            </div>
            {repoActions && repo.files.length > 0 && <div style={{ padding: '2px 8px 4px' }}>{repoActions(repo)}</div>}
            {repo.error && <span className="error-text" style={{ padding: '0 8px' }}>{repo.error}</span>}
            {!repo.error && repo.files.length === 0 && <span className="muted" style={{ padding: '0 8px', fontSize: 13 }}>No changes compared with {repo.base}.</span>}
            {groups.startHere.length > 0 && (
              <>
                <div style={groupHeading}>Start here</div>
                {groups.startHere.map((file) => row(file, file.path, 0))}
                <div style={groupHeading}>Everything else</div>
              </>
            )}
            <FolderContents folder={groups.tree} depth={0} row={row} />
            {groups.skim.length > 0 && (
              <>
                <div style={groupHeading}>Safe to skim</div>
                {groups.skim.map((file) => row(file, file.path, 0))}
              </>
            )}
            {groups.generated.length > 0 && (
              <>
                <button
                  type="button"
                  aria-expanded={generatedOpen.has(repo.repo)}
                  onClick={() => onToggleGenerated(repo.repo)}
                  style={{ ...groupHeading, display: 'flex', gap: 6, border: 'none', background: 'none', cursor: 'pointer', font: 'inherit', fontSize: 11, fontWeight: 600, textAlign: 'left' }}
                  title="Lock files, build output and other generated files. Not counted in viewed files."
                >
                  <span aria-hidden>{generatedOpen.has(repo.repo) ? '▾' : '▸'}</span>
                  Generated · {groups.generated.length}
                </button>
                {generatedOpen.has(repo.repo) && groups.generated.map((file) => row(file, file.path, 0))}
              </>
            )}
          </section>
        )
      })}
    </nav>
  )
}
