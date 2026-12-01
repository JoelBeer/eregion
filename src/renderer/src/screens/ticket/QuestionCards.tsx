import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import type { PlanQuestion } from '@shared/outputs'
import { answerText, isOpen, nextOpen, questionNumber, recommendedAnswer, type QuestionCard, type QuestionOption } from '@shared/questions'
import { DictatedInput } from '../../components/DictatedInput'
import { useAction } from '../../hooks'
import { skim, useSkim } from '../../skim'

type Answer = { id: string; options: string[]; text: string | null }

/**
 * One of the planner's questions as a card: its options as buttons (checkboxes when several can be picked), the
 * one the planner would pick tagged Recommended, Something else for your own words, and Discuss this to talk it
 * over first. Answered, it shows your answer with Change. `nav` is the ‹ Question 2 of 7 › row at its top.
 */
function Card({
  card,
  nav,
  open,
  planner,
  ticketId,
  onAnswer,
  onDiscuss
}: {
  card: QuestionCard
  nav: ReactNode
  /** Still needs you. A card the planner ticked without a recorded answer was answered in the conversation. */
  open: boolean
  planner: string
  ticketId: number
  onAnswer: (answer: Answer) => Promise<void>
  onDiscuss: (text: string) => void
}): ReactElement {
  const skimming = useSkim().on
  const words = (text: string): ReturnType<typeof skim> | string => (skimming ? skim(text) : text)
  const [changing, setChanging] = useState(false)
  const [own, setOwn] = useState(card.kind === 'text')
  const [ticked, setTicked] = useState<string[]>([])
  const [closing, setClosing] = useState<QuestionOption | null>(null)
  const answer = useAction(onAnswer)
  const close = useAction((option: QuestionOption) => window.eregion.closeNoChange(ticketId, { questionId: card.id, optionId: option.id }))
  const number = questionNumber(card.id)
  const busy = answer.pending || close.pending

  const give = async (value: Omit<Answer, 'id'>): Promise<void> => {
    await answer.run({ id: card.id, ...value })
    setChanging(false)
    setOwn(card.kind === 'text')
    setTicked([])
  }

  const head = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {nav}
      <h3 style={{ fontSize: 16, margin: 0 }}>{card.title}</h3>
      {card.context && <span style={{ fontSize: 14 }}>{words(card.context)}</span>}
    </div>
  )

  if (!open && !changing) {
    const chosen = card.answer ? answerText(card, card.answer) : null
    return (
      <section className="er-qcard" aria-label={`Question ${number}, answered`}>
        {head}
        <div className="er-qcard-answer">
          <span className="er-qcard-tick" aria-hidden>
            ✓
          </span>
          <span style={{ flex: 1, minWidth: 0 }}>{chosen ? <strong>You chose: {chosen}</strong> : <span>Answered in the conversation</span>}</span>
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setChanging(true)}>
            Change
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="er-qcard" aria-label={`Question ${number}`}>
      {head}
      {closing ? (
        <div className="er-qcard-confirm">
          <strong>Close this ticket with no change?</strong>
          <span style={{ fontSize: 14 }}>
            {planner} finishes the plan with its findings, they go to the tracker as a comment, the issue gets this project's status for no change needed, and the ticket moves to Done. Nothing is built.
          </span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="er-btn er-btn-primary" disabled={busy} onClick={() => void close.run(closing)}>
              {close.pending ? 'Closing…' : 'Close ticket, no change needed'}
            </button>
            <button type="button" className="er-btn er-btn-ghost" disabled={busy} onClick={() => setClosing(null)}>
              Back to the options
            </button>
          </div>
        </div>
      ) : own ? (
        <DictatedInput
          id={`answer-${card.id}`}
          label={card.kind === 'text' ? 'Your answer' : 'Something else'}
          sendLabel="Use this answer"
          hint={`${planner} gets it with your other answers.`}
          onSend={(text) => give({ options: [], text })}
          onCancel={() => (card.kind === 'text' ? setChanging(false) : setOwn(false))}
        />
      ) : (
        <>
          <div role={card.kind === 'single' ? 'group' : undefined} aria-label="Options" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {card.options.map((option) =>
              card.kind === 'multi' ? (
                <label key={option.id} className="er-qoption">
                  <input type="checkbox" checked={ticked.includes(option.id)} disabled={busy} onChange={() => setTicked((current) => (current.includes(option.id) ? current.filter((id) => id !== option.id) : [...current, option.id]))} />
                  <OptionText option={option} words={words} />
                </label>
              ) : (
                <button key={option.id} type="button" className="er-qoption" disabled={busy} onClick={() => (option.outcome === 'no-change' ? setClosing(option) : void give({ options: [option.id], text: null }))}>
                  <OptionText option={option} words={words} />
                </button>
              )
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {card.kind === 'multi' && (
              <button type="button" className="er-btn er-btn-primary er-btn-sm" disabled={busy || ticked.length === 0} onClick={() => void give({ options: ticked, text: null })}>
                Use these
              </button>
            )}
            <button type="button" className="er-btn er-btn-sm" disabled={busy} onClick={() => setOwn(true)}>
              Something else
            </button>
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" disabled={busy} title={`Puts the question in the message box, so you can ask ${planner} about it before deciding`} onClick={() => onDiscuss(`About question ${number} (${card.title}): `)}>
              Discuss this
            </button>
            {changing && (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" disabled={busy} onClick={() => setChanging(false)}>
                Keep my answer
              </button>
            )}
          </div>
        </>
      )}
      {(answer.error || close.error) && <span className="error-text">{answer.error ?? close.error}</span>}
    </section>
  )
}

function OptionText({ option, words }: { option: QuestionOption; words: (text: string) => ReturnType<typeof skim> | string }): ReactElement {
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left', minWidth: 0 }}>
      <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>{option.label}</strong>
        {option.recommended && <span className="er-qtag">Recommended</span>}
        {option.outcome === 'no-change' && <span className="er-qtag quiet">Closes the ticket</span>}
      </span>
      {option.detail && <span style={{ fontSize: 13.5 }}>{words(option.detail)}</span>}
    </span>
  )
}

