import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { draftCount, isNewComment, type PrConversation, type RepoThreads, type ReviewComment, type ReviewEvent, type ReviewThread } from '@shared/reviews'
import { errorMessage, useAction } from '../../hooks'
import { Markdown } from '../Markdown'

/** How often open threads are checked on GitHub, besides when the window gets focus. */
const POLL_MS = 2 * 60_000

export interface ThreadsModel {
  subject: string
  byRepo: Map<string, RepoThreads>
  /** When you'd last opened this diff before now: comments since are marked new. */
  seenAt: string | null
  loading: boolean
  error: string | null
  reload(): Promise<void>
}

/**
 * The GitHub threads of a diff's PRs: loaded on open (which counts as having seen them), then checked again every
 * 2 minutes and whenever the window gets focus. "New" keeps meaning "since you last opened it" while it's open.
 */
export function useThreads(subject: string): ThreadsModel {
  const [byRepo, setByRepo] = useState<Map<string, RepoThreads>>(new Map())
  const [seenAt, setSeenAt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const first = useRef(true)

  const load = useCallback(async () => {
    try {
      const markSeen = first.current
      const result = await window.eregion.getThreads(subject, markSeen)
      if (markSeen) setSeenAt(result[0]?.seenAt ?? null)
      first.current = false
      setByRepo(new Map(result.map((item) => [item.repo, item])))
      setError(null)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setLoading(false)
    }
  }, [subject])

  useEffect(() => {
    first.current = true
    void load()
    const timer = setInterval(() => void load(), POLL_MS)
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  return { subject, byRepo, seenAt, loading, error, reload: load }
}

function ago(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

function Chip({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'amber' | 'info' }): ReactElement {
  const colours = { neutral: ['var(--neutral-bg)', 'var(--ink-600)'], amber: ['var(--amber-100)', 'var(--amber-800)'], info: ['var(--aqua-50)', 'var(--info-text)'] }[tone]
  return <span style={{ fontSize: 11, fontWeight: 600, padding: '1px 7px', borderRadius: 999, background: colours[0], color: colours[1], whiteSpace: 'nowrap' }}>{children}</span>
}

/** A text box with its buttons, for a new comment, a reply or an edit. Cmd/Ctrl-Enter sends. */
export function Composer({ placeholder, submitLabel, initial = '', hint, onSubmit, onCancel, autoFocus = true }: { placeholder: string; submitLabel: string; initial?: string; hint?: string; onSubmit(body: string): Promise<void>; onCancel?(): void; autoFocus?: boolean }): ReactElement {
  const [body, setBody] = useState(initial)
  const box = useRef<HTMLTextAreaElement>(null)
  // Focused once it's on screen: inside the diff it stays hidden until the editor has placed it, and the editor
  // would otherwise take focus back after the click that opened it.
  useEffect(() => {
    if (!autoFocus) return
    let tries = 0
    const timer = setInterval(() => {
      const node = box.current
      if (node && getComputedStyle(node).visibility !== 'hidden') node.focus()
      if ((node && document.activeElement === node) || ++tries > 30) clearInterval(timer)
    }, 30)
    return () => clearInterval(timer)
  }, [autoFocus])
  const send = useAction(async () => {
    await onSubmit(body)
    setBody('')
  })
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <textarea
        ref={box}
        className="textarea"
        rows={3}
        value={body}
        placeholder={placeholder}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && body.trim()) {
            event.preventDefault()
            void send.run()
          }
          if (event.key === 'Escape' && onCancel) onCancel()
        }}
        style={{ fontSize: 13 }}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="er-btn er-btn-sm er-btn-primary" disabled={!body.trim() || send.pending} onClick={() => void send.run()}>
          {send.pending ? 'Sending…' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={onCancel} disabled={send.pending}>
            Cancel
          </button>
        )}
        {hint && <span className="muted" style={{ fontSize: 12 }}>{hint}</span>}
        {send.error && <span className="error-text" style={{ fontSize: 13 }}>{send.error}</span>}
      </div>
    </div>
  )
}

