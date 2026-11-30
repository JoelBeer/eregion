import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import type { StageConfig } from '@shared/pipeline'
import type { CrewMember } from '@shared/runs'
import { docSections, type DocSection } from '@shared/skim'
import type { TicketOutputs } from '@shared/ticketDetail'
import type { Ticket } from '@shared/tickets'
import { HOLD_TO_TALK } from '@shared/voice'
import { NavIcon } from '../../components/icons'
import { Markdown } from '../../components/Markdown'
import { Chip } from '../../components/ui'
import { errorMessage, useAction } from '../../hooks'
import { SkimToggle } from '../../skim'
import { DictationStatus, useDictation, useVoice } from '../../voice/voice'

type StepId = 'questions' | 'plan' | 'spec' | 'accept'

/**
 * Says what needs changing in the section you're reading, typed or dictated. It goes to the planner as a message
 * from you, naming the file and section, and the plan conversation carries on from there.
 */
function ChangeRequest({ file, section, planner, onSend, onCancel }: { file: string; section: string; planner: string; onSend: (text: string, dictated: boolean) => Promise<void>; onCancel: () => void }): ReactElement {
  const [draft, setDraft] = useState('')
  const [dictated, setDictated] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const voice = useVoice()
  const box = useRef<HTMLTextAreaElement>(null)
  const dictation = useDictation((text) => {
    setDraft((current) => (current.trim() ? `${current.trimEnd()} ${text}` : text))
    setDictated(true)
  })
  useEffect(() => box.current?.focus(), [])

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (!text) return
    setSending(true)
    setError(null)
    try {
      await onSend(`About "${section}" in ${file}: ${text}`, dictated)
    } catch (caught) {
      setError(errorMessage(caught))
      setSending(false)
    }
  }

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === ' ' && event.ctrlKey) {
      event.preventDefault()
      if (!event.repeat && voice.usable) void dictation.start(true)
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void send()
    } else if (event.key === 'Escape') onCancel()
  }

  const listening = dictation.state === 'listening'
  const transcribing = dictation.state === 'transcribing'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border-200, #d5dce6)', paddingTop: 14 }}>
      <label className="label" htmlFor="plan-change">
        What needs changing in {section}?
      </label>
      <DictationStatus dictation={dictation} finishHint={`Click the mic, or let go of ${HOLD_TO_TALK}, to finish`} />
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        {voice.settings.engine === 'whisper' && (
          <button
            type="button"
            className="er-mic er-mic-plain"
            aria-label={listening ? 'Stop dictating' : 'Dictate'}
            aria-pressed={listening}
            aria-busy={transcribing}
            disabled={sending || !voice.usable || transcribing}
            title={transcribing ? 'Transcribing…' : voice.usable ? `Click to dictate, or hold ${HOLD_TO_TALK} in the box` : voice.modelState === 'checking' ? 'Getting dictation ready…' : 'Download a Whisper model in Settings › Voice to dictate'}
            onClick={() => void (listening ? dictation.stop() : dictation.start())}
            style={listening ? { boxShadow: `0 0 0 ${2 + Math.round(dictation.level * 6)}px var(--aqua-400)` } : undefined}
          >
            {transcribing ? <span className="er-spinner" aria-hidden /> : <NavIcon name="mic" />}
          </button>
        )}
        <textarea
          id="plan-change"
          ref={box}
          className="textarea"
          rows={3}
          style={{ flex: 1 }}
          placeholder="Say it in your own words. Type it, or use the mic."
          value={draft}
          disabled={sending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKey}
          onKeyUp={(event) => {
            if ((event.key === ' ' || event.key === 'Control') && listening) void dictation.stop()
          }}
        />
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="er-btn er-btn-primary" onClick={() => void send()} disabled={!draft.trim() || sending || dictation.state !== 'idle'}>
          {sending ? 'Sending…' : `Send to ${planner}`}
        </button>
        <button type="button" className="er-btn er-btn-ghost" onClick={onCancel} disabled={sending}>
          Cancel
        </button>
        <span className="muted" style={{ fontSize: 13 }}>
          {planner} gets it as a message from you and updates {file}. Then you review it again.
        </span>
      </div>
      {(error || dictation.error) && <span className="error-text">{error ?? dictation.error}</span>}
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
        <div style={{ flex: 1 }} />
        <SkimToggle />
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
 * The Plan stage as steps, one on screen at a time: answer the planner's questions (the conversation), review plan.md
 * a section at a time, review spec.md the same way when the pipeline writes one, then accept and start the next stage.
 * The rules are the engine's: nothing can be accepted until every question is answered and the files are valid.
 */
