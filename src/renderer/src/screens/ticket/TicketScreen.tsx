import { GitTab } from './GitTab'
import { Walkthrough } from '../walkthrough/Walkthrough'
import { usageLimitMessage } from '@shared/agent'
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { noCostLabel } from '@shared/connectors'
import { ticketSubject } from '@shared/diffReview'
import { SOURCE_NAMES } from '@shared/sources'
import { hasProveStage, isGenericStage, opensOnStage, sendBackTarget, writesChecks, writesSpec, type StageConfig } from '@shared/pipeline'
import { useConnectors } from '../../agents'
import type { CrewMember, RunSummary } from '@shared/runs'
import type { RepoDiff, TicketDetail, TicketOutputs } from '@shared/ticketDetail'
import { DiffView } from '../../components/diff/DiffView'
import { ConversationPanel, useThreads } from '../../components/diff/threads'
import { CommentPicker } from './CommentPicker'
import type { PullRequest } from '@shared/integrations'
import type { Ticket } from '@shared/tickets'
import { Markdown } from '../../components/Markdown'
import { SessionPanel, useRun } from '../../components/SessionPanel'
import { Stepper, StatusPill, type Step } from '../../components/ui'
import { useAction } from '../../hooks'
import { href, navigate, type TicketTab } from '../../router'
import { useCrew } from '../Board'
import { EnvironmentLight, EnvironmentSetup } from './Environment'
import { OpenFileButton, ReviewDecision, Severity, StopBanner } from './panels'
import { PlanFlow } from './PlanFlow'
import { ProofCards, proofSummary } from './Proof'
import { RunSteps } from './RunSteps'
import { CiPanel, DoneSummary, LinearDetails, PrPanel, usePrs } from './shipping'

function crewForStage(stage: StageConfig | undefined, crew: CrewMember[]): CrewMember | undefined {
  if (!stage) return undefined
  return crew.find((member) => member.id === stage.crewId) ?? crew.find((member) => member.role === stage.crewRole) ?? crew[0]
}

/** Ticket detail and outputs, refreshed on the ticket's events; outputs at most every 2 s while agents write. */
function useTicket(ticketId: number): { detail: TicketDetail | undefined; outputs: TicketOutputs | undefined; error: string | null } {
  const [detail, setDetail] = useState<TicketDetail>()
  const [outputs, setOutputs] = useState<TicketOutputs>()
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    let cancelled = false
    const loadDetail = (): void => {
      window.eregion.getTicket(ticketId).then(
        (result) => !cancelled && setDetail(result),
        (caught: Error) => !cancelled && setError(caught.message)
      )
    }
    const loadOutputs = (): void => {
      window.eregion.getTicketOutputs(ticketId).then(
        (result) => !cancelled && setOutputs(result),
        () => undefined
      )
    }
    loadDetail()
    loadOutputs()
    const unsubscribe = window.eregion.onEvent((event) => {
      if (event.type === 'ticket-changed' && event.ticketId === ticketId) {
        loadDetail()
        loadOutputs()
      } else if (event.type === 'environment' && event.environment.key === `ticket:${ticketId}`) {
        setDetail((current) => (current ? { ...current, environment: event.environment } : current))
      } else if (event.type === 'run-event' && event.event.kind === 'tool' && !timer.current) {
        timer.current = setTimeout(() => {
          timer.current = null
          loadOutputs()
        }, 2000)
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
      if (timer.current) clearTimeout(timer.current)
    }
  }, [ticketId])
  return { detail, outputs, error }
}

/** How a run ended, in a word or two: a usage limit isn't the agent failing. */
function runOutcome(run: RunSummary): string {
  return run.result === 'failed' && usageLimitMessage(run.endNote) ? 'usage limit' : run.result
}

function runLabel(run: RunSummary, stages: StageConfig[], crew: CrewMember[]): string {
  const stage = stages.find((item) => item.id === run.stage)
  const member = crew.find((item) => item.id === run.crewId)
  const pass = stage && isGenericStage(stage) ? ` ${run.loop}` : ''
  const name = stage?.name ?? (run.stage === 'walkthrough-change' ? 'Walkthrough change' : run.stage === 'walkthrough-stops' ? 'Walkthrough stops' : run.stage)
  return `${name}${pass} · ${member?.name ?? run.model}`
}