interface ThreadActions {
  subject: string
  repo: string
  viewer: string
  seenAt: string | null
  /** You have a pending review, so replies become drafts. */
  pending: boolean
  reload(): Promise<void>
}

function CommentView({ comment, actions }: { comment: ReviewComment; actions: ThreadActions }): ReactElement {
  const [editing, setEditing] = useState(false)
  const remove = useAction(async () => {
    await window.eregion.deleteReviewComment(actions.subject, actions.repo, comment.id)
    await actions.reload()
  })
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
        <strong style={{ fontSize: 13 }}>{comment.author}</strong>
        <a href={comment.url} onClick={(event) => (event.preventDefault(), void window.eregion.openExternal(comment.url))} className="muted" title="Open on GitHub">
          {ago(comment.createdAt)}
        </a>
        {comment.pending && <Chip tone="amber">Draft, only you can see this</Chip>}
        {isNewComment(comment, actions.viewer, actions.seenAt) && <Chip tone="info">New</Chip>}
        {comment.mine && comment.pending && !editing && (
          <>
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void remove.run()} disabled={remove.pending}>
              Delete
            </button>
          </>
        )}
        {remove.error && <span className="error-text">{remove.error}</span>}
      </div>
      {editing ? (
        <Composer
          placeholder="Comment"
          submitLabel="Save"
          initial={comment.body}
          onCancel={() => setEditing(false)}
          onSubmit={async (body) => {
            await window.eregion.editReviewComment(actions.subject, actions.repo, comment.id, body)
            setEditing(false)
            await actions.reload()
          }}
        />
      ) : (
        <div style={{ fontSize: 13 }}>
          <Markdown source={comment.body} />
        </div>
      )}
    </div>
  )
}

