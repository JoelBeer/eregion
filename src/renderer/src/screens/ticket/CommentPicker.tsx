import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ticketSubject } from '@shared/diffReview'
import type { PrCommentItem } from '@shared/reviews'
import { Markdown } from '../../components/Markdown'
import { errorMessage, useAction } from '../../hooks'

/** A checkbox that also shows "some", for a group with only part of it ticked. */
function GroupCheck({ checked, some, label, onChange }: { checked: boolean; some: boolean; label: string; onChange: (checked: boolean) => void }): ReactElement {
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (box.current) box.current.indeterminate = some && !checked
  }, [some, checked])
  return <input ref={box} type="checkbox" aria-label={label} checked={checked} onChange={(event) => onChange(event.target.checked)} />
}

const keyOf = (item: Pick<PrCommentItem, 'kind' | 'id'>): string => `${item.kind}:${item.id}`

/**
 * Pick PR comments to send back to Build: every open inline review comment (thread) on the ticket's PRs, by PR and
 * file, newest first, each with the code it was written on. Tick some or all, add a note, and send; or resolve
 * one without acting on it.
 */
export function CommentPicker({ ticketId, preselect, onDone, onCancel }: { ticketId: number; preselect?: string[]; onDone(): void; onCancel(): void }): ReactElement {
  const [items, setItems] = useState<PrCommentItem[]>()
  const [error, setError] = useState<string | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [note, setNote] = useState('')
  const load = useMemo(
    () => (): void => {
      window.eregion.listPrComments(ticketId).then(
        (result) => {
          setItems(result)
          setError(null)
          // What you came here with is ticked (from Home); otherwise everything not already sent.
          setChosen((current) => (current.size > 0 ? new Set([...current].filter((key) => result.some((item) => keyOf(item) === key))) : new Set(result.filter((item) => (preselect ? preselect.includes(item.id) : !item.sent)).map(keyOf))))
        },
        (caught: unknown) => setError(errorMessage(caught))
      )
    },
    [ticketId, preselect]
  )
  useEffect(load, [load])

  const send = useAction(async () => {
    const picks = (items ?? []).filter((item) => chosen.has(keyOf(item))).map((item) => ({ kind: item.kind, id: item.id, repo: item.repo }))
    await window.eregion.sendBackWithComments(ticketId, picks, note)
    onDone()
  })
  const resolve = useAction(async (item: PrCommentItem) => {
    await window.eregion.resolveThread(ticketSubject(ticketId), item.repo, item.id, true)
    setChosen((current) => {
      const next = new Set(current)
      next.delete(keyOf(item))
      return next
    })
    load()
  })

  const groups = new Map<string, PrCommentItem[]>()
  for (const item of items ?? []) {
    const group = `${item.repo} #${item.prNumber} · ${item.path ?? ''}`
    groups.set(group, [...(groups.get(group) ?? []), item])
  }
  const all = (items ?? []).map(keyOf)
  const toggle = (keys: string[], on: boolean): void =>
    setChosen((current) => {
      const next = new Set(current)
      for (const key of keys) {
        if (on) next.add(key)
        else next.delete(key)
      }
      return next
    })

  return (
    <section className="panel" aria-label="Send back with PR comments" style={{ gap: 12, border: '2px solid var(--primary-600)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 17 }}>Send back to Build with PR comments</h2>
        <div style={{ flex: 1 }} />
        {items && items.length > 0 && (
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
            <GroupCheck label="Select all comments" checked={chosen.size === all.length} some={chosen.size > 0} onChange={(on) => setChosen(on ? new Set(all) : new Set())} />
            Select all · {chosen.size} of {all.length}
          </label>
        )}
      </div>
      {error && <span className="error-text">{error}</span>}
      {!items && !error && <span className="muted">Reading the PRs' comments…</span>}
      {items && items.length === 0 && <span className="muted">There are no open review comments on this ticket's PRs.</span>}
      {[...groups].map(([group, list]) => {
        const keys = list.map(keyOf)
        const picked = keys.filter((key) => chosen.has(key)).length
        return (
          <div key={group} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="mono" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, fontWeight: 600 }}>
              <GroupCheck label={`Select ${group}`} checked={picked === keys.length} some={picked > 0} onChange={(on) => toggle(keys, on)} />
              {group}
            </label>
            {list.map((item) => (
              <div key={keyOf(item)} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 10px', borderRadius: 8, background: chosen.has(keyOf(item)) ? 'var(--aqua-50)' : 'var(--surface-25, #F7F8FB)' }}>
                <input type="checkbox" aria-label={`Send ${item.author}'s comment`} checked={chosen.has(keyOf(item))} onChange={(event) => toggle([keyOf(item)], event.target.checked)} style={{ marginTop: 3 }} />
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
                    <strong style={{ fontSize: 13 }}>{item.author}</strong>
                    {item.line && <span className="mono muted">line {item.line}</span>}
                    {item.outdated && <span className="muted">on code that has changed since</span>}
                    {item.sent && <span style={{ fontWeight: 600, color: 'var(--amber-800)' }}>Sent to Build, waiting for the fix</span>}
                    {item.replies.length > 0 && <span className="muted">{item.replies.length} repl{item.replies.length === 1 ? 'y' : 'ies'}</span>}
                    <div style={{ flex: 1 }} />
                    <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void resolve.run(item)} disabled={resolve.pending} title="Resolves the thread on GitHub, without changing the code">
                      Resolve
                    </button>
                  </div>
                  {item.diffHunk && (
                    <pre className="mono" style={{ margin: 0, padding: '4px 8px', background: 'var(--forge-900)', color: 'var(--term-text)', borderRadius: 6, fontSize: 11.5, overflowX: 'auto' }}>
                      {item.diffHunk.split('\n').slice(-4).join('\n')}
                    </pre>
                  )}
                  <Markdown source={item.body} />
                </div>
              </div>
            ))}
          </div>
        )
      })}
      {resolve.error && <span className="error-text">{resolve.error}</span>}
      {items && items.length > 0 && (
        <>
          <textarea className="textarea" rows={2} placeholder="Your note for Build (optional)" value={note} onChange={(event) => setNote(event.target.value)} style={{ fontSize: 13 }} />
          <span className="muted" style={{ fontSize: 12.5 }}>
            Build addresses each one, or says in its notes why not. Once its fix is pushed, Eregion replies on each comment with the commit, and leaves resolving them to whoever left them.
          </span>
        </>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" className="er-btn er-btn-primary" onClick={() => void send.run()} disabled={chosen.size === 0 || send.pending}>
          {send.pending ? 'Sending…' : `Send ${chosen.size} to Build`}
        </button>
        <button type="button" className="er-btn er-btn-ghost" onClick={onCancel} disabled={send.pending}>
          Cancel
        </button>
        {send.error && <span className="error-text">{send.error}</span>}
      </div>
    </section>
  )
}