/** One output file: its name (and anything worth seeing at a glance) as a row that opens and closes it. */
function OutputFile({ name, badge, children }: { name: string; badge?: ReactNode; children: ReactNode }): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <article className="panel er-output">
      <button type="button" className="er-output-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`er-chevron${open ? ' open' : ''}`} aria-hidden>›</span>
        <span className="mono" style={{ fontWeight: 500 }}>{name}</span>
        {badge}
      </button>
      {open && children}
    </article>
  )
}

function OutputsTab({ ticketId, outputs }: { ticketId: number; outputs: TicketOutputs | undefined }): ReactElement {
  if (!outputs) return <span className="muted">Loading…</span>
  const review = outputs.review?.review
  const files = [
    outputs.plan && (
      <OutputFile key="plan" name="plan.md">
        <Markdown source={outputs.plan.markdown} />
      </OutputFile>
    ),
    outputs.spec && (
      <OutputFile key="spec" name="spec.md">
        <Markdown source={outputs.spec.markdown} />
      </OutputFile>
    ),
    outputs.checks && (
      <OutputFile key="checks" name="checks.md">
        <Markdown source={outputs.checks.markdown} />
      </OutputFile>
    ),
    outputs.buildNotes && (
      <OutputFile key="notes" name="build-notes.md">
        <Markdown source={outputs.buildNotes.markdown} />
      </OutputFile>
    ),
    outputs.review && (
      <OutputFile
        key="review"
        name="review.json"
        badge={
          review && (
            <StatusPill status={review.verdict === 'pass' ? 'passed' : 'failed'}>
              {review.verdict === 'pass' ? 'Pass' : 'Fail'} · loop {review.loop}
            </StatusPill>
          )
        }
      >
        {review?.summary && <span>{review.summary}</span>}
        {review && review.spec.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }}>
            <span className="label">Spec audit</span>
            {review.spec.map((check) => (
              <div key={check.id} style={{ display: 'flex', gap: 10 }}>
                <StatusPill status={check.met ? 'passed' : 'failed'}>{check.met ? 'Met' : 'Not met'}</StatusPill>
                <span>
                  <span className="mono">{check.id}</span> · {check.evidence}
                </span>
              </div>
            ))}
          </div>
        )}
        {review?.issues.map((issue) => (
          <div key={issue.id} style={{ display: 'flex', gap: 10, fontSize: 14 }}>
            <Severity severity={issue.severity} />
            <span>
              <span className="mono">
                {issue.repo}/{issue.file}
                {issue.line ? `:${issue.line}` : ''}
              </span>{' '}
              · {issue.problem} <span className="muted">Fix: {issue.fix}</span>
            </span>
            {issue.file && issue.repo && <OpenFileButton ticketId={ticketId} repo={issue.repo} file={issue.file} />}
          </div>
        ))}
        {outputs.review.problems.length > 0 && <span className="error-text">{outputs.review.problems.join('; ')}</span>}
        <pre className="mono" style={{ margin: 0, padding: '14px 16px', background: 'var(--forge-900)', color: 'var(--term-text, #D6ECEF)', borderRadius: 10, overflowX: 'auto', fontSize: 12.5 }}>
          {outputs.review.text}
        </pre>
      </OutputFile>
    ),
    outputs.fixes && (
      <OutputFile key="fixes" name="fixes.json">
        {outputs.fixes.fixes?.map((fix) => (
          <div key={fix.issueId} style={{ fontSize: 14 }}>
            <span className="mono">{fix.issueId}</span> · {fix.fixed ? `fixed in ${fix.files.join(', ')}` : `not fixed: ${fix.note}`}
          </div>
        ))}
      </OutputFile>
    ),
    outputs.reviewerNotes && (
      <OutputFile key="reviewer-notes" name="reviewer-notes.md">
        <Markdown source={outputs.reviewerNotes} />
      </OutputFile>
    ),
    outputs.buildLog && (
      <OutputFile key="build-log" name="build-log.md">
        <Markdown source={outputs.buildLog} />
      </OutputFile>
    )
  ].filter(Boolean)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {files.length ? files : <span className="muted">No output files yet.</span>}
      {outputs.history.length > 0 && (
        <span className="muted" style={{ fontSize: 13 }}>
          Earlier versions in <span className="mono">{outputs.dir}/history</span>: {outputs.history.join(', ')}
        </span>
      )}
    </div>
  )
}

