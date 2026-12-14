import { useEffect, useState, type ReactElement } from 'react'
import { waitingRows, type ReviewRequest, type ReviewSummary } from '@shared/reviews'
import { useAction, useQuery } from '../../hooks'
import { href, navigate } from '../../router'

function ago(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`
  return `${Math.round(seconds / 86_400)} d ago`
}

function Chip({ children, tone = 'neutral', title }: { children: string; tone?: 'neutral' | 'amber' | 'info'; title?: string }): ReactElement {
  const colours = { neutral: ['var(--neutral-bg)', 'var(--ink-600)'], amber: ['var(--amber-100)', 'var(--amber-800)'], info: ['var(--aqua-50)', 'var(--info-text)'] }[tone]
  return (
    <span title={title} style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: colours[0], color: colours[1], whiteSpace: 'nowrap' }}>
      {children}
    </span>
  )
}

/** "3 new commits", "New commits" when the count isn't known, or nothing. */
export function updatedLabel(review: Pick<ReviewSummary, 'headSha' | 'remoteHeadSha' | 'newCommits'>): string | null {
  if (!review.remoteHeadSha || review.remoteHeadSha === review.headSha) return null
  if (review.newCommits) return `Updated: ${review.newCommits} new commit${review.newCommits === 1 ? '' : 's'}`
  return 'Updated'
}

function AgentChip({ review }: { review: ReviewSummary | null }): ReactElement | null {
  const agent = review?.agentReview
  if (!agent) return null
  if (agent.state === 'running' || agent.state === 'posting') return <Chip tone="info">Agent reviewing</Chip>
  if (agent.state === 'done') return <Chip tone="info" title="Its findings are drafts in your review">{agent.findings === 0 ? 'Agent found nothing' : `Agent found ${agent.findings}`}</Chip>
  return null
}

function WaitingRow({ request, review, projectId }: { request: ReviewRequest | null; review: ReviewSummary | null; projectId: number }): ReactElement {
  const reviewId = review?.id ?? request?.reviewId ?? null
  const open = async (): Promise<number> => {
    if (reviewId !== null) return reviewId
    if (!request) throw new Error('Nothing to open')
    return (await window.eregion.startReview(projectId, { url: request.url })).id
  }
  const start = useAction(async () => navigate({ name: 'review', projectId, reviewId: await open() }))
  const startAgent = useAction(async () => {
    const id = await open()
    await window.eregion.startAgentReview(id, null)
    navigate({ name: 'review', projectId, reviewId: id })
  })
  const agentBusy = review?.agentReview?.state === 'running' || review?.agentReview?.state === 'posting'
  const updated = review ? updatedLabel(review) : null
  const label = request ? `${request.repo} #${request.number}` : review ? `${review.repo} ${review.kind === 'pr' ? `#${review.prNumber}` : review.headRef}` : ''
  const title = request?.title ?? review?.title ?? ''
  const byline = request ? `${request.author} · updated ${ago(request.updatedAt)}` : review ? `${review.author ? `${review.author} · ` : ''}into ${review.baseRef} · you started this from a ${review.kind === 'pr' ? 'link' : 'branch'}` : ''
  const error = start.error ?? startAgent.error
  return (
    <li style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderTop: '1px solid var(--divider-100, #E6EEF2)', flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 240 }}>
        <span>
          <span className="mono muted" style={{ fontSize: 13 }}>
            {label}
          </span>{' '}
          <strong>{title}</strong>
        </span>
        <span className="muted" style={{ fontSize: 13 }}>
          {byline}
        </span>
      </div>
      {request?.draft && <Chip>Draft</Chip>}
      {updated && (
        <Chip tone="amber" title="The author pushed after you opened this review. Pull latest on the review brings them in.">
          {updated}
        </Chip>
      )}
      {review && review.newComments > 0 && (
        <Chip tone="info" title="Comments by other people since you last opened this review">{`${review.newComments} new comment${review.newComments === 1 ? '' : 's'}`}</Chip>
      )}
      <AgentChip review={review} />
      {!agentBusy && (review?.agentReview?.state !== 'done') && (
        <button type="button" className="er-btn er-btn-sm" onClick={() => void startAgent.run()} disabled={startAgent.pending || start.pending} title="A crew member reviews it; what it finds becomes draft comments in your review">
          {startAgent.pending ? 'Starting…' : 'Agent review'}
        </button>
      )}
      {reviewId !== null ? (
        <a className="er-btn er-btn-sm er-btn-primary" href={href({ name: 'review', projectId, reviewId })}>
          Open review
        </a>
      ) : (
        <button type="button" className="er-btn er-btn-sm er-btn-primary" onClick={() => void start.run()} disabled={start.pending || startAgent.pending}>
          {start.pending ? 'Fetching…' : 'Start review'}
        </button>
      )}
      {review?.checkError && (
        <span className="muted" style={{ fontSize: 12, flexBasis: '100%' }}>
          Couldn't check GitHub: {review.checkError}
        </span>
      )}
      {error && <span className="error-text" style={{ flexBasis: '100%' }}>{error}</span>}
    </li>
  )
}

/**
 * Reviews: PRs on this project's repos waiting for your review, the reviews you have open, and a box to review
 * any PR (from its link) or branch. Each review gets its own detached worktree.
 */
