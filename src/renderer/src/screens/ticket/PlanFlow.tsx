import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { StageConfig } from '@shared/pipeline'
import type { CrewMember } from '@shared/runs'
import { docSections, type DocSection } from '@shared/skim'
import type { ParsedSlices } from '@shared/slices'
import type { TicketOutputs } from '@shared/ticketDetail'
import type { Ticket } from '@shared/tickets'
import { DictatedInput } from '../../components/DictatedInput'
import { Markdown } from '../../components/Markdown'
import { Chip } from '../../components/ui'
import { useAction } from '../../hooks'
import { QuestionCards } from './QuestionCards'

type StepId = 'questions' | 'plan' | 'spec' | 'checks' | 'accept'

/**
 * The planner's proposed split of a large feature into sub-issues. Splitting creates them in Linear under this
 * issue, each with its part of the plan, and imports them; nothing is created until you choose it.
 */
function SplitProposal({ ticketId, slices, plannerName, waiting }: { ticketId: number; slices: ParsedSlices; plannerName: string; waiting: boolean }): ReactElement {
  const split = useAction(() => window.eregion.splitPlan(ticketId))
  return (
    <section className="panel" aria-label="Split into sub-issues" style={{ border: slices.recommended ? '2px solid var(--primary-600)' : '1px solid var(--border-300)', gap: 14 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 17 }}>Split into {slices.slices.length} sub-issues</h2>
        {slices.recommended && <Chip tone="info">{plannerName} recommends this</Chip>}
      </div>
      <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
        {slices.slices.map((slice, index) => (
          <li key={index}>
            <details>
              <summary>
                <span style={{ fontWeight: 500 }}>{slice.title || 'No title'}</span>
                {slice.description && <span className="muted"> · {slice.description}</span>}
              </summary>
              <div className="er-plan-read" style={{ paddingTop: 8 }}>
                <Markdown source={slice.plan || 'No plan for this slice.'} />
              </div>
            </details>
          </li>
        ))}
      </ol>
      {slices.problems.length > 0 ? (
        <ul className="error-text" style={{ margin: 0, paddingLeft: 18 }}>
          {slices.problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : (
        <span className="muted" style={{ fontSize: 13 }}>
          Splitting creates each slice in Linear as a sub-issue of this one, assigned to you, with its part of the plan. They come into the Backlog under this issue, and this ticket moves to Done. Or accept the plan below to build it as one ticket.
        </span>
      )}
      <div>
        <button type="button" className={slices.recommended ? 'er-btn er-btn-primary' : 'er-btn'} disabled={!waiting || slices.problems.length > 0 || split.pending} onClick={() => void split.run()}>
          {split.pending ? 'Creating sub-issues…' : `Split into ${slices.slices.length} sub-issues`}
        </button>
      </div>
      {split.error && <span className="error-text">{split.error}</span>}
    </section>
  )
}

/**
 * Says what needs changing in the section you're reading, typed or dictated. It goes to the planner as a message
 * from you, naming the file and section, and the plan conversation carries on from there.
 */
function ChangeRequest({ file, section, planner, onSend, onCancel }: { file: string; section: string; planner: string; onSend: (text: string, dictated: boolean) => Promise<void>; onCancel: () => void }): ReactElement {
  return (
    <div style={{ borderTop: '1px solid var(--border-200, #d5dce6)', paddingTop: 14 }}>
      <DictatedInput
        id="plan-change"
        label={`What needs changing in ${section}?`}
        sendLabel={`Send to ${planner}`}
        hint={`${planner} gets it as a message from you and updates ${file}. Then you review it again.`}
        onSend={(text, dictated) => onSend(`About "${section}" in ${file}: ${text}`, dictated)}
        onCancel={onCancel}
      />
    </div>
  )
}

/** One file (plan.md or spec.md), read one section at a time: where you are, the section, then Back and Next. */
function DocReview({
  file,
  sections,
  planner,
  back,
  next,
  onChange
}: {
  file: string
  sections: DocSection[]
  planner: string
  back: { label: string; go: () => void }
  next: { label: string; go: () => void }
  onChange: (text: string, dictated: boolean) => Promise<void>
}): ReactElement {
  const [at, setAt] = useState(0)
  const [seen, setSeen] = useState<Set<string>>(new Set())
  const [changing, setChanging] = useState(false)
  // The file can change while it's open (the planner is still writing), so never point past its end.
  const index = Math.min(at, Math.max(0, sections.length - 1))
  const section = sections[index]
  const top = useRef<HTMLElement>(null)

  const go = (target: number): void => {
    if (section) setSeen((current) => new Set(current).add(section.title))
    setChanging(false)
    setAt(target)
    top.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  if (!section) {
    return (
      <section className="panel" aria-label={`Review ${file}`}>
        <h2 className="mono" style={{ fontSize: 15 }}>
          {file}
        </h2>
        <span className="muted">Nothing is written in {file} yet.</span>
      </section>
    )
  }
  const first = index === 0
  const last = index === sections.length - 1
  return (
    <section ref={top} className="panel" aria-label={`Review ${file}`} style={{ gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 className="mono" style={{ fontSize: 15 }}>
          {file}
        </h2>
        <span className="muted" style={{ fontSize: 13 }}>
          Section {index + 1} of {sections.length}
        </span>
      </div>
      <nav className="er-plan-dots" aria-label={`Sections of ${file}`}>
        {sections.map((item, position) => (
          <button key={item.title} type="button" aria-current={position === index} className={seen.has(item.title) ? 'seen' : undefined} onClick={() => go(position)}>
            {item.title}
          </button>
        ))}
      </nav>
      <div className="er-plan-read" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 21, margin: 0 }}>{section.title}</h3>
        <Markdown source={section.markdown} />
      </div>
      {changing ? (
        <ChangeRequest file={file} section={section.title} planner={planner} onSend={onChange} onCancel={() => setChanging(false)} />
      ) : (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="er-btn" onClick={() => (first ? back.go() : go(index - 1))}>
            ← {first ? back.label : sections[index - 1].title}
          </button>
          <button type="button" className="er-btn er-btn-primary" onClick={() => (last ? (setSeen((current) => new Set(current).add(section.title)), next.go()) : go(index + 1))}>
            {last ? next.label : `Next: ${sections[index + 1].title}`} →
          </button>
          <div style={{ flex: 1 }} />
          <button type="button" className="er-btn er-btn-ghost" onClick={() => setChanging(true)}>
            Something needs changing
          </button>
        </div>
      )}
    </section>
  )
}

/**
 * The Plan stage as steps, one on screen at a time: answer the planner's questions (cards at the end of the
 * conversation), review plan.md a section at a time, review spec.md the same way when the pipeline writes one, then
 * accept and start the next stage. A plan with every repo marked "none" ends differently: there's no spec to
 * review, and the last step closes the ticket as no change needed.
 * The rules are the engine's: nothing can be accepted until every question is answered and the files are valid.
 */
export function PlanFlow({
  ticket,
  outputs,
  planner,
  builder,
  nextStage,
  wantsSpec,
  wantsChecks,
  conversation,
  viewingLatest,
  onChange
}: {
  ticket: Ticket
  outputs: TicketOutputs | undefined
  planner: CrewMember | undefined
  builder: CrewMember | undefined
  nextStage: StageConfig | null
  /** The pipeline's Plan stage writes spec.md too. */
  wantsSpec: boolean
  /** The pipeline proves its work, so Plan writes checks.md too. */
  wantsChecks: boolean
  /** The plan conversation, shown on the questions step, with the question cards at its end. */
  conversation: (extras: { footer?: ReactNode; prefill?: { text: string; at: number } }) => ReactNode
  /** The conversation on screen is the latest run's, so the cards belong at its end. */
  viewingLatest: boolean
  /** Sends what needs changing to the planner, carrying on the plan conversation. */
  onChange: (text: string, dictated: boolean) => Promise<void>
}): ReactElement {
  const approve = useAction(() => window.eregion.approvePlan(ticket.id))
  const close = useAction(() => window.eregion.closeNoChange(ticket.id))
  const [chosen, setChosen] = useState<StepId | null>(null)
  const [prefill, setPrefill] = useState<{ text: string; at: number }>()
  const plan = outputs?.plan ?? null
  const spec = outputs?.spec ?? null
  const running = ticket.status === 'running'
  const open = plan?.parsed.questions.filter((question) => !question.answered).length ?? 0
  // Every repo marked "none": nothing to build, so there's no behaviour to specify and the last step closes the ticket.
  const noChange = plan?.parsed.noChange ?? false
  const hasSpecStep = !noChange && (wantsSpec || spec !== null)
  const checks = outputs?.checks ?? null
  // Nothing to build means nothing to prove.
  const hasChecksStep = !noChange && (wantsChecks || checks !== null)
  const plannerName = planner?.name ?? 'the planner'
  const cards = outputs?.questions ?? null
  const planQuestions = plan?.parsed.questions ?? []

  // A new run (the planner answering you, or rewriting the plan) puts you back with the conversation.
  useEffect(() => {
    if (running) setChosen(null)
  }, [running, ticket.id])

  const fallback: StepId = !plan || open > 0 ? 'questions' : 'plan'
  let current: StepId = running || !plan ? 'questions' : (chosen ?? fallback)
  if (current === 'spec' && (!spec || !hasSpecStep)) current = hasSpecStep ? 'plan' : 'accept'
  if (current === 'checks' && (!checks || !hasChecksStep)) current = hasChecksStep ? 'plan' : 'accept'

  const canRead = Boolean(plan) && !running
  const acceptLabel = noChange ? 'Close, no change needed' : `Accept${nextStage ? ` and start ${nextStage.name}` : ''}`
  const steps: { id: StepId; label: string; enabled: boolean; why?: string }[] = [
    { id: 'questions', label: open > 0 ? `Answer questions · ${open} open` : 'Answer questions', enabled: true },
    { id: 'plan', label: 'Review the plan', enabled: canRead, why: running ? `${plannerName} is still working` : "plan.md isn't written yet" },
    ...(hasSpecStep ? [{ id: 'spec' as const, label: 'Review the spec', enabled: canRead && spec !== null, why: running ? `${plannerName} is still working` : "spec.md isn't written yet" }] : []),
    ...(hasChecksStep ? [{ id: 'checks' as const, label: 'Review the checks', enabled: canRead && checks !== null, why: running ? `${plannerName} is still working` : "checks.md isn't written yet" }] : []),
    { id: 'accept', label: acceptLabel, enabled: canRead, why: running ? `${plannerName} is still working` : "plan.md isn't written yet" }
  ]
  const position = steps.findIndex((step) => step.id === current)
  const planSections = plan ? docSections(plan.markdown) : []
  const specSections = spec ? docSections(spec.markdown) : []
  const checkSections = checks ? docSections(checks.markdown) : []
  const afterSpec: StepId = hasChecksStep && checks ? 'checks' : 'accept'
  const afterPlan: StepId = hasSpecStep && spec ? 'spec' : afterSpec
  const waiting = ticket.status === 'needs_you' && (ticket.waitingFor === 'approval' || ticket.waitingFor === 'answers')
  const changing = plan?.parsed.repos.filter((repo) => repo.changes).map((repo) => repo.name) ?? []
  const nextLabel = `Next: ${noChange ? 'close, no change needed' : acceptLabel.toLowerCase()}`

  // What to do once the questions are done, at the end of the conversation: read the plan (or why nothing's needed).
  const nextStep = canRead ? (
    <div className="er-qnext">
      <span>{noChange ? `${plannerName} found nothing that needs changing.` : 'Every question is answered.'}</span>
      <button type="button" className="er-btn er-btn-primary er-btn-sm" onClick={() => setChosen('plan')}>
        {noChange ? 'Next: read why →' : 'Next: review the plan →'}
      </button>
    </div>
  ) : null

  const change = async (text: string, dictated: boolean): Promise<void> => {
    await onChange(text, dictated)
    setChosen('questions')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ol className="er-steps er-plan-steps" aria-label="Plan steps">
        {steps.map((step, index) => {
          const state = index < position ? 'done' : index === position ? 'current' : 'todo'
          return (
            <li key={step.id} style={{ listStyle: 'none' }}>
              <button type="button" className={`er-step er-step-${state}`} aria-current={state === 'current' ? 'step' : undefined} disabled={!step.enabled} title={step.enabled ? undefined : step.why} onClick={() => setChosen(step.id)}>
                {/* A step you've moved past is ticked, except questions that are still open. */}
                {(state === 'done' && !(step.id === 'questions' && open > 0) ? '✓ ' : `${index + 1} · `) + step.label}
              </button>
            </li>
          )
        })}
      </ol>

      {current === 'questions' && (
        <>
          {conversation({
            prefill,
            footer: viewingLatest && !running ? (
              cards ? (
                <QuestionCards ticketId={ticket.id} cards={cards} planQuestions={planQuestions} planner={plannerName} onDiscuss={(text) => setPrefill({ text, at: Date.now() })} done={nextStep} />
              ) : (
                <>
                  {plan && open > 0 && (
                    <div className="er-qcard" aria-label="Open questions">
                      <span className="label">Open questions in the plan</span>
                      <Markdown source={plan.parsed.questions.map((question) => `- [${question.answered ? 'x' : ' '}] ${question.text}`).join('\n')} />
                      <span className="muted" style={{ fontSize: 13 }}>
                        Answer in the message box. {plannerName} ticks each one off in the plan.
                      </span>
                    </div>
                  )}
                  {open === 0 && nextStep}
                </>
              )
            ) : undefined
          })}
        </>
      )}

      {current === 'plan' && (
        <DocReview
          key="plan"
          file="plan.md"
          sections={planSections}
          planner={plannerName}
          back={{ label: 'Questions', go: () => setChosen('questions') }}
          next={{ label: afterPlan === 'spec' ? 'Next: review the spec' : afterPlan === 'checks' ? 'Next: review the checks' : nextLabel, go: () => setChosen(afterPlan) }}
          onChange={change}
        />
      )}

      {current === 'spec' && (
        <DocReview key="spec" file="spec.md" sections={specSections} planner={plannerName} back={{ label: 'The plan', go: () => setChosen('plan') }} next={{ label: afterSpec === 'checks' ? 'Next: review the checks' : nextLabel, go: () => setChosen(afterSpec) }} onChange={change} />
      )}

      {current === 'checks' && (
        <DocReview
          key="checks"
          file="checks.md"
          sections={checkSections}
          planner={plannerName}
          back={{ label: hasSpecStep && spec ? 'The spec' : 'The plan', go: () => setChosen(hasSpecStep && spec ? 'spec' : 'plan') }}
          next={{ label: nextLabel, go: () => setChosen('accept') }}
          onChange={change}
        />
      )}

      {current === 'accept' && plan && noChange && (
        <section className="panel" aria-label="Close, no change needed" style={{ border: '2px solid var(--primary-600)', gap: 14 }}>
          <h2 style={{ fontSize: 17 }}>Close, no change needed</h2>
          <div className="er-plan-read" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span className="label">What {plannerName} found</span>
            <Markdown source={[plan.parsed.summary, plan.parsed.decisions.map((decision) => `- ${decision}`).join('\n')].filter(Boolean).join('\n\n') || 'Nothing is written under Decided while planning yet.'} />
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {plan.parsed.repos.map((repo) => (
              <Chip key={repo.name} tone="neutral">
                {repo.name} · none
              </Chip>
            ))}
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setChosen('plan')}>
              Review again
            </button>
          </div>
          {plan.noChangeBlockers.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label">Before you can close it</span>
              <ul className="error-text" style={{ margin: 0, paddingLeft: 18 }}>
                {plan.noChangeBlockers.map((blocker) => (
                  <li key={blocker}>{blocker}</li>
                ))}
              </ul>
            </div>
          ) : (
            <span className="muted" style={{ fontSize: 13 }}>
              Closing posts these findings to the tracker as a comment, sets the issue to this project's status for no change needed, and moves the ticket to Done. Nothing is built, and no worktree or slot is used.
            </span>
          )}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="er-btn er-btn-primary" disabled={!waiting || plan.noChangeBlockers.length > 0 || close.pending} onClick={() => void close.run()}>
              {close.pending ? 'Closing…' : 'Close ticket, no change needed'}
            </button>
            <span className="muted" style={{ fontSize: 13 }}>
              Think it does need work? Use Something needs changing on the plan to ask {plannerName} for one.
            </span>
          </div>
          {close.error && <span className="error-text">{close.error}</span>}
        </section>
      )}

      {current === 'accept' && plan && !noChange && outputs?.slices && <SplitProposal ticketId={ticket.id} slices={outputs.slices} plannerName={plannerName} waiting={waiting && plan.blockers.length === 0} />}

      {current === 'accept' && plan && !noChange && (
        <section className="panel" aria-label="Accept" style={{ border: outputs?.slices?.recommended ? '1px solid var(--border-300)' : '2px solid var(--primary-600)', gap: 14 }}>
          <h2 style={{ fontSize: 17 }}>Accept the plan{spec && checks ? ', spec and checks' : spec ? ' and spec' : checks ? ' and checks' : ''}</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="mono" style={{ fontWeight: 500 }}>
                plan.md
              </span>
              <span>
                {plan.parsed.steps.length} {plan.parsed.steps.length === 1 ? 'step' : 'steps'} · {plan.parsed.doneWhen.length} done-when {plan.parsed.doneWhen.length === 1 ? 'check' : 'checks'}
              </span>
              {plan.parsed.repos.map((repo) => (
                <Chip key={repo.name} tone={repo.changes ? 'teal' : 'neutral'}>
                  {repo.name} · {repo.changes ? 'changes' : 'none'}
                </Chip>
              ))}
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setChosen('plan')}>
                Review again
              </button>
            </div>
            {spec && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="mono" style={{ fontWeight: 500 }}>
                  spec.md
                </span>
                <span>
                  {spec.parsed.behaviours.length} {spec.parsed.behaviours.length === 1 ? 'behaviour' : 'behaviours'} Review checks one by one
                </span>
                <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setChosen('spec')}>
                  Review again
                </button>
              </div>
            )}
            {checks && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="mono" style={{ fontWeight: 500 }}>
                  checks.md
                </span>
                <span>
                  {checks.parsed.checks.filter((check) => check.kind === 'api').length} API and {checks.parsed.checks.filter((check) => check.kind === 'ui').length} UI {checks.parsed.checks.length === 1 ? 'check' : 'checks'} Prove runs after Build
                </span>
                <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setChosen('checks')}>
                  Review again
                </button>
              </div>
            )}
          </div>
          {plan.blockers.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label">Before you can accept</span>
              <ul className="error-text" style={{ margin: 0, paddingLeft: 18 }}>
                {plan.blockers.map((blocker) => (
                  <li key={blocker}>{blocker}</li>
                ))}
              </ul>
            </div>
          ) : (
            nextStage && (
              <span className="muted" style={{ fontSize: 13 }}>
                Approving hands this ticket to {builder?.name ?? 'the builder'} for {nextStage.name}, creates worktrees for {changing.join(' and ')} and runs setup.
              </span>
            )
          )}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="er-btn er-btn-primary" disabled={!waiting || plan.blockers.length > 0 || approve.pending} onClick={() => void approve.run()}>
              {`Approve plan${spec ? ' and spec' : ''}${nextStage ? ` and start ${nextStage.name}` : ''}`}
            </button>
            {open > 0 && (
              <button type="button" className="er-btn" onClick={() => setChosen('questions')}>
                Answer the open {open === 1 ? 'question' : 'questions'}
              </button>
            )}
          </div>
          {approve.error && <span className="error-text">{approve.error}</span>}
        </section>
      )}
    </div>
  )
}
