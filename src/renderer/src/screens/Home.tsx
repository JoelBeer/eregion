import { useEffect, useState, type ReactElement } from 'react'
import { ticketSubject } from '@shared/diffReview'
import type { InboxProject, InboxRow } from '@shared/inbox'
import { ProjectBadge } from '../components/ui'
import { useAction, useQuery } from '../hooks'
import { href, navigate, type Route } from '../router'
import { CommentPicker } from './ticket/CommentPicker'

function ago(iso: string | null): string {
  if (!iso) return 'now'
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`
  return `${Math.round(seconds / 86_400)} d ago`
}

const KIND_LABEL: Record<InboxRow['kind'], string> = { ticket: 'Needs you', review: 'Review', conflict: 'Conflicts', 'review-request': 'Review request' }
const KIND_TONE: Record<InboxRow['kind'], [string, string]> = {
  ticket: ['var(--amber-100)', 'var(--amber-800)'],
  review: ['var(--aqua-50)', 'var(--info-text)'],
  conflict: ['var(--red-100, #FDECEC)', 'var(--red-700, #B42318)'],
  'review-request': ['var(--neutral-bg)', 'var(--ink-600)']
}

/** Where a row opens: its comment in the ticket's diff, its card, or the review. */
function rowRoute(row: InboxRow): Route | null {
  if (row.ticketId === null) return null
  if (row.kind === 'review' && !row.error) return { name: 'ticket', projectId: row.projectId, ticketId: row.ticketId, tab: 'diff', thread: row.threadIds[0] ?? null }
  return { name: 'ticket', projectId: row.projectId, ticketId: row.ticketId, tab: 'conversation' }
}

function Row({ row, onSendToBuild, reload }: { row: InboxRow; onSendToBuild(row: InboxRow): void; reload(): Promise<void> }): ReactElement {
  const act = useAction(async (action: InboxRow['actions'][number]) => {
    if (action === 'dismiss') await window.eregion.dismissInboxItem(row.key)
    if (action === 'resolve-all' && row.ticketId !== null && row.repo) {
      for (const id of row.threadIds) await window.eregion.resolveThread(ticketSubject(row.ticketId), row.repo, id, true)
    }
    if (action === 'resolve-conflicts' && row.ticketId !== null) await window.eregion.resolveConflicts(row.ticketId)
    if (action === 'start-review' && row.prUrl) {
      const review = await window.eregion.startReview(row.projectId, { url: row.prUrl })
      navigate({ name: 'review', projectId: row.projectId, reviewId: review.id })
      return
    }
    await reload()
  })
  const open = (): void => {
    // A review with nothing left to act on (an approval) counts as seen once you open it.
    if (row.kind === 'review' && row.threadIds.length === 0) void window.eregion.dismissInboxItem(row.key)
    if (row.kind === 'review-request' && row.prUrl) {
      void act.run('start-review')
      return
    }
    const route = rowRoute(row)
    if (route) navigate(route)
  }
  const [background, colour] = KIND_TONE[row.kind]
  return (
    <tr style={{ borderTop: '1px solid var(--divider-100, #E6EEF2)' }}>
      <td style={{ padding: '10px 8px', verticalAlign: 'top', width: 120 }}>
        <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background, color: colour, whiteSpace: 'nowrap' }}>{KIND_LABEL[row.kind]}</span>
      </td>
      <td style={{ padding: '10px 8px', verticalAlign: 'top' }}>
        <button type="button" onClick={open} style={{ display: 'flex', flexDirection: 'column', gap: 2, border: 'none', background: 'none', padding: 0, cursor: 'pointer', font: 'inherit', textAlign: 'left', color: 'inherit' }}>
          <span style={{ fontWeight: 600 }}>{row.text}</span>
          {row.detail && (
            <span className="muted" style={{ fontSize: 13 }}>
              {row.detail}
            </span>
          )}
          {row.error && (
            <span className="error-text" style={{ fontSize: 12.5 }}>
              {row.error}
            </span>
          )}
        </button>
      </td>
      <td style={{ padding: '10px 8px', verticalAlign: 'top', whiteSpace: 'nowrap' }}>
        {row.ticketId !== null && row.ticketKey ? (
          <a href={href({ name: 'ticket', projectId: row.projectId, ticketId: row.ticketId, tab: 'conversation' })} title={row.ticketTitle ?? undefined} style={{ fontSize: 13 }}>
            <span className="mono">{row.ticketKey}</span>
          </a>
        ) : (
          <span className="muted" style={{ fontSize: 13 }}>
            {row.repo}
          </span>
        )}
      </td>
      <td className="muted" style={{ padding: '10px 8px', verticalAlign: 'top', whiteSpace: 'nowrap', fontSize: 13 }}>
        {ago(row.at)}
      </td>
      <td style={{ padding: '8px', verticalAlign: 'top', whiteSpace: 'nowrap', textAlign: 'right' }}>
        <div style={{ display: 'inline-flex', gap: 6 }}>
          {row.actions.includes('resolve-all') && (
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void act.run('resolve-all')} disabled={act.pending} title="Resolves the review's open threads on GitHub, without changing the code">
              Resolve all
            </button>
          )}
          {row.actions.includes('send-to-build') && (
            <button type="button" className="er-btn er-btn-sm" onClick={() => onSendToBuild(row)} disabled={act.pending}>
              Send to Build
            </button>
          )}
          {row.actions.includes('resolve-conflicts') && (
            <button type="button" className="er-btn er-btn-sm" onClick={() => void act.run('resolve-conflicts')} disabled={act.pending}>
              {act.pending ? 'Sending…' : 'Resolve conflicts'}
            </button>
          )}
          {row.actions.includes('dismiss') && (
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void act.run('dismiss')} disabled={act.pending}>
              Dismiss
            </button>
          )}
        </div>
        {act.error && (
          <div className="error-text" style={{ fontSize: 12.5, whiteSpace: 'normal', maxWidth: 280, marginLeft: 'auto' }}>
            {act.error}
          </div>
        )}
      </td>
    </tr>
  )
}

function ProjectSection({ project, onSendToBuild, reload }: { project: InboxProject; onSendToBuild(row: InboxRow): void; reload(): Promise<void> }): ReactElement {
  return (
    <section className="panel" aria-label={project.name} style={{ gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <ProjectBadge initials={project.initials} color={project.color} size={24} />
        <h2 style={{ fontSize: 17 }}>
          <a href={href({ name: 'board', projectId: project.projectId })} style={{ color: 'inherit', textDecoration: 'none' }}>
            {project.name}
          </a>
        </h2>
        <span className="muted" style={{ fontSize: 13 }}>
          {project.rows.length === 0 ? 'Nothing waiting' : `${project.rows.length} waiting`}
        </span>
      </div>
      {project.rows.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <tbody>
            {project.rows.map((row) => (
              <Row key={row.key} row={row} onSendToBuild={onSendToBuild} reload={reload} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

/**
 * Home: what's waiting on you, across every project. Tickets that need you, reviews on your PRs with inline comments
 * still open, merge conflicts, and PRs where your review is requested. Each row opens where it's about.
 */
export function Home(): ReactElement {
  const inbox = useQuery(() => window.eregion.getInbox(), [], (event) => event.type === 'inbox-changed' || event.type === 'projects-changed' || event.type === 'reviews-changed')
  const [sending, setSending] = useState<InboxRow | null>(null)

  // GitHub is checked again every 2 minutes and when the window gets focus.
  useEffect(() => {
    const again = (): void => void inbox.reload()
    const timer = setInterval(again, 2 * 60_000)
    window.addEventListener('focus', again)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', again)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const total = inbox.data?.reduce((sum, project) => sum + project.rows.length, 0) ?? 0
  return (
    <main style={{ flex: 1, minWidth: 0, padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <header style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ fontSize: 26 }}>Home</h1>
        <span className="muted">{inbox.data ? (total === 0 ? 'Nothing is waiting on you.' : `${total} thing${total === 1 ? '' : 's'} waiting on you`) : 'Checking your projects and GitHub…'}</span>
        <div style={{ flex: 1 }} />
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void inbox.reload()} disabled={inbox.loading}>
          {inbox.loading && inbox.data ? 'Checking…' : 'Check now'}
        </button>
      </header>
      {inbox.error && <span className="error-text">{inbox.error}</span>}
      {sending && sending.ticketId !== null && (
        <CommentPicker
          ticketId={sending.ticketId}
          preselect={sending.threadIds.length > 0 ? sending.threadIds : undefined}
          onDone={() => {
            setSending(null)
            void inbox.reload()
          }}
          onCancel={() => setSending(null)}
        />
      )}
      {inbox.data?.map((project) => (
        <ProjectSection key={project.projectId} project={project} onSendToBuild={setSending} reload={inbox.reload} />
      ))}
    </main>
  )
}