/** The ticket's proof of work: one card per check, with the Prove stage's result and evidence. */
function ProofTab({ ticketId, outputs, hasProveStage: proves }: { ticketId: number; outputs: TicketOutputs | undefined; hasProveStage: boolean }): ReactElement {
  if (!outputs) return <span className="muted">Loading…</span>
  const proof = outputs.proof?.proof ?? null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 17 }}>Proof</h2>
        {proof && <StatusPill status={proof.verdict === 'pass' ? 'passed' : 'failed'}>{proof.verdict === 'pass' ? 'Passed' : 'Failed'}</StatusPill>}
        <span className="muted" style={{ fontSize: 13 }}>
          {proof
            ? `${proofSummary(proof)} · pass ${proof.pass}`
            : outputs.proof
              ? 'proof.json has problems, so its results are not shown.'
              : proves
                ? 'Not proved yet. The Prove stage runs these checks after Build.'
                : "Not proved: this ticket's pipeline has no Prove stage."}
        </span>
      </div>
      {outputs.proof && outputs.proof.problems.length > 0 && <span className="error-text">{outputs.proof.problems.join('; ')}</span>}
      {outputs.checks && outputs.checks.parsed.problems.length > 0 && <span className="error-text">checks.md: {outputs.checks.parsed.problems.join('; ')}</span>}
      <ProofCards ticketId={ticketId} checks={outputs.checks?.parsed ?? null} proof={proof} />
      {outputs.checks && outputs.checks.parsed.notChecked.length > 0 && (
        <section className="panel" aria-label="Not checked">
          <span className="label">Not checked</span>
          {outputs.checks.parsed.notChecked.map((item) => (
            <span key={item.id} style={{ fontSize: 14 }}>
              <span className="mono">{item.id}</span> · {item.reason}
            </span>
          ))}
        </section>
      )}
    </div>
  )
}

function DiffTab({ ticketId, thread }: { ticketId: number; thread: string | null }): ReactElement {
  const [diffs, setDiffs] = useState<RepoDiff[]>()
  const [error, setError] = useState<string | null>(null)
  const threads = useThreads(ticketSubject(ticketId))
  const [openFile, setOpenFile] = useState<{ repo: string; path: string; at: number } | null>(null)
  useEffect(() => {
    window.eregion.getTicketDiff(ticketId).then(setDiffs, (caught: Error) => setError(caught.message))
  }, [ticketId])
  if (error) return <span className="error-text">{error}</span>
  if (!diffs) return <span className="muted">Loading…</span>
  if (diffs.length === 0) return <span className="muted">No repo is marked as changing yet.</span>
  // The PRs' threads show once the ticket has GitHub PRs.
  const hasPrs = threads.byRepo.size > 0
  return (
    <DiffView
      subject={ticketSubject(ticketId)}
      repos={diffs}
      threads={hasPrs ? threads : undefined}
      aside={hasPrs ? <ConversationPanel model={threads} showDescription={false} onOpenThread={(repo, path) => setOpenFile({ repo, path, at: Date.now() })} /> : undefined}
      asideLabel="PR conversation"
      openFile={openFile}
      openThread={thread}
    />
  )
}

/**
 * A ticket's PR feedback: a banner when GitHub says a PR conflicts with its base, with Resolve merge conflicts,
 * and Send back with PR comments, which opens the comment picker.
 */
