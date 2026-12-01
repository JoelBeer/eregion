import { useState, type ReactElement } from 'react'
import { progressCounts, type Progress } from '@shared/progress'
import { skim, useSkim } from '../../skim'

/**
 * The steps the stage's agent says it's taking, from progress.json: what's done, the one it's on, and what's
 * left, with its own summary under them. It updates as the agent works. The current step only spins while the
 * agent is running; once it stops, the list shows where it got to.
 *
 * `docked` is the version pinned to the bottom of the conversation, under what the agent is saying: one line with
 * the step it's on, and the whole list a click away.
 */
export function RunSteps({ progress, stageName, crewName, running, docked = false }: { progress: Progress; stageName: string; crewName: string; running: boolean; docked?: boolean }): ReactElement {
  const skimming = useSkim().on
  const [expanded, setExpanded] = useState(false)
  const { done, total, current } = progressCounts(progress)
  const finished = done === total
  if (docked && !expanded) {
    const index = current ? progress.steps.indexOf(current) : -1
    const line = current ? current.title : finished ? (progress.summary ?? 'Every step is done') : (progress.steps.find((step) => step.status === 'pending')?.title ?? progress.steps[0].title)
    return (
      <section className="er-runsteps er-runsteps-dock" aria-label={`${stageName} steps`}>
        <div className="er-runsteps-dockline">
          <span className="er-runsteps-mark" aria-hidden>
            {finished ? '✓' : current && running ? <span className="er-spinner er-spinner-xs" /> : index >= 0 ? index + 1 : '·'}
          </span>
          <span className="er-runsteps-count">
            {done} of {total}
          </span>
          <span className="er-runsteps-title" title={line}>
            {current ? `Step ${index + 1}: ` : ''}
            {skimming ? skim(line) : line}
          </span>
          <div className="er-runsteps-bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={`${done} of ${total} steps done`}>
            <span style={{ width: `${Math.round((done / total) * 100)}%` }} />
          </div>
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" aria-expanded={false} onClick={() => setExpanded(true)}>
            All steps
          </button>
        </div>
      </section>
    )
  }
  return (
    <section className={docked ? 'er-runsteps er-runsteps-dock' : 'panel er-runsteps'} aria-label={`${stageName} steps`}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 16 }}>{stageName} steps</h2>
        <span className="muted" style={{ fontSize: 13 }}>
          {done} of {total} done
          {current && running ? ` · ${crewName} is on step ${progress.steps.indexOf(current) + 1}` : ''}
          {!running && !finished ? ` · ${crewName} has stopped` : ''}
        </span>
        <div className="er-runsteps-bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={`${done} of ${total} steps done`}>
          <span style={{ width: `${Math.round((done / total) * 100)}%` }} />
        </div>
        {docked && (
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" aria-expanded onClick={() => setExpanded(false)}>
            Just the current step
          </button>
        )}
      </div>
      <ol className="er-runsteps-list">
        {progress.steps.map((step, index) => {
          const active = step.status === 'in_progress'
          return (
            <li key={`${index}-${step.title}`} className={step.status} aria-current={active ? 'step' : undefined}>
              <span className="er-runsteps-mark" aria-hidden>
                {step.status === 'done' ? '✓' : active && running ? <span className="er-spinner er-spinner-xs" /> : active ? '●' : index + 1}
              </span>
              <span className="er-runsteps-title">{skimming && !active ? skim(step.title) : step.title}</span>
              <span className="er-runsteps-state">{step.status === 'done' ? 'Done' : active ? (running ? 'In progress' : 'Stopped here') : 'To do'}</span>
            </li>
          )
        })}
      </ol>
      {progress.summary && (
        <div className="er-runsteps-summary">
          <span className="label">{finished ? 'What was done' : 'Where it stands'}</span>
          <span>{skimming ? skim(progress.summary) : progress.summary}</span>
        </div>
      )}
    </section>
  )
}
