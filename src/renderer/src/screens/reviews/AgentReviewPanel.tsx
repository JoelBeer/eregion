import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { AgentReview, PostedFinding } from '@shared/agentReview'
import type { Review } from '@shared/reviews'
import { SessionPanel, useRun } from '../../components/SessionPanel'
import { useAction, useQuery } from '../../hooks'
import { Severity } from '../ticket/panels'
import { RunSteps } from '../ticket/RunSteps'

/** The crew member picked by default: the first Reviewer, as the main process picks. */
function defaultCrewId(crew: { id: number; role: string }[]): number | null {
  return (crew.find((member) => member.role === 'Reviewer') ?? crew.find((member) => member.role !== 'Forge only') ?? crew[0])?.id ?? null
}

/** What became of a finding on GitHub, in a few words. */
function outcomeLabel(finding: PostedFinding, posting: boolean): { text: string; tone: 'ok' | 'muted' | 'error' } {
  const outcome = finding.outcome
  if (!outcome) return { text: posting ? 'Adding…' : 'Not added', tone: 'muted' }
  if (outcome.kind === 'line') return { text: `Draft on line ${outcome.line}`, tone: 'ok' }
  if (outcome.kind === 'file') return { text: 'Draft on the file', tone: 'ok' }
  if (outcome.kind === 'kept') return { text: `Only here: ${outcome.reason}`, tone: 'muted' }
  return { text: `Couldn't add it: ${outcome.reason}`, tone: 'error' }
}

function where(finding: PostedFinding): string {
  if (finding.line === null) return finding.path
  return finding.startLine !== null ? `${finding.path}:${finding.startLine}–${finding.line}` : `${finding.path}:${finding.line}`
}

/**
 * Re-reads the agent review at most once a second while its run sends events, so its steps keep up, and every
 * 5 seconds while it's busy in case a step changes without one.
 */
