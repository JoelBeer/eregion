import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { reviewSubject } from '@shared/diffReview'
import type { ReviewSummary } from '@shared/reviews'
import { DiffView } from '../../components/diff/DiffView'
import { ConversationPanel, useThreads } from '../../components/diff/threads'
import { errorMessage, useAction, useQuery } from '../../hooks'
import { href, navigate } from '../../router'
import { AgentReviewPanel } from './AgentReviewPanel'
import { useCrew } from '../Board'
import { useWalkthrough, Walkthrough } from '../walkthrough/Walkthrough'
import { updatedLabel } from './Reviews'

/**
 * One review: the PR or branch in the diff viewer, with its GitHub threads on their lines and the conversation
 * beside it. New pushes don't change the code under you: a bar offers Pull latest.
 */
export function ReviewScreen({ projectId, reviewId }: { projectId: number; reviewId: number }): ReactElement {
  const review = useQuery(() => window.eregion.getReview(reviewId), [reviewId], (event) => event.type === 'reviews-changed' && event.projectId === projectId)
  const place = useQuery(() => window.eregion.getReviewGitPlace(reviewId), [reviewId, review.data?.headSha])
  const headSha = review.data?.headSha
  const diff = useQuery(() => window.eregion.getReviewDiff(reviewId), [reviewId, headSha])
  const subject = reviewSubject(reviewId)
  const threads = useThreads(subject)
  const [status, setStatus] = useState<ReviewSummary | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [openFile, setOpenFile] = useState<{ repo: string; path: string; at: number } | null>(null)
  const [openThread, setOpenThread] = useState<string | null>(null)
  const reloadThreads = threads.reload
  const draftsAdded = useCallback(() => void reloadThreads(), [reloadThreads])
  const [confirmRemove, setConfirmRemove] = useState(false)
  // Interactive review: a guide takes you through the PR out loud, and comments you agree go in your pending review.
  const crew = useCrew()
  const walk = useWalkthrough({ reviewId })
  const [walking, setWalking] = useState(false)
  const startWalk = useAction(async () => {
    await window.eregion.startReviewWalkthrough(reviewId, null)
    setWalking(true)
  })
  const walkOpen = walk.view && (walk.view.state === 'preparing' || walk.view.state === 'ready')

  // Checks GitHub for new pushes and the PR's state: now, every 2 minutes, and when the window gets focus.
  const check = useCallback(() => {
    window.eregion.refreshReview(reviewId).then(
      (result) => {
        setStatus(result)
        setStatusError(null)
      },
      (error: unknown) => setStatusError(errorMessage(error))
    )
  }, [reviewId])
  useEffect(() => {
    check()
    const timer = setInterval(check, 2 * 60_000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [check])

  const pull = useAction(async () => {
    await window.eregion.pullReview(reviewId)
    await review.reload()
    check()
    await threads.reload()
  })
  const remove = useAction(async () => {
    await window.eregion.removeReview(reviewId)
    navigate({ name: 'reviews', projectId })
  })

  if (review.error) return <main style={{ padding: '24px 28px' }} className="error-text">{review.error}</main>
  if (!review.data) return <main style={{ padding: '24px 28px' }} className="muted">Loading…</main>
  const current = review.data
  const latest = status ?? null
  const updated = latest ? updatedLabel({ ...latest, headSha: current.headSha }) : null
  const state = latest?.state ?? current.state
  const isPr = current.kind === 'pr' && current.prUrl

  return (
    <main style={{ flex: 1, minWidth: 0, padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <a href={href({ name: 'reviews', projectId })} style={{ fontSize: 13, fontWeight: 600, textDecoration: 'none' }}>
        ← Reviews
      </a>
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <span className="mono muted" style={{ fontSize: 14 }}>
          {current.repo} {current.kind === 'pr' ? `#${current.prNumber}` : ''}
        </span>
        <h1 style={{ fontSize: 24 }}>{current.title}</h1>
        {state !== 'open' && <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 10px', borderRadius: 999, background: 'var(--neutral-bg)', color: 'var(--ink-600)' }}>{state === 'merged' ? 'Merged' : state === 'closed' ? 'Closed' : 'Removed'}</span>}
        <div style={{ flex: '1 1 40px' }} />
        {isPr && (
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void window.eregion.openExternal(current.prUrl as string)}>
            Open on GitHub
          </button>
        )}
        {state === 'open' &&
          (walking || walkOpen ? (
            <button type="button" className="er-btn er-btn-sm" aria-pressed={walking} onClick={() => setWalking(!walking)}>
              {walking ? 'Back to the diff' : 'Back to the walkthrough'}
            </button>
          ) : (
            <button type="button" className="er-btn er-btn-sm er-btn-primary" onClick={() => void startWalk.run()} disabled={startWalk.pending} title="A guide takes you through the PR out loud, stop by stop; comments you agree go in your pending review">
              Walk me through it
            </button>
          ))}
        {confirmRemove ? (
          <span style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            Delete this review's worktree? The {isPr ? 'PR' : 'branch'} isn't touched.
            <button type="button" className="er-btn er-btn-sm" onClick={() => void remove.run()} disabled={remove.pending}>
              Remove
            </button>
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setConfirmRemove(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setConfirmRemove(true)}>
            Remove
          </button>
        )}
      </header>
      <span className="muted" style={{ fontSize: 13, marginTop: -8 }}>
        {current.author ? `${current.author} wants to merge ` : ''}
        <span className="mono">{current.headRef}</span> into <span className="mono">{current.baseRef}</span>
        {place.data?.since && (
          <>
            {' '}· {place.data.count ? `${place.data.count} commit${place.data.count === 1 ? '' : 's'} since` : 'tagged'} <span className="mono">{place.data.since}</span>
          </>
        )}
      </span>
      {remove.error && <span className="error-text">{remove.error}</span>}
      {startWalk.error && <span className="error-text">{startWalk.error}</span>}

      {updated && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 10, background: 'var(--amber-100)', color: 'var(--amber-800)', flexWrap: 'wrap' }}>
          <span>
            {latest?.newCommits ? `The author pushed ${latest.newCommits} commit${latest.newCommits === 1 ? '' : 's'}` : 'The author pushed'} since you opened this. The code here is still what you started reviewing.
          </span>
          <button type="button" className="er-btn er-btn-sm" onClick={() => void pull.run()} disabled={pull.pending}>
            {pull.pending ? 'Pulling…' : 'Pull latest'}
          </button>
          {pull.error && <span className="error-text">{pull.error}</span>}
        </div>
      )}
      {state !== 'open' && state !== 'removed' && (
        <div style={{ padding: '10px 14px', borderRadius: 10, background: 'var(--aqua-50)', color: 'var(--ink-deep, #06304A)' }}>
          This {isPr ? 'PR' : 'branch'} is {state}. Remove the review when you're done with it, to delete its worktree.
        </div>
      )}
      {statusError && (
        <span className="muted" style={{ fontSize: 13 }}>
          Couldn't check GitHub for new pushes: {statusError}
        </span>
      )}

      <AgentReviewPanel
        review={current}
        onOpenThread={(threadId) => setOpenThread(threadId)}
        onOpenFile={(path) => setOpenFile({ repo: current.repo, path, at: Date.now() })}
        onDraftsAdded={draftsAdded}
      />

      {walking && <Walkthrough subject={{ reviewId }} crew={crew} />}
      {!walking && diff.error && <span className="error-text">{diff.error}</span>}
      {!walking && !diff.data && !diff.error && <span className="muted">Loading the diff…</span>}
      {!walking && diff.data && (
        <DiffView
          subject={subject}
          repos={diff.data}
          threads={isPr ? threads : undefined}
          aside={isPr ? <ConversationPanel model={threads} onOpenThread={(repo, path) => setOpenFile({ repo, path, at: Date.now() })} /> : undefined}
          asideLabel="Conversation"
          openFile={openFile}
          openThread={openThread}
        />
      )}
    </main>
  )
}