/**
 * The planner's questions as one card at the end of the conversation, a question at a time: ‹ and › around
 * "Question 2 of 7" move between them, and answering one moves on to the next open one. The dots show which are
 * answered and jump to one. Once none is open, Eregion sends the planner the answers in one message. `done` shows
 * under the card once every question is answered (what to do next).
 */
export function QuestionCards({ ticketId, cards, planQuestions, planner, onDiscuss, done }: { ticketId: number; cards: QuestionCard[]; planQuestions: PlanQuestion[]; planner: string; onDiscuss: (text: string) => void; done?: ReactNode }): ReactElement | null {
  const answerAll = useAction(async (answers: Answer[]) => {
    await window.eregion.answerQuestions(ticketId, answers)
    // On to the first question still open, the ones without a recommendation.
    const answered = new Set(answers.map((answer) => answer.id))
    const left = cards.findIndex((item, index) => !answered.has(item.id) && openAt(index))
    if (left >= 0) setShown(left)
  })
  const openAt = (index: number): boolean => Boolean(cards[index]) && isOpen(cards[index], planQuestions)
  const [shown, setShown] = useState(() => Math.max(0, cards.findIndex((_, index) => openAt(index))))
  // A new set of questions (the planner asked again) starts at its first open one.
  const ids = cards.map((card) => card.id).join('|')
  useEffect(() => {
    setShown(Math.max(0, cards.findIndex((_, index) => openAt(index))))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids])
  if (cards.length === 0) return null
  const index = Math.min(shown, cards.length - 1)
  const card = cards[index]
  const open = cards.filter((item) => isOpen(item, planQuestions))
  const recommended = open.map((item) => ({ card: item, answer: recommendedAnswer(item) })).filter((item): item is { card: QuestionCard; answer: NonNullable<ReturnType<typeof recommendedAnswer>> } => item.answer !== null)
  const go = (to: number): void => setShown((to + cards.length) % cards.length)

  const nav = (
    <div className="er-qnav">
      <button type="button" className="er-qnav-arrow" aria-label="Previous question" disabled={cards.length < 2} onClick={() => go(index - 1)}>
        ‹
      </button>
      <span className="label" aria-live="polite">
        Question {index + 1} of {cards.length}
      </span>
      <button type="button" className="er-qnav-arrow" aria-label="Next question" disabled={cards.length < 2} onClick={() => go(index + 1)}>
        ›
      </button>
      {cards.length > 1 && (
        <span className="er-qnav-dots" role="group" aria-label="Questions">
          {cards.map((item, position) => (
            <button
              key={item.id}
              type="button"
              className={isOpen(item, planQuestions) ? undefined : 'answered'}
              aria-current={position === index ? 'true' : undefined}
              aria-label={`Question ${position + 1}${isOpen(item, planQuestions) ? '' : ', answered'}: ${item.title}`}
              title={item.title}
              onClick={() => go(position)}
            />
          ))}
        </span>
      )}
      <span className="muted" style={{ fontSize: 12.5, marginLeft: 'auto' }}>
        {open.length === 0 ? 'All answered' : `${open.length} open`}
      </span>
    </div>
  )

  return (
    <div className="er-qcards">
      {recommended.length >= 2 && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="er-btn er-btn-sm" disabled={answerAll.pending} onClick={() => void answerAll.run(recommended.map(({ card: item, answer }) => ({ id: item.id, ...answer })))}>
            Go with all recommendations
          </button>
          <span className="muted" style={{ fontSize: 13 }}>
            Answers {recommended.length} of the {open.length} open questions with {planner}'s pick.
          </span>
          {answerAll.error && <span className="error-text">{answerAll.error}</span>}
        </div>
      )}
      <Card
        key={card.id}
        card={card}
        nav={nav}
        open={isOpen(card, planQuestions)}
        planner={planner}
        ticketId={ticketId}
        onAnswer={async (answer) => {
          await window.eregion.answerQuestions(ticketId, [answer])
          setShown(nextOpen(cards.length, index, (position) => openAt(position)))
        }}
        onDiscuss={onDiscuss}
      />
      {open.length === 0 && done}
    </div>
  )
}
