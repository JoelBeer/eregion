import { useMemo, useState, type ReactElement } from 'react'
import type { CheckoutStatus, GitRefs, SwitchRequest } from '@shared/git'
import { errorMessage } from '../../hooks'
import { Modal } from './parts'

type Choice = { label: string; request: SwitchRequest; note?: string; blocked?: string }

/**
 * Switches your checkout's branch: search, Recent, Local, Remote, and New branch. A branch in a ticket's
 * worktree is shown but can't be picked. A refusal is shown as it comes; for changed files it offers Stash and
 * switch. Before switching it says what else reads this checkout.
 */
export function BranchPicker({
  refs,
  status,
  repoName,
  newFrom,
  onClose,
  onSwitched
}: {
  refs: GitRefs
  status: CheckoutStatus
  repoName: string
  /** Where New branch starts, when opened from a commit or tag. */
  newFrom?: { ref: string; label: string } | null
  onClose: () => void
  onSwitched: (message: string) => void
}): ReactElement {
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(newFrom != null)
  const [name, setName] = useState('')
  const [from, setFrom] = useState(newFrom?.ref ?? status.branch ?? 'HEAD')
  const [refusal, setRefusal] = useState<{ message: string; request: SwitchRequest; canStash: boolean } | null>(null)
  const [pending, setPending] = useState(false)

  const choices = useMemo(() => {
    const filter = (text: string): boolean => text.toLowerCase().includes(query.trim().toLowerCase())
    const local = refs.branches.filter((branch) => filter(branch.name))
    const localNames = new Set(refs.branches.map((branch) => branch.name))
    const localChoice = (branch: GitRefs['branches'][number]): Choice => ({
      label: branch.name,
      request: { kind: 'branch', branch: branch.name },
      note: branch.current ? 'checked out' : [branch.ahead ? `${branch.ahead} ahead` : '', branch.behind ? `${branch.behind} behind` : ''].filter(Boolean).join(', ') || undefined,
      blocked: branch.worktree ? `Checked out in ${branch.ticketKey ? `${branch.ticketKey}'s` : 'another'} worktree` : branch.current ? 'Checked out' : undefined
    })
    const recent = status.recent.flatMap((recentName) => {
      const branch = refs.branches.find((item) => item.name === recentName && !item.current)
      return branch && filter(branch.name) ? [localChoice(branch)] : []
    })
    const remote = refs.remotes
      .filter((branch) => filter(branch.name))
      .map((branch): Choice => {
        const localName = branch.name.split('/').slice(1).join('/')
        return localNames.has(localName)
          ? { label: branch.name, request: { kind: 'branch', branch: localName }, note: `switches to your ${localName}` }
          : { label: branch.name, request: { kind: 'track', remoteBranch: branch.name }, note: `makes ${localName}, tracking it` }
      })
    return { recent, local: local.map(localChoice), remote: remote.slice(0, 200) }
  }, [refs, status.recent, query])

  const run = async (request: SwitchRequest, stash: boolean): Promise<void> => {
    setPending(true)
    setRefusal(null)
    try {
      const result = await window.eregion.switchBranch(refs.repoId, request, stash)
      onSwitched(result.stashed ? `Switched to ${result.branch}. Your changes are in the stash as "${result.stashed}".` : `Switched to ${result.branch}`)
    } catch (error) {
      const message = errorMessage(error)
      setRefusal({ message, request, canStash: /changed files?\. Commit them, or stash them/.test(message) })
    } finally {
      setPending(false)
    }
  }

  const section = (title: string, items: Choice[]): ReactElement | null =>
    items.length === 0 ? null : (
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <span className="muted" style={{ fontSize: 12, fontWeight: 600, padding: '6px 8px 2px' }}>
          {title}
        </span>
        {items.map((choice) => (
          <button
            key={`${title}:${choice.label}`}
            type="button"
            disabled={pending || Boolean(choice.blocked)}
            title={choice.blocked}
            onClick={() => void run(choice.request, false)}
            style={{ display: 'flex', gap: 10, alignItems: 'baseline', textAlign: 'left', border: 'none', background: 'none', padding: '6px 8px', borderRadius: 6, cursor: choice.blocked ? 'default' : 'pointer', font: 'inherit', color: choice.blocked ? 'var(--ink-600)' : 'inherit' }}
            onMouseEnter={(event) => (event.currentTarget.style.background = choice.blocked ? 'none' : 'var(--primary-50)')}
            onMouseLeave={(event) => (event.currentTarget.style.background = 'none')}
          >
            <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {choice.label}
            </span>
            <span className="muted" style={{ fontSize: 12, flex: 'none' }}>
              {choice.blocked ?? choice.note}
            </span>
          </button>
        ))}
      </div>
    )

  return (
    <Modal label={`Switch ${repoName}'s branch`} onClose={onClose} width={620}>
      <h2 style={{ fontSize: 17 }}>Switch {repoName}'s branch</h2>
      <span className="muted" style={{ fontSize: 13, marginTop: -6 }}>
        Your checkout is on <span className="mono">{status.branch ?? 'no branch'}</span>
        {status.changed > 0 ? `, with ${status.changed} changed file${status.changed === 1 ? '' : 's'}` : ''}.
      </span>
      {status.readers.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 12px', borderRadius: 8, background: 'var(--aqua-50)', fontSize: 13 }}>
          {status.readers.map((reader) => (
            <span key={reader}>{reader}</span>
          ))}
        </div>
      )}
      {refusal && (
        <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', borderRadius: 8, background: 'var(--amber-100)', color: 'var(--amber-800)', fontSize: 13 }}>
          <span style={{ whiteSpace: 'pre-wrap' }}>{refusal.message}</span>
          {refusal.canStash && (
            <span>
              <button type="button" className="er-btn er-btn-sm" disabled={pending} onClick={() => void run(refusal.request, true)}>
                Stash and switch
              </button>
            </span>
          )}
        </div>
      )}

      {creating ? (
        <form
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          onSubmit={(event) => {
            event.preventDefault()
            void run({ kind: 'create', name: name.trim(), from }, false)
          }}
        >
          <div className="field">
            <label htmlFor="new-branch-name">New branch</label>
            <input id="new-branch-name" className="input mono" autoFocus placeholder="feature/invoices" value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="new-branch-from">From</label>
            <input id="new-branch-from" className="input mono" value={from} onChange={(event) => setFrom(event.target.value)} />
            {newFrom && <span className="muted" style={{ fontSize: 12 }}>{newFrom.label}</span>}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="er-btn er-btn-primary" disabled={pending || !name.trim() || !from.trim()}>
              {pending ? 'Switching…' : 'Create and switch'}
            </button>
            <button type="button" className="er-btn er-btn-ghost" onClick={() => setCreating(false)}>
              Back to branches
            </button>
          </div>
        </form>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="input" style={{ flex: 1 }} autoFocus placeholder="Search branches" aria-label="Search branches" value={query} onChange={(event) => setQuery(event.target.value)} />
            <button type="button" className="er-btn" onClick={() => setCreating(true)}>
              New branch…
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: '50vh', overflowY: 'auto' }}>
            {section('Recent', choices.recent)}
            {section('Local', choices.local)}
            {section('Remote', choices.remote)}
            {choices.local.length + choices.remote.length === 0 && <span className="muted">No branch matches "{query}".</span>}
          </div>
        </>
      )}
    </Modal>
  )
}