export function Reviews({ projectId }: { projectId: number }): ReactElement {
  const project = useQuery(() => window.eregion.getProject(projectId), [projectId])
  const requests = useQuery(() => window.eregion.listReviewRequests(projectId), [projectId], (event) => event.type === 'reviews-changed' && event.projectId === projectId)
  const reviews = useQuery(() => window.eregion.listReviews(projectId), [projectId], (event) => event.type === 'reviews-changed' && event.projectId === projectId)
  const [link, setLink] = useState('')
  const [repoId, setRepoId] = useState<number | null>(null)
  const [branch, setBranch] = useState('')

  // GitHub is checked again every 2 minutes and when the window gets focus.
  useEffect(() => {
    const again = (): void => {
      void requests.reload()
      void reviews.reload()
    }
    const timer = setInterval(again, 2 * 60_000)
    window.addEventListener('focus', again)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', again)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  const repos = project.data?.repos ?? []
  const chosenRepo = repoId ?? repos[0]?.id ?? null
  // Origin's branches of the chosen repo, offered as you type (any name still works).
  const remoteBranches = useQuery(
    () => (chosenRepo === null ? Promise.resolve([]) : window.eregion.getGitRefs(chosenRepo).then((refs) => refs.remotes.filter((item) => item.name.startsWith('origin/')).map((item) => item.name.slice('origin/'.length)))),
    [chosenRepo]
  )
  const startLink = useAction(async () => {
    const review = await window.eregion.startReview(projectId, { url: link })
    navigate({ name: 'review', projectId, reviewId: review.id })
  })
  const startBranch = useAction(async () => {
    if (chosenRepo === null) return
    const review = await window.eregion.startReview(projectId, { repoId: chosenRepo, branch })
    navigate({ name: 'review', projectId, reviewId: review.id })
  })
  const githubRepos = repos.filter((repo) => repo.githubRepo)
  const rows = requests.data || reviews.data ? waitingRows(requests.data ?? [], reviews.data ?? []) : []

  return (
    <main style={{ flex: 1, minWidth: 0, padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <header style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h1 style={{ fontSize: 26 }}>Reviews</h1>
        <span className="muted">Review a colleague's PR or branch in its own worktree, with its GitHub comments beside the code. Once you've submitted your review, it drops off this list.</span>
      </header>

      <section className="panel" aria-label="Waiting for your review">
        <h2 style={{ fontSize: 17 }}>Waiting for your review</h2>
        {requests.error && <span className="error-text">Couldn't ask GitHub: {requests.error}</span>}
        {reviews.error && <span className="error-text">{reviews.error}</span>}
        {githubRepos.length > 0 && !requests.data && !requests.error && <span className="muted">Asking GitHub…</span>}
        {(githubRepos.length === 0 || requests.data || requests.error) && reviews.data && rows.length === 0 && (
          <span className="muted">
            {githubRepos.length === 0
              ? "None of this project's repos is on GitHub, so no PRs are listed. You can still review a branch below."
              : `No open PRs on ${githubRepos.map((repo) => repo.githubRepo).join(', ')} are waiting for your review.`}
          </span>
        )}
        {rows.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {rows.map((row) => (
              <WaitingRow key={row.request?.url ?? `review-${row.review?.id}`} request={row.request} review={row.review} projectId={projectId} />
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-label="Review a PR or branch">
        <h2 style={{ fontSize: 17 }}>Review a PR or branch</h2>
        <form
          style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
          onSubmit={(event) => {
            event.preventDefault()
            void startLink.run()
          }}
        >
          <label htmlFor="review-link" style={{ fontSize: 14 }}>
            PR link
          </label>
          <input id="review-link" className="input" style={{ flex: '1 1 320px' }} placeholder="https://github.com/owner/repo/pull/123" value={link} onChange={(event) => setLink(event.target.value)} />
          <button type="submit" className="er-btn er-btn-primary" disabled={!link.trim() || startLink.pending}>
            {startLink.pending ? 'Fetching…' : 'Start review'}
          </button>
        </form>
        {startLink.error && <span className="error-text">{startLink.error}</span>}
        {repos.length > 0 && (
          <form
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
            onSubmit={(event) => {
              event.preventDefault()
              void startBranch.run()
            }}
          >
            <label htmlFor="review-branch" style={{ fontSize: 14 }}>
              Or a branch of
            </label>
            {repos.length > 1 ? (
              <select className="input" aria-label="Repo" style={{ width: 'auto' }} value={chosenRepo ?? ''} onChange={(event) => setRepoId(Number(event.target.value))}>
                {repos.map((repo) => (
                  <option key={repo.id} value={repo.id}>
                    {repo.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="mono">{repos[0].name}</span>
            )}
            <input id="review-branch" className="input" list="review-branches" style={{ flex: '1 1 240px' }} placeholder="feature/invoices" value={branch} onChange={(event) => setBranch(event.target.value)} />
            <datalist id="review-branches">
              {(remoteBranches.data ?? []).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <button type="submit" className="er-btn" disabled={!branch.trim() || startBranch.pending}>
              {startBranch.pending ? 'Fetching…' : 'Start review'}
            </button>
          </form>
        )}
        {startBranch.error && <span className="error-text">{startBranch.error}</span>}
        <span className="muted" style={{ fontSize: 13 }}>
          Eregion fetches it into a worktree of its own under ~/.eregion, detached, so none of your branches change and there's nothing to push.
        </span>
      </section>
    </main>
  )
}
