import type { ReactElement } from 'react'
import { progressCounts, type Progress } from '@shared/progress'
import { skim, useSkim } from '../../skim'

/**
 * The steps the stage's agent says it's taking, from progress.json: what's done, the one it's on, and what's
 * left, with its own summary under them. It updates as the agent works. The current step only spins while the
 * agent is running; once it stops, the list shows where it got to.
 */
export function RunSteps({ progress, stageName, crewName, running }: { progress: Progress; stageName: string; crewName: string; running: boolean }): ReactElement {
  const skimming = useSkim().on
  const { done, total, current } = progressCounts(progress)
  const finished = done === total
  return (
    <section className="panel er-runsteps" aria-label={`${stageName} steps`}>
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