function PrFeedback({ ticket, prs, canSendBack, picking, onPicking }: { ticket: Ticket; prs: PullRequest[]; canSendBack: boolean; picking: string[] | null; onPicking(value: string[] | null): void }): ReactElement | null {
  const resolve = useAction(() => window.eregion.resolveConflicts(ticket.id))
  const open = prs.filter((pr) => pr.state === 'open')
  const conflicting = open.filter((pr) => pr.mergeable === 'conflicting')
  if (open.length === 0) return null
  return (
    <>
      {conflicting.length > 0 && (
        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 14px', borderRadius: 10, background: 'var(--amber-100)', color: 'var(--amber-800)' }}>
          <span>
            {conflicting.map((pr) => `${pr.repo} #${pr.number} has merge conflicts with ${pr.base}`).join('. ')}. Build can merge {conflicting.length === 1 ? conflicting[0].base : 'the base'} in and resolve them; nothing is rebased or force-pushed.
          </span>
          <button type="button" className="er-btn er-btn-sm" onClick={() => void resolve.run()} disabled={!canSendBack || resolve.pending} title={canSendBack ? undefined : 'Available once the ticket is in a stage you can send back from'}>
            {resolve.pending ? 'Sending to Build…' : 'Resolve merge conflicts'}
          </button>
          {resolve.error && <span className="error-text">{resolve.error}</span>}
        </div>
      )}
      {canSendBack && picking === null && (
        <div>
          <button type="button" className="er-btn er-btn-sm" onClick={() => onPicking([])}>
            Send back with PR comments
          </button>
        </div>
      )}
      {picking !== null && <CommentPicker ticketId={ticket.id} preselect={picking.length > 0 ? picking : undefined} onDone={() => onPicking(null)} onCancel={() => onPicking(null)} />}
    </>
  )
}

function LogTab({ detail, crew }: { detail: TicketDetail; crew: CrewMember[] }): ReactElement {
  const connectors = useConnectors()
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <section className="panel" aria-label="Runs">
        <h2 style={{ fontSize: 16 }}>Runs</h2>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: 'var(--ink-600)' }}>
              <th>Run</th>
              <th>Model</th>
              <th>Started</th>
              <th>Result</th>
              <th style={{ textAlign: 'right' }}>Tokens</th>
              <th style={{ textAlign: 'right' }}>Cost</th>
            </tr>
          </thead>
          <tbody>
            {detail.runs.map((run) => (
              <tr key={run.id} style={{ borderTop: '1px solid var(--divider-100)' }}>
                <td style={{ padding: '6px 4px' }}>{runLabel(run, detail.stages, crew)}</td>
                <td className="mono">{run.model}</td>
                <td>{run.startedAt}</td>
                <td title={run.endNote ?? undefined}>{runOutcome(run)}</td>
                <td className="mono" style={{ textAlign: 'right' }}>
                  {run.tokensIn !== null ? `${(((run.tokensIn ?? 0) + (run.tokensOut ?? 0) + (run.tokensCached ?? 0)) / 1000).toFixed(0)}k` : ''}
                </td>
                <td className="mono" style={{ textAlign: 'right' }}>
                  {run.costUsd !== null ? `${run.costUsd.toFixed(2)}` : noCostLabel(connectors.find((item) => item.id === run.adapter))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="panel" aria-label="Log">
        <h2 style={{ fontSize: 16 }}>Log</h2>
        <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12.5 }}>
          {detail.log.map((entry) => `${entry.ts}  ${entry.kind.padEnd(12)} ${entry.message}`).join('\n') || 'Nothing logged yet.'}
        </pre>
      </section>
    </div>
  )
}

