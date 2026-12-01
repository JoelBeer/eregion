import { useEffect, useRef, useState, type ReactElement } from 'react'
import { environmentLight, type Environment } from '@shared/environment'
import type { Ticket } from '@shared/tickets'
import { ServiceRows, StepRows } from '../../components/EnvironmentView'
import { StatusPill } from '../../components/ui'
import { useAction, useQuery } from '../../hooks'
import { OpenInEditor } from './panels'

/** Each repo's setup steps, as they run. */
function SetupSteps({ environment }: { environment: Environment }): ReactElement {
  return (
    <>
      {environment.repos
        .filter((repo) => repo.steps.length > 0)
        .map((repo) => (
          <div key={repo.name} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="label">Setting up {repo.name}</span>
            <StepRows steps={repo.steps} />
          </div>
        ))}
    </>
  )
}

/**
 * The start of a stage that works in the ticket's environment: the worktrees, setup steps and services as they
 * come up, shown until the stage's agent starts.
 */
export function EnvironmentSetup({ stageName, crewName, environment }: { stageName: string; crewName: string; environment: Environment | null }): ReactElement {
  const phase = environment?.phase
  const steps = environment?.repos.flatMap((repo) => repo.steps) ?? []
  const done = steps.filter((step) => step.status !== 'running').length
  return (
    <section className="panel" aria-label="Setting up the environment" aria-live="polite">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 17 }}>{phase === 'failed' ? "The environment didn't set up" : phase === 'ready' ? 'The environment is ready' : 'Setting up the environment'}</h2>
        {phase === 'failed' ? <StatusPill status="failed">Setup failed</StatusPill> : phase === 'ready' ? <StatusPill status="passed">Ready</StatusPill> : <StatusPill status="running">Setting up</StatusPill>}
        {steps.length > 0 && phase !== 'ready' && (
          <span className="muted" style={{ fontSize: 13 }}>
            {done} {done === 1 ? 'step' : 'steps'} done
          </span>
        )}
      </div>
      <span className="muted">
        {phase === 'failed'
          ? `${stageName} can't start until setup works. The failed step is below.`
          : phase === 'ready'
            ? `Starting ${crewName} on ${stageName}…`
            : `${stageName} works in this ticket's own copy of the code. ${crewName} starts as soon as it's ready.`}
      </span>
      {!environment && <span className="muted">Creating the worktrees…</span>}
      {environment && <SetupSteps environment={environment} />}
      {environment?.error && <span className="error-text">{environment.error}</span>}
      {environment && environment.services.length > 0 && (
        <>
          <span className="label">Services</span>
          <ServiceRows environment={environment} />
        </>
      )}
    </section>
  )
}

/**
 * The environment's state as a light at the end of the ticket's tabs: green when it's set up and running, amber
 * while it's on its way, red when it's off or failed. Hovering or pressing it opens what's running and the controls.
 */
export function EnvironmentLight({ ticket, environment, repoNames }: { ticket: Ticket; environment: Environment | null; repoNames: string[] }): ReactElement | null {
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const start = useAction(() => window.eregion.startServices(ticket.id))
  const stop = useAction(() => window.eregion.stopServices(ticket.id))
  const update = useAction(() => window.eregion.updateFromBase(ticket.id))
  const project = useQuery(() => window.eregion.getProject(ticket.projectId), [ticket.projectId]).data
  const open = hovered || pinned

  useEffect(() => {
    if (!pinned) return
    const onDown = (event: MouseEvent): void => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setPinned(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setPinned(false)
        setHovered(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [pinned])

  if (ticket.slot === null) return null
  const { light, label } = environmentLight(environment)
  const settingUp = environment?.phase === 'setting-up'
  const running = environment?.services.some((service) => service.state === 'ready' || service.state === 'starting')
  const bases = [...new Set((project?.repos ?? []).map((repo) => repo.defaultBranch))]
  const agentWorking = ticket.status === 'running' && ticket.currentRunId !== null
  return (
    <div ref={wrap} className="er-env" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <button type="button" className="er-env-light" aria-expanded={open} aria-haspopup="dialog" aria-label={`Environment: ${label}`} onClick={() => setPinned(!pinned)}>
        <span className={`er-env-dot ${light}`} aria-hidden />
        Environment
        <span className="muted" style={{ fontWeight: 400 }}>
          {label}
        </span>
      </button>
      {open && (
        <div role="dialog" aria-label="Environment" className="er-env-pop">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className={`er-env-dot ${light}`} aria-hidden />
            <strong>{label}</strong>
            <StatusPill status="neutral">Slot {ticket.slot}</StatusPill>
          </div>
          {environment && (settingUp || environment.phase === 'failed') && <SetupSteps environment={environment} />}
          {environment?.error && <span className="error-text">{environment.error}</span>}
          {environment ? (
            environment.services.length > 0 ? (
              <ServiceRows environment={environment} />
            ) : (
              <span className="muted">This project has no services to run.</span>
            )
          ) : (
            <span className="muted">Services aren't running since Eregion started. Start them to use the app.</span>
          )}
          {environment && Object.keys(environment.values).length > 0 && (
            <span className="mono muted" style={{ fontSize: 12.5 }}>
              {Object.entries(environment.values)
                .map(([name, value]) => `${name} = ${value}`)
                .join(' · ')}
            </span>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {running ? (
              <button type="button" className="er-btn er-btn-sm" onClick={() => void stop.run()} disabled={stop.pending}>
                Stop services
              </button>
            ) : (
              <button type="button" className="er-btn er-btn-sm" onClick={() => void start.run()} disabled={start.pending || settingUp}>
                Start services
              </button>
            )}
            <button
              type="button"
              className="er-btn er-btn-sm er-btn-ghost"
              title="Merge the latest base branch into this ticket's branch, then run setup and start the services again"
              onClick={() => void update.run()}
              disabled={update.pending || agentWorking || settingUp}
            >
              {update.pending ? 'Updating…' : `Update from ${bases.length === 1 ? bases[0] : 'base branches'}`}
            </button>
          </div>
          <OpenInEditor ticketId={ticket.id} repos={repoNames} />
          {(start.error || stop.error || update.error) && <span className="error-text">{start.error ?? stop.error ?? update.error}</span>}
        </div>
      )}
    </div>
  )
}