export function PlanFlow({
  ticket,
  outputs,
  planner,
  builder,
  nextStage,
  wantsSpec,
  conversation,
  onChange
}: {
  ticket: Ticket
  outputs: TicketOutputs | undefined
  planner: CrewMember | undefined
  builder: CrewMember | undefined
  nextStage: StageConfig | null
  /** The pipeline's Plan stage writes spec.md too. */
  wantsSpec: boolean
  /** The plan conversation, shown on the questions step. */
  conversation: ReactNode
  /** Sends what needs changing to the planner, carrying on the plan conversation. */
  onChange: (text: string, dictated: boolean) => Promise<void>
}): ReactElement {
  const approve = useAction(() => window.eregion.approvePlan(ticket.id))
  const [chosen, setChosen] = useState<StepId | null>(null)
  const plan = outputs?.plan ?? null
  const spec = outputs?.spec ?? null
  const running = ticket.status === 'running'
  const open = plan?.parsed.questions.filter((question) => !question.answered).length ?? 0
  const hasSpecStep = wantsSpec || spec !== null
  const plannerName = planner?.name ?? 'the planner'

  // A new run (the planner answering you, or rewriting the plan) puts you back with the conversation.
  useEffect(() => {
    if (running) setChosen(null)
  }, [running, ticket.id])

  const fallback: StepId = !plan || open > 0 ? 'questions' : 'plan'
  let current: StepId = running || !plan ? 'questions' : (chosen ?? fallback)
  if (current === 'spec' && !spec) current = hasSpecStep ? 'plan' : 'accept'

  const canRead = Boolean(plan) && !running
  const acceptLabel = `Accept${nextStage ? ` and start ${nextStage.name}` : ''}`
  const steps: { id: StepId; label: string; enabled: boolean; why?: string }[] = [
    { id: 'questions', label: open > 0 ? `Answer questions · ${open} open` : 'Answer questions', enabled: true },
    { id: 'plan', label: 'Review the plan', enabled: canRead, why: running ? `${plannerName} is still working` : "plan.md isn't written yet" },
    ...(hasSpecStep ? [{ id: 'spec' as const, label: 'Review the spec', enabled: canRead && spec !== null, why: running ? `${plannerName} is still working` : "spec.md isn't written yet" }] : []),
    { id: 'accept', label: acceptLabel, enabled: canRead, why: running ? `${plannerName} is still working` : "plan.md isn't written yet" }
  ]
  const position = steps.findIndex((step) => step.id === current)
  const planSections = plan ? docSections(plan.markdown) : []
  const specSections = spec ? docSections(spec.markdown) : []
  const afterPlan: StepId = hasSpecStep && spec ? 'spec' : 'accept'
  const waiting = ticket.status === 'needs_you' && (ticket.waitingFor === 'approval' || ticket.waitingFor === 'answers')
  const changing = plan?.parsed.repos.filter((repo) => repo.changes).map((repo) => repo.name) ?? []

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
          <section className="panel" aria-label="Questions">
            <h2 style={{ fontSize: 17 }}>
              {running ? `${plannerName} is working on the plan` : !plan ? 'No plan yet' : open > 0 ? `${open} ${open === 1 ? 'question' : 'questions'} waiting for you` : 'No questions waiting'}
            </h2>
            {plan && plan.parsed.questions.length > 0 && <Markdown source={plan.parsed.questions.map((question) => `- [${question.answered ? 'x' : ' '}] ${question.text}`).join('\n')} />}
            <span className="muted" style={{ fontSize: 13 }}>
              {running
                ? 'The steps after this one open when it stops.'
                : !plan
                  ? `Talk to ${plannerName} below. The plan appears here once it's written.`
                  : open > 0
                    ? `Answer in the conversation below. ${plannerName} ticks each one off in the plan.`
                    : 'Every question is answered. Next, read the plan.'}
            </span>
            {canRead && (
              <div>
                <button type="button" className={`er-btn${open === 0 ? ' er-btn-primary' : ''}`} onClick={() => setChosen('plan')}>
                  {open === 0 ? 'Next: review the plan →' : 'Read the plan so far →'}
                </button>
              </div>
            )}
          </section>
          {conversation}
        </>
      )}

      {current === 'plan' && (
        <DocReview
          key="plan"
          file="plan.md"
          sections={planSections}
          planner={plannerName}
          back={{ label: 'Questions', go: () => setChosen('questions') }}
          next={{ label: afterPlan === 'spec' ? 'Next: review the spec' : `Next: ${acceptLabel.toLowerCase()}`, go: () => setChosen(afterPlan) }}
          onChange={change}
        />
      )}

      {current === 'spec' && (
        <DocReview
          key="spec"
          file="spec.md"
          sections={specSections}
          planner={plannerName}
          back={{ label: 'The plan', go: () => setChosen('plan') }}
          next={{ label: `Next: ${acceptLabel.toLowerCase()}`, go: () => setChosen('accept') }}
          onChange={change}
        />
      )}

      {current === 'accept' && plan && (
        <section className="panel" aria-label="Accept" style={{ border: '2px solid var(--primary-600)', gap: 14 }}>
          <h2 style={{ fontSize: 17 }}>Accept the plan{spec ? ' and spec' : ''}</h2>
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
