import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { GitRefs, LogScope } from '@shared/git'

/**
 * What the graph shows: the current branch, or one branch (local or origin's) picked from a searchable list. The
 * Files screen also offers tags (`withTags`) and a commit typed as its sha (`withCommit`).
 */
export function BranchSelect({ refs, scope, onChange, withTags = false, withCommit = false, title = "Which branch's history to show" }: { refs: GitRefs; scope: LogScope; onChange: (scope: LogScope) => void; withTags?: boolean; withCommit?: boolean; title?: string }): ReactElement {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const match = (name: string): boolean => name.toLowerCase().includes(query.trim().toLowerCase())
  const local = useMemo(() => refs.branches.filter((branch) => !branch.current), [refs.branches])
  // A full sha (from a commit's Browse files) is shown short.
  const label = scope.kind === 'head' ? `Current branch${refs.branch ? ` (${refs.branch})` : ''}` : scope.kind === 'ref' ? (/^[0-9a-f]{40,64}$/i.test(scope.ref) ? scope.ref.slice(0, 7) : scope.ref) : 'Current branch'

  const pick = (next: LogScope): void => {
    onChange(next)
    setOpen(false)
    setQuery('')
  }

  const item = (key: string, text: string, next: LogScope, extra?: string | null): ReactElement => {
    const chosen = (next.kind === 'head' && scope.kind === 'head') || (next.kind === 'ref' && scope.kind === 'ref' && next.ref === scope.ref)
    return (
      <button
        key={key}
        type="button"
        role="option"
        aria-selected={chosen}
        onClick={() => pick(next)}
        style={{ display: 'flex', gap: 8, alignItems: 'baseline', width: '100%', textAlign: 'left', border: 'none', borderRadius: 6, padding: '5px 8px', cursor: 'pointer', font: 'inherit', fontSize: 13, background: chosen ? 'var(--primary-50)' : 'none', color: 'inherit' }}
      >
        <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {text}
        </span>
        {extra && (
          <span className="muted" style={{ fontSize: 11.5, flex: 'none' }}>
            {extra}
          </span>
        )}
      </button>
    )
  }
  const heading = (text: string): ReactElement => (
    <span className="muted" style={{ fontSize: 12, fontWeight: 600, padding: '6px 8px 2px' }}>
      {text}
    </span>
  )
  const localShown = local.filter((branch) => match(branch.name))
  const remoteShown = refs.remotes.filter((branch) => match(branch.name))
  const tagsShown = withTags ? refs.tags.filter((tag) => match(tag.name)) : []
  const typedSha = withCommit && /^[0-9a-f]{4,64}$/i.test(query.trim()) ? query.trim() : null

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <button type="button" className="er-btn er-btn-sm" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)} title={title}>
        <span className={scope.kind === 'ref' ? 'mono' : undefined}>{label}</span> ▾
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Branch"
          style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 30, width: 360, maxHeight: '60vh', display: 'flex', flexDirection: 'column', background: 'var(--surface-0, #FFFFFF)', border: '1px solid var(--border-300)', borderRadius: 10, boxShadow: '0 12px 32px rgba(5, 46, 69, 0.25)', overflow: 'hidden' }}
        >
          <input className="input" autoFocus placeholder={withTags ? 'Search branches and tags' : 'Search branches'} aria-label={withTags ? 'Search branches and tags' : 'Search branches'} value={query} onChange={(event) => setQuery(event.target.value)} style={{ margin: 8, minHeight: 32 }} />
          <div style={{ overflowY: 'auto', padding: '0 4px 6px', display: 'flex', flexDirection: 'column' }}>
            {match(refs.branch ?? 'current') && (
              <>
                {heading('Current')}
                {item('head', refs.branch ?? 'Current commit', { kind: 'head' }, 'checked out')}
              </>
            )}
            {localShown.length > 0 && heading('Local')}
            {localShown.map((branch) => item(`local:${branch.name}`, branch.name, { kind: 'ref', ref: branch.name }, branch.ticketKey ?? (branch.worktree ? 'in a worktree' : null)))}
            {remoteShown.length > 0 && heading('Remote')}
            {remoteShown.slice(0, 200).map((branch) => item(`remote:${branch.name}`, branch.name, { kind: 'ref', ref: branch.name }))}
            {remoteShown.length > 200 && (
              <span className="muted" style={{ fontSize: 12, padding: '4px 8px' }}>
                And {remoteShown.length - 200} more; search to find them.
              </span>
            )}
            {tagsShown.length > 0 && heading('Tags')}
            {tagsShown.slice(0, 200).map((tag) => item(`tag:${tag.name}`, tag.name, { kind: 'ref', ref: tag.name }))}
            {tagsShown.length > 200 && (
              <span className="muted" style={{ fontSize: 12, padding: '4px 8px' }}>
                And {tagsShown.length - 200} more; search to find them.
              </span>
            )}
            {typedSha && heading('Commit')}
            {typedSha && item(`commit:${typedSha}`, typedSha, { kind: 'ref', ref: typedSha })}
            {withCommit && !query.trim() && (
              <span className="muted" style={{ fontSize: 12, padding: '6px 8px 2px' }}>
                Type a commit's sha to look at that commit.
              </span>
            )}
            {localShown.length + remoteShown.length + tagsShown.length === 0 && !typedSha && !match(refs.branch ?? 'current') && (
              <span className="muted" style={{ fontSize: 13, padding: '4px 8px' }}>
                No branch matches "{query}".
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