export function TicketScreen({ projectId, ticketId, tab, thread = null }: { projectId: number; ticketId: number; tab: TicketTab; thread?: string | null }): ReactElement {
  const { detail, outputs, error } = useTicket(ticketId)
  const crew = useCrew()
  // What the Conversation tab shows: a run you picked, the current stage's own screen, or (null) wherever the ticket is.
  const [selected, setSelected] = useState<number | 'stage' | null>(null)
  const start = useAction(() => window.eregion.startTicket(ticketId))
  const stopRun = useAction(() => window.eregion.stopTicketRun(ticketId))
  const pause = useAction(() => window.eregion.pauseTicket(ticketId))
  const resume = useAction(() => window.eregion.resumeTicket(ticketId))
  const restart = useAction(() => window.eregion.retryTicket(ticketId))
  const discard = useAction(async () => {
    if (window.confirm('Move this ticket back to the Backlog? Its environment is torn down; its branch is kept.')) await window.eregion.discardTicket(ticketId)
  })
  const toForge = useAction(async () => {
    const chat = await window.eregion.sendTicketToForge(ticketId, runId)
    navigate({ name: 'forge', projectId: chat.projectId, chatId: chat.id })
  })
  const reset = useAction(async () => {
    if (window.confirm('Reset this ticket to Plan? Every run since the plan was approved is removed from the ticket (Costs still counts them), the code they wrote and the ticket branch are deleted, and the plan waits for your approval again.')) await window.eregion.resetToPlan(ticketId)
  })
  const ticket = detail?.card.ticket
  const lastRun = detail?.runs.at(-1)
  // The current stage has a screen of its own while nothing runs: Watch CI (its fix runs listed beside it), and a
  // stage whose environment is still being set up.
  const stageHasOwnScreen = Boolean(ticket && opensOnStage(ticket, detail?.stages.find((item) => item.id === ticket.stage)?.kind, lastRun?.stage))
  const onStage = selected === 'stage' || (selected === null && stageHasOwnScreen)
  // A finished ticket opens on its summary; its runs stay one click away.
  const runId = onStage ? null : typeof selected === 'number' ? selected : (ticket?.currentRunId ?? (ticket?.stage === 'done' ? null : (lastRun?.id ?? null)))
  const view = useRun(runId)
  const prs = usePrs(ticketId)
  // Opening the card asks GitHub about its PRs again (merge state, and replies on comments Build has dealt with).
  const hasPrs = prs.length > 0
  useEffect(() => {
    if (hasPrs) void window.eregion.refreshPrs(ticketId).catch(() => undefined)
  }, [ticketId, hasPrs])
  const [picking, setPicking] = useState<string[] | null>(() => {
    const wanted = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('send')
    return wanted === null ? null : wanted.split(',').filter(Boolean)
  })

  useEffect(() => setSelected(null), [ticket?.currentRunId, ticket?.stage])

  if (error) return <main style={{ padding: 28 }} className="error-text">{error}</main>
  if (!detail || !ticket) return <main style={{ padding: 28 }} className="muted">Loading…</main>

  const stages = detail.stages.filter((stage) => stage.enabled)
  const currentIndex = stages.findIndex((stage) => stage.id === ticket.stage)
  const steps: Step[] = stages.map((stage, index) => {
    const member = crewForStage(stage, crew)
    return {
      label: `${stage.name}${member ? ` · ${member.name}` : ''}`,
      // A ticket closed in Plan as no change needed went through Plan only.
      state: (ticket.stage === 'done' && (ticket.outcome === null || stage.kind === 'plan')) || (currentIndex >= 0 && index < currentIndex) ? 'done' : index === currentIndex ? 'current' : 'todo'
    }
  })
  const stage = stages[currentIndex]
  const viewedRun = detail.runs.find((run) => run.id === runId)
  const viewedStage = detail.stages.find((item) => item.id === viewedRun?.stage) ?? stage
  const viewedCrew = crew.find((member) => member.id === viewedRun?.crewId) ?? crewForStage(viewedStage, crew)
  // The latest run's conversation carries on once it has ended: the stage itself in Plan and the stages that run
  // from their fields, a read-only talk anywhere else. Earlier runs stay as they ended.
  const canCarryOn = Boolean(viewedRun && viewedRun.id === detail.runs.at(-1)?.id && viewedRun.sessionId && view && view.state !== 'running' && view.state !== 'waiting' && ticket.status !== 'running')
  const resumesStage = Boolean(stage && viewedRun?.stage === stage.id && (stage.kind === 'plan' || isGenericStage(stage)))
  const carryOnHint = resumesStage ? `Enter carries on ${viewedCrew?.name ?? 'the agent'}'s conversation in ${stage?.name}` : `Enter asks ${viewedCrew?.name ?? 'the agent'} about this work (read-only)`
  const nextStage = currentIndex >= 0 ? (stages[currentIndex + 1] ?? null) : null
  const builder = crewForStage(nextStage ?? undefined, crew)
  // The stage's own list of steps is pinned under its conversation, while you're looking at that stage's latest run.
  const stepsShown = Boolean(outputs?.progress && stage && viewedRun && viewedRun.stage === stage.id && viewedRun.id === detail.runs.at(-1)?.id)
  // The current stage's own panels (its decision, its PRs, its checks) show only while you're looking at that stage,
  // not while you look back at an earlier run.
  const viewingCurrent = onStage || (Boolean(stage) && viewedRun?.stage === stage?.id && viewedRun?.id === lastRun?.id)
  const stageCrew = crewForStage(stage, crew)
  // Before a stage's agent starts, its screen is the environment being set up for it.
  const envPhase = detail.environment?.phase
  const settingUp = onStage && stage?.workspace === 'ticket-worktrees' && stage.kind !== 'ci' && (stage.kind !== 'interactive-review' || envPhase === 'setting-up' || envPhase === 'failed') && (ticket.status === 'running' || envPhase === 'setting-up' || envPhase === 'failed')
  // Interactive review's own screen, and a CI fix held for its walkthrough.
  const walking = onStage && (stage?.kind === 'interactive-review' || ticket.waitingFor === 'walkthrough' || (stage?.kind === 'ci' && ticket.status === 'running' && ticket.currentRunId === null))
  const session = (extras: { footer?: ReactNode; prefill?: { text: string; at: number } } = {}): ReactNode =>
    (ticket.stage !== 'done' || runId !== null) && (
      <>
        <SessionPanel
          footer={extras.footer}
          dock={stepsShown && outputs?.progress && stage ? <RunSteps docked progress={outputs.progress} stageName={stage.name} crewName={viewedCrew?.name ?? 'The agent'} running={ticket.status === 'running'} /> : undefined}
          prefill={extras.prefill}
          crew={viewedCrew}
          view={view}
          onSend={canCarryOn ? (text, dictated) => window.eregion.continueTicketConversation(ticketId, text, dictated) : undefined}
          sendHint={carryOnHint}
          stageLabel={`${viewedStage?.name ?? 'Stage'} · ${ticket.key}`}
          placeholder={<span>Nothing has run yet.</span>}
        />
      </>
    )
  const tabs: { id: TicketTab; label: string }[] = [
    { id: 'conversation', label: 'Conversation' },
    // Proof shows once the ticket has checks to prove.
    ...(outputs?.checks || outputs?.proof ? [{ id: 'proof' as const, label: 'Proof' }] : []),
    { id: 'outputs', label: 'Outputs' },
    { id: 'diff', label: 'Diff' },
    { id: 'git', label: 'Git' },
    { id: 'log', label: 'Raw log' }
  ]

  return (
    <main style={{ flex: 1, minWidth: 0, padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <a href={href({ name: 'board', projectId })} style={{ fontSize: 13, fontWeight: 600, textDecoration: 'none' }}>
        ← Board
      </a>
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <span className="mono muted" style={{ fontSize: 14 }}>
          {ticket.key}
        </span>
        <h1 style={{ fontSize: 26 }}>{ticket.title}</h1>
        {detail.card.pill && <StatusPill status={detail.card.pill.status}>{detail.card.pill.label}</StatusPill>}
        <div style={{ flex: '1 1 100px' }} />
        {ticket.url && (
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void window.eregion.openExternal(ticket.url as string)}>
            Open in {SOURCE_NAMES[ticket.linear.source ?? 'linear']}
          </button>
        )}
        {ticket.stage !== 'backlog' && (
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void toForge.run()} disabled={toForge.pending} title="Ask questions about this ticket's work in the Forge, with the crew member of the run you're looking at">
            Send to Forge
          </button>
        )}
        {ticket.status === 'running' && ticket.currentRunId !== null && (
          <>
            <button type="button" className="er-btn" onClick={() => void pause.run()} disabled={pause.pending} title="Stops the agent but keeps its conversation, so Resume carries on where it was">
              Pause
            </button>
            <button type="button" className="er-btn" onClick={() => void stopRun.run()} disabled={stopRun.pending} title="Ends the run; Start again begins the stage afresh">
              Stop run
            </button>
          </>
        )}
        {ticket.stage !== 'backlog' && ticket.stage !== 'done' && stages[0]?.kind === 'plan' && ticket.stage !== stages[0].id && prs.length === 0 && (
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void reset.run()} disabled={reset.pending}>
            Reset to Plan
          </button>
        )}
        {ticket.stage !== 'backlog' && ticket.stage !== 'done' && (
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void discard.run()} disabled={discard.pending}>
            Move back to Backlog
          </button>
        )}
      </header>

      {ticket.stage !== 'backlog' && <Stepper steps={steps} />}
      {(stopRun.error || discard.error || reset.error || toForge.error || pause.error) && <span className="error-text">{stopRun.error ?? discard.error ?? reset.error ?? toForge.error ?? pause.error}</span>}

      {ticket.status === 'stopped' && stage && (
        <section className="panel" aria-label="Paused" style={{ border: '2px solid var(--primary-600)' }}>
          <h2 style={{ fontSize: 17 }}>{stage.name} is paused</h2>
          <span className="muted">The agent's conversation and what it wrote are kept, and the environment is still running. Resume carries on where it stopped; starting again begins the stage afresh.</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="er-btn er-btn-primary" onClick={() => void resume.run()} disabled={resume.pending}>
              Resume
            </button>
            <button type="button" className="er-btn" onClick={() => void restart.run()} disabled={restart.pending}>
              Start the stage again
            </button>
          </div>
          {(resume.error || restart.error) && <span className="error-text">{resume.error ?? restart.error}</span>}
        </section>
      )}

      {ticket.stage === 'backlog' && (
        <section className="panel" aria-label="Start">
          <h2 style={{ fontSize: 17 }}>In the Backlog</h2>
          {ticket.description ? <Markdown source={ticket.description} /> : <span className="muted">No description.</span>}
          <div>
            <button type="button" className="er-btn er-btn-primary" onClick={() => void start.run()} disabled={start.pending}>
              Start planning
            </button>
          </div>
          {start.error && <span className="error-text">{start.error}</span>}
        </section>
      )}
      {ticket.stage === 'backlog' && <LinearDetails ticket={ticket} />}
      {ticket.stage === 'done' && <DoneSummary prs={prs} runs={detail.runs} noChange={ticket.outcome === 'no-change'} split={ticket.outcome === 'split'} />}

      <StopBanner ticket={ticket} crew={crewForStage(stage, crew)} />
      <PrFeedback ticket={ticket} prs={prs} canSendBack={Boolean(stage && (stage.kind === 'pr' || stage.kind === 'ci' || ticket.waitingFor === 'manual-review' || ticket.waitingFor === 'approval' || ticket.waitingFor === 'walkthrough'))} picking={picking} onPicking={setPicking} />
      {ticket.waitingFor === 'slot' && (
        <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--aqua-50)', color: 'var(--ink-deep)' }}>
          Waiting for a free slot. This starts by itself when another ticket's environment is torn down, or raise the live cap in the project's Variables.
        </div>
      )}

      {ticket.stage !== 'backlog' && (
        <>
          <div className="er-tabs-row">
            <div role="tablist" className="er-tabs" aria-label="Ticket sections">
              {tabs.map((item) => (
                <a key={item.id} role="tab" aria-selected={item.id === tab} className={`er-tab${item.id === tab ? ' er-tab-selected' : ''}`} href={href({ name: 'ticket', projectId, ticketId, tab: item.id })}>
                  {item.label}
                </a>
              ))}
            </div>
            <EnvironmentLight ticket={ticket} environment={detail.environment} repoNames={ticket.affectedRepos} />
          </div>

          {tab === 'conversation' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {(detail.runs.length + (stageHasOwnScreen ? 1 : 0) > 1 || (ticket.stage === 'done' && detail.runs.length > 0)) && (
                <div role="group" aria-label="Runs" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {detail.runs.map((run, index) => {
                    const label = runLabel(run, detail.stages, crew)
                    // A stage started again keeps its pass number, so repeats get a try count.
                    const tries = detail.runs.slice(0, index).filter((other) => runLabel(other, detail.stages, crew) === label).length
                    return (
                      <button key={run.id} type="button" aria-pressed={run.id === runId} className={`er-btn er-btn-sm${run.id === runId ? ' er-btn-primary' : ''}`} onClick={() => setSelected(run.id)}>
                        {tries > 0 ? `${label} · try ${tries + 1}` : label}
                        {run.result === 'failed' || run.result === 'stopped' ? ` · ${runOutcome(run)}` : ''}
                      </button>
                    )
                  })}
                  {stageHasOwnScreen && stage && (
                    <button type="button" aria-pressed={onStage} className={`er-btn er-btn-sm${onStage ? ' er-btn-primary' : ''}`} onClick={() => setSelected('stage')}>
                      {stage.name}
                      {stageCrew ? ` · ${stageCrew.name}` : ''}
                      {settingUp && envPhase !== 'ready' && envPhase !== 'failed' ? ' · setting up' : ''}
                    </button>
                  )}
                </div>
              )}
              {settingUp && stage ? (
                <EnvironmentSetup stageName={stage.name} crewName={stageCrew?.name ?? 'The agent'} environment={detail.environment} />
              ) : stage?.kind === 'plan' ? (
                <PlanFlow
                  ticket={ticket}
                  outputs={outputs}
                  planner={crewForStage(stage, crew)}
                  builder={builder}
                  nextStage={nextStage}
                  wantsSpec={writesSpec(detail.stages)}
                  wantsChecks={writesChecks(detail.stages)}
                  conversation={session}
                  viewingLatest={runId === (detail.runs.at(-1)?.id ?? null)}
                  onChange={(text, dictated) => window.eregion.continueTicketConversation(ticketId, text, dictated)}
                />
              ) : walking ? (
                <Walkthrough subject={{ ticketId }} crew={crew} />
              ) : onStage ? null : (
                session()
              )}
              {viewingCurrent && stage?.kind === 'pr' && <PrPanel ticket={ticket} prs={prs} descriptions={outputs?.prDescriptions ?? {}} nextStage={nextStage} sendBackTo={sendBackTarget(stages, stage.id) ?? null} />}
              {viewingCurrent && stage?.kind === 'ci' && ticket.waitingFor !== 'walkthrough' && <CiPanel ticket={ticket} prs={prs} stage={stage} sendBackTo={sendBackTarget(stages, stage.id) ?? null} />}
              {viewingCurrent && ticket.waitingFor === 'manual-review' && stage && <ReviewDecision ticket={ticket} outputs={outputs} stage={stage} sendBackTo={sendBackTarget(stages, stage.id) ?? null} nextStage={nextStage} />}
              {viewingCurrent && stage && isGenericStage(stage) && ticket.waitingFor === 'approval' && (
                <button type="button" className="er-btn er-btn-primary" onClick={() => void window.eregion.approveStage(ticketId).then(() => navigate({ name: 'ticket', projectId, ticketId, tab: 'conversation' }))}>
                  Approve {stage.name}
                </button>
              )}
            </div>
          )}
          {tab === 'proof' && <ProofTab ticketId={ticketId} outputs={outputs} hasProveStage={hasProveStage(detail.stages)} />}
          {tab === 'outputs' && <OutputsTab ticketId={ticketId} outputs={outputs} />}
          {tab === 'diff' && <DiffTab ticketId={ticketId} thread={thread} />}
          {tab === 'git' && <GitTab ticketId={ticketId} />}
          {tab === 'log' && <LogTab detail={detail} crew={crew} />}
        </>
      )}
    </main>
  )
}