/** One review thread: its comments, Reply, and Resolve. A resolved thread folds to one line. */
export function ThreadCard({ thread, actions, note, addressed }: { thread: ReviewThread; actions: ThreadActions; note?: string | null; addressed?: string }): ReactElement {
  const [open, setOpen] = useState(!thread.resolved)
  const [replying, setReplying] = useState(false)
  const resolve = useAction(async (resolved: boolean) => {
    await window.eregion.resolveThread(actions.subject, actions.repo, thread.id, resolved)
    await actions.reload()
  })
  const firstAuthor = thread.comments[0]?.author ?? ''
  return (
    <div style={{ border: '1px solid var(--border-200)', borderRadius: 10, background: 'var(--surface-0, #FFFFFF)', color: 'var(--ink-900)', padding: open ? 12 : '6px 12px', display: 'flex', flexDirection: 'column', gap: 10, fontFamily: 'var(--font-sans, "IBM Plex Sans", system-ui, sans-serif)' }}>
      {(!open || thread.resolved || note || addressed) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          {addressed && <Chip tone="info">Build addressed this in {addressed.slice(0, 7)}</Chip>}
          {thread.resolved && (
            <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'var(--ink-600)' }}>
              {open ? '▾' : '▸'} Resolved · {thread.comments.length} comment{thread.comments.length === 1 ? '' : 's'} · {firstAuthor}
            </button>
          )}
          {note && <span className="muted">{note}</span>}
        </div>
      )}
      {open && (
        <>
          {thread.comments.map((comment) => (
            <CommentView key={comment.id} comment={comment} actions={actions} />
          ))}
          {replying ? (
            <Composer
              placeholder="Reply"
              submitLabel={actions.pending ? 'Add reply to review' : 'Reply'}
              hint={actions.pending ? 'Becomes a draft in your review' : 'Posted on GitHub straight away'}
              onCancel={() => setReplying(false)}
              onSubmit={async (body) => {
                await window.eregion.replyToThread(actions.subject, actions.repo, thread.id, body)
                setReplying(false)
                await actions.reload()
              }}
            />
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {thread.canReply && (
                <button type="button" className="er-btn er-btn-sm" onClick={() => setReplying(true)}>
                  Reply
                </button>
              )}
              {!thread.resolved && thread.canResolve && (
                <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void resolve.run(true)} disabled={resolve.pending}>
                  Resolve
                </button>
              )}
              {thread.resolved && thread.canUnresolve && (
                <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void resolve.run(false)} disabled={resolve.pending}>
                  Unresolve
                </button>
              )}
              {resolve.error && <span className="error-text" style={{ fontSize: 13 }}>{resolve.error}</span>}
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function threadActions(model: ThreadsModel, repo: string, conversation: PrConversation): ThreadActions {
  return { subject: model.subject, repo, viewer: conversation.viewer, seenAt: model.seenAt, pending: Boolean(conversation.pendingReviewId), reload: model.reload }
}

/** The last lines of the diff hunk a comment was written on: what the code looked like then. */
function HunkTail({ hunk }: { hunk: string }): ReactElement {
  const lines = hunk.split('\n').slice(-6)
  return (
    <pre className="mono" style={{ margin: 0, padding: '6px 10px', background: 'var(--forge-900)', color: 'var(--term-text)', borderRadius: 8, fontSize: 11.5, lineHeight: 1.45, overflowX: 'auto' }}>
      {lines.map((line, index) => (
        <div key={index} style={{ color: line.startsWith('+') ? 'var(--term-add)' : line.startsWith('-') ? 'var(--term-del)' : line.startsWith('@@') ? 'var(--aqua-400)' : undefined }}>
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}

const EVENT_LABEL: Record<ReviewEvent, string> = { COMMENT: 'Comment', APPROVE: 'Approve', REQUEST_CHANGES: 'Request changes' }
const SUBMITTED_LABEL = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', COMMENTED: 'Commented', DISMISSED: 'Dismissed' } as const

/** The box that submits your pending review: a summary and Comment, Approve or Request changes. */
function SubmitReview({ model, repo, conversation }: { model: ThreadsModel; repo: string; conversation: PrConversation }): ReactElement {
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState('')
  const own = conversation.author === conversation.viewer
  const [event, setEvent] = useState<ReviewEvent>('COMMENT')
  const drafts = draftCount(conversation)
  const submit = useAction(async () => {
    await window.eregion.submitReview(model.subject, repo, event, body)
    setOpen(false)
    setBody('')
    setEvent('COMMENT')
    await model.reload()
  })
  if (!open) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="er-btn er-btn-primary er-btn-sm" onClick={() => setOpen(true)}>
          Submit review
        </button>
        <span className="muted" style={{ fontSize: 13 }}>
          {drafts === 0 ? 'No drafts yet' : `${drafts} draft${drafts === 1 ? '' : 's'}`}
        </span>
      </div>
    )
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, border: '1px solid var(--border-200)', borderRadius: 10, background: 'var(--surface-25, #F7F8FB)' }}>
      <textarea className="textarea" rows={4} value={body} autoFocus placeholder="Summary (optional for Approve)" onChange={(change) => setBody(change.target.value)} style={{ fontSize: 13 }} />
      <div role="radiogroup" aria-label="Review" style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
        {(['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as ReviewEvent[]).map((option) => (
          <label key={option} style={{ display: 'flex', gap: 8, alignItems: 'center', opacity: own && option !== 'COMMENT' ? 0.5 : 1 }} title={own && option !== 'COMMENT' ? "GitHub doesn't let you approve or request changes on your own PR" : undefined}>
            <input type="radio" name={`review-event-${repo}`} checked={event === option} disabled={own && option !== 'COMMENT'} onChange={() => setEvent(option)} />
            {EVENT_LABEL[option]}
          </label>
        ))}
      </div>
      <span className="muted" style={{ fontSize: 12 }}>
        {drafts > 0 ? `Submitting ${drafts} comment${drafts === 1 ? '' : 's'} as ${conversation.viewer}.` : `Submitting as ${conversation.viewer}.`} Everyone on the PR will see it.
      </span>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="er-btn er-btn-primary er-btn-sm" onClick={() => void submit.run()} disabled={submit.pending}>
          {submit.pending ? 'Submitting…' : 'Submit'}
        </button>
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setOpen(false)} disabled={submit.pending}>
          Cancel
        </button>
        {submit.error && <span className="error-text" style={{ fontSize: 13 }}>{submit.error}</span>}
      </div>
    </div>
  )
}

/**
 * Beside the diff: per PR, submitting your review, the description, comments not tied to a line, submitted
 * reviews, and threads on code that has since changed.
 */
export function ConversationPanel({ model, showDescription = true, onOpenThread }: { model: ThreadsModel; showDescription?: boolean; onOpenThread?(repo: string, path: string): void }): ReactElement {
  const entries = [...model.byRepo.values()]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 12, fontSize: 13 }}>
      {model.loading && entries.length === 0 && <span className="muted">Loading comments…</span>}
      {model.error && <span className="error-text">{model.error}</span>}
      {!model.loading && entries.length === 0 && !model.error && <span className="muted">No GitHub PR yet, so there are no comments.</span>}
      {entries.map((entry) => {
        if (!entry.conversation) {
          return (
            <section key={entry.repo} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h3 style={{ fontSize: 14 }}>{entry.repo}</h3>
              <span className="error-text">Couldn't read the PR's comments: {entry.error}</span>
            </section>
          )
        }
        const conversation = entry.conversation
        const actions = threadActions(model, entry.repo, conversation)
        const outdated = conversation.threads.filter((thread) => thread.outdated)
        return (
          <section key={entry.repo} aria-label={`${entry.repo} conversation`} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {entries.length > 1 && (
              <h3 style={{ fontSize: 14 }}>
                {entry.repo} #{conversation.number}
              </h3>
            )}
            {conversation.state === 'open' ? <SubmitReview model={model} repo={entry.repo} conversation={conversation} /> : <span className="muted">This PR is {conversation.state}.</span>}
            {showDescription && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--ink-600)' }}>Description</span>
                {conversation.body.trim() ? <Markdown source={conversation.body} /> : <span className="muted">No description.</span>}
              </div>
            )}
            {conversation.reviews.some((review) => review.body.trim() || review.state !== 'COMMENTED') && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--ink-600)' }}>Reviews</span>
                {conversation.reviews.filter((review) => review.body.trim() || review.state !== 'COMMENTED').map((review) => (
                  <div key={review.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
                      <strong style={{ fontSize: 13 }}>{review.author}</strong>
                      <Chip tone={review.state === 'CHANGES_REQUESTED' ? 'amber' : review.state === 'APPROVED' ? 'info' : 'neutral'}>{SUBMITTED_LABEL[review.state]}</Chip>
                      <span className="muted">{ago(review.submittedAt)}</span>
                    </div>
                    {review.body.trim() && <Markdown source={review.body} />}
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--ink-600)' }}>Conversation</span>
              {conversation.comments.length === 0 && <span className="muted">No comments yet.</span>}
              {conversation.comments.map((comment) => (
                <div key={comment.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
                    <strong style={{ fontSize: 13 }}>{comment.author}</strong>
                    <span className="muted">{ago(comment.createdAt)}</span>
                    {isNewComment({ ...comment, pending: false }, conversation.viewer, model.seenAt) && <Chip tone="info">New</Chip>}
                  </div>
                  <Markdown source={comment.body} />
                </div>
              ))}
              <Composer
                placeholder="Comment on the PR"
                submitLabel="Comment"
                hint="Posted on GitHub straight away"
                autoFocus={false}
                onSubmit={async (body) => {
                  await window.eregion.addPrComment(model.subject, entry.repo, body)
                  await model.reload()
                }}
              />
            </div>
            {outdated.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--ink-600)' }}>On code that has since changed</span>
                {outdated.map((thread) => (
                  <div key={thread.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <button type="button" className="mono" onClick={() => onOpenThread?.(entry.repo, thread.path)} style={{ border: 'none', background: 'none', padding: 0, cursor: onOpenThread ? 'pointer' : 'default', font: 'inherit', fontSize: 12, textAlign: 'left', color: 'var(--primary-700)' }}>
                      {thread.path}
                      {thread.originalLine ? `:${thread.originalLine}` : ''}
                    </button>
                    {thread.comments[0]?.diffHunk && <HunkTail hunk={thread.comments[0].diffHunk} />}
                    <ThreadCard thread={thread} actions={actions} />
                  </div>
                ))}
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