function useAgentReview(projectId: number, reviewId: number): { data: AgentReview | null | undefined; error: string | null; reload: () => Promise<void> } {
  const query = useQuery(() => window.eregion.getAgentReview(reviewId), [reviewId], (event) => event.type === 'agent-review-changed' && event.reviewId === reviewId && event.projectId === projectId)
  const runId = query.data?.runId ?? null
  const busy = query.data?.state === 'running' || query.data?.state === 'posting'
  const reload = useRef(query.reload)
  reload.current = query.reload
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => void reload.current(), 5000)
    return () => clearInterval(timer)
  }, [busy])
  useEffect(() => {
    if (runId === null) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const unsubscribe = window.eregion.onEvent((event) => {
      if ((event.type === 'run-event' || event.type === 'run-state') && event.runId === runId && !timer) {
        timer = setTimeout(() => {
          timer = null
          void reload.current()
        }, 1000)
      }
    })
    return () => {
      unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [runId])
  return { data: query.data, error: query.error, reload: query.reload }
}

/**
 * An agent's review of the PR: start it, watch its steps (and what it's doing, if you want), then its findings,
 * each added to your pending review as a draft for you to edit, delete or add to before you submit.
 */
export function AgentReviewPanel({
  review,
  onOpenThread,
  onOpenFile,
  onDraftsAdded
}: {
  review: Review
  onOpenThread: (threadId: string) => void
  onOpenFile: (path: string) => void
  /** Called once its findings are on GitHub, so the diff's threads can be read again. */
  onDraftsAdded: () => void
}): ReactElement {
  const agent = useAgentReview(review.projectId, review.id)
  const crew = useQuery(() => window.eregion.listCrew(), [], (event) => event.type === 'crew-changed')
  const [crewId, setCrewId] = useState<number | null>(null)
  const [watching, setWatching] = useState(false)
  const [open, setOpen] = useState(true)
  const current = agent.data ?? null
  const view = useRun(watching ? (current?.runId ?? null) : null)
  const members = crew.data ?? []
  const chosen = crewId ?? defaultCrewId(members)
  const isPr = review.kind === 'pr' && Boolean(review.prUrl)

  const start = useAction(async () => {
    await window.eregion.startAgentReview(review.id, chosen)
    setOpen(true)
    await agent.reload()
  })
  const stop = useAction(async () => {
    if (current?.runId) await window.eregion.stopRun(current.runId)
  })

  // Once the findings are on GitHub, the diff reads its threads again to show them as drafts.
  const lastState = useRef(current?.state)
  useEffect(() => {
    if (current?.state === 'done' && lastState.current && lastState.current !== 'done') onDraftsAdded()
    lastState.current = current?.state
  }, [current?.state, onDraftsAdded])

  if (agent.error) return <span className="error-text">Couldn't read the agent review: {agent.error}</span>
  if (agent.data === undefined) return <></>

  const running = current?.state === 'running'
  const posting = current?.state === 'posting'
  const busy = running || posting
  const added = current?.findings.filter((finding) => finding.outcome?.kind === 'line' || finding.outcome?.kind === 'file').length ?? 0
  const crewName = current?.crewName ?? members.find((member) => member.id === chosen)?.name ?? 'The agent'
  const crewPicker =
    members.length > 1 ? (
      <select className="input" aria-label="Who reviews" style={{ width: 'auto' }} value={chosen ?? ''} onChange={(event) => setCrewId(Number(event.target.value))}>
        {members.map((member) => (
          <option key={member.id} value={member.id}>
            {member.name} ({member.role})
          </option>
        ))}
      </select>
    ) : null
  const startButton = (label: string, primary: boolean): ReactElement => (
    <>
      {crewPicker}
      <button type="button" className={`er-btn er-btn-sm${primary ? ' er-btn-primary' : ''}`} onClick={() => void start.run()} disabled={start.pending || chosen === null || review.state !== 'open'}>
        {start.pending ? 'Starting…' : label}
      </button>
    </>
  )

  let status: string
  if (!current) status = isPr ? 'A crew member goes through the PR step by step. What it finds becomes draft comments in your review, for you to edit, delete or add to before you submit.' : 'A crew member goes through the branch step by step and lists what it finds. A branch has no PR, so nothing goes to GitHub.'
  else if (running) status = `${current.crewName} is reviewing the code${current.progress ? '' : ' and listing its steps'}.`
  else if (posting) status = `Adding ${current.findings.length} finding${current.findings.length === 1 ? '' : 's'} to your review as drafts…`
  else if (current.state === 'done')
    status =
      current.findings.length === 0
        ? `${current.crewName} found nothing to raise.`
        : isPr
          ? `${current.crewName} found ${current.findings.length}. ${added === current.findings.length ? 'All are' : `${added} ${added === 1 ? 'is' : 'are'}`} in your review as drafts, under your name and only seen by you until you submit.`
          : `${current.crewName} found ${current.findings.length}.`
  else status = current.state === 'stopped' ? 'The agent review was stopped.' : "The agent review didn't finish."

  return (
    <section className="panel" aria-label="Agent review" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 16 }}>Agent review</h2>
        {busy && <span className="er-spinner er-spinner-xs" aria-hidden />}
        <span className="muted" style={{ fontSize: 13, flex: '1 1 240px' }}>
          {status}
        </span>
        {!current && startButton('Start agent review', true)}
        {running && (
          <>
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setWatching((on) => !on)}>
              {watching ? "Hide what it's doing" : "Show what it's doing"}
            </button>
            <button type="button" className="er-btn er-btn-sm" onClick={() => void stop.run()} disabled={stop.pending}>
              {stop.pending ? 'Stopping…' : 'Stop'}
            </button>
          </>
        )}
        {current && !busy && (
          <>
            {current.findings.length > 0 && (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setOpen((on) => !on)}>
                {open ? 'Hide findings' : 'Show findings'}
              </button>
            )}
            {current.runId !== null && (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setWatching((on) => !on)}>
                {watching ? 'Hide its conversation' : 'Show its conversation'}
              </button>
            )}
            {startButton(current.state === 'done' ? 'Review again' : 'Try again', false)}
          </>
        )}
      </div>
      {(start.error || stop.error) && <span className="error-text">{start.error ?? stop.error}</span>}
      {current?.note && <span className={current.state === 'done' ? 'muted' : 'error-text'} style={{ fontSize: 13 }}>{current.note}</span>}

      {current?.progress && (running || (open && current.state !== 'done')) && <RunSteps progress={current.progress} stageName="Agent review" crewName={crewName} running={running} />}

      {current?.summary && open && <p style={{ margin: 0, fontSize: 14 }}>{current.summary}</p>}

      {current && current.findings.length > 0 && open && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Findings">
          {current.findings.map((finding) => {
            const outcome = outcomeLabel(finding, posting)
            const threadId = finding.outcome && (finding.outcome.kind === 'line' || finding.outcome.kind === 'file') ? finding.outcome.threadId : null
            return (
              <li key={finding.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--divider-100, #E6EEF2)', flexWrap: 'wrap' }}>
                <Severity severity={finding.severity} />
                <button
                  type="button"
                  className="er-btn-link"
                  style={{ flex: '1 1 260px', textAlign: 'left', background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit', font: 'inherit' }}
                  title={threadId ? 'Go to the draft in the diff' : 'Open the file in the diff'}
                  onClick={() => (threadId ? onOpenThread(threadId) : onOpenFile(finding.path))}
                >
                  <strong>{finding.title}</strong> <span className="mono muted" style={{ fontSize: 12 }}>{where(finding)}</span>
                </button>
                <span className={outcome.tone === 'error' ? 'error-text' : 'muted'} style={{ fontSize: 12, color: outcome.tone === 'ok' ? 'var(--teal-700, #0F766E)' : undefined }}>
                  {outcome.text}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {current?.state === 'done' && added > 0 && open && (
        <span className="muted" style={{ fontSize: 13 }}>
          Edit or delete each draft where it sits in the diff, add your own, then Submit review in the conversation panel. Nothing is posted until you do.
        </span>
      )}

      {watching && current?.runId !== null && current && (
        <SessionPanel crew={members.find((member) => member.id === current.crewId)} view={view} stageLabel="Agent review" minHeight={320} placeholder={<span>Starting…</span>} />
      )}
    </section>
  )
}
