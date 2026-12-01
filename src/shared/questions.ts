/**
 * questions.json: the planner's questions as data, so the conversation can show each one as a card with options,
 * a recommended pick and a one-click answer. It sits beside plan.md in the ticket's outputs folder. The agent
 * writes the questions; only Eregion writes an answer.
 */
import type { PlanQuestion } from './outputs'

export type QuestionKind = 'single' | 'multi' | 'text'

/** An answer that ends the stage a different way: `no-change` closes the ticket with nothing to build. */
export type QuestionOutcome = 'no-change'

export interface QuestionOption {
  id: string
  label: string
  detail: string
  /** The option the agent would pick. */
  recommended: boolean
  outcome: QuestionOutcome | null
}

/** What you chose: option ids, or your own words for "something else" and for a `text` question. */
export interface QuestionAnswer {
  options: string[]
  text: string | null
  /** Whether the planner has been told. */
  sent: boolean
}

export interface QuestionCard {
  /** `q<n>`: the question's place in plan.md's Open questions checklist. */
  id: string
  title: string
  context: string | null
  kind: QuestionKind
  options: QuestionOption[]
  answer: QuestionAnswer | null
}

export interface ParsedQuestions {
  questions: QuestionCard[]
  /** In plain words; an empty list means the file is valid. */
  problems: string[]
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

function parseAnswer(raw: unknown, optionIds: string[]): QuestionAnswer | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const options = Array.isArray(value.options) ? value.options.filter((id): id is string => typeof id === 'string' && optionIds.includes(id)) : []
  const own = text(value.text) || null
  if (options.length === 0 && !own) return null
  return { options, text: own, sent: value.sent === true }
}

/** Reads questions.json. Problems are for the agent to fix; answers are never one of them. */
export function parseQuestions(source: string): ParsedQuestions {
  let data: unknown
  try {
    data = JSON.parse(source)
  } catch (error) {
    return { questions: [], problems: [`It isn't valid JSON (${(error as Error).message})`] }
  }
  const list = (data as { questions?: unknown } | null)?.questions
  if (!Array.isArray(list)) return { questions: [], problems: ['It needs a "questions" list'] }
  const problems: string[] = []
  const questions: QuestionCard[] = []
  for (const [index, raw] of list.entries()) {
    const item = (raw ?? {}) as Record<string, unknown>
    const id = text(item.id)
    const name = id || `question ${index + 1}`
    if (!/^q\d+$/.test(id)) problems.push(`${name} needs an id like "q1"`)
    else if (questions.some((question) => question.id === id)) problems.push(`${id} is used twice`)
    const title = text(item.title)
    if (!title) problems.push(`${name} needs a "title"`)
    const kind = item.kind === 'single' || item.kind === 'multi' || item.kind === 'text' ? item.kind : null
    if (!kind) problems.push(`${name} needs "kind": "single", "multi" or "text"`)
    const options: QuestionOption[] = []
    for (const [position, rawOption] of (Array.isArray(item.options) ? item.options : []).entries()) {
      const option = (rawOption ?? {}) as Record<string, unknown>
      const optionId = text(option.id)
      const label = text(option.label)
      if (!optionId || !label) {
        problems.push(`${name}: option ${position + 1} needs an "id" and a "label"`)
        continue
      }
      if (options.some((other) => other.id === optionId)) {
        problems.push(`${name}: option id "${optionId}" is used twice`)
        continue
      }
      if (option.outcome !== undefined && option.outcome !== null && option.outcome !== 'no-change') problems.push(`${name}: option "${optionId}" has an outcome Eregion doesn't know. Use "no-change" or leave it out`)
      options.push({ id: optionId, label, detail: text(option.detail), recommended: option.recommended === true, outcome: option.outcome === 'no-change' ? 'no-change' : null })
    }
    if (kind === 'single' || kind === 'multi') {
      if (options.length < 2 || options.length > 5) problems.push(`${name} needs two to five options (it has ${options.length})`)
      if (kind === 'single' && options.filter((option) => option.recommended).length > 1) problems.push(`${name} marks more than one option as recommended`)
    }
    if (kind && title && /^q\d+$/.test(id) && !questions.some((question) => question.id === id)) {
      questions.push({ id, title, context: text(item.context) || null, kind, options: kind === 'text' ? [] : options, answer: parseAnswer(item.answer, options.map((option) => option.id)) })
    }
  }
  return { questions, problems }
}

/** The question's number: q3 is the third item in the Open questions checklist. */
export function questionNumber(id: string): number {
  return Number(id.slice(1))
}

/**
 * Everything wrong with questions.json for this plan: the file's own problems, an open question in plan.md
 * with no card, and a card with no question in plan.md. `source` is null when the file isn't written.
 */
export function questionsFileProblems(source: string | null, planQuestions: PlanQuestion[]): string[] {
  const open = planQuestions.map((question, index) => ({ ...question, number: index + 1 })).filter((question) => !question.answered)
  if (source === null) return open.length > 0 ? [`It isn't written yet, and plan.md has ${open.length === 1 ? 'an open question' : `${open.length} open questions`}`] : []
  const parsed = parseQuestions(source)
  const problems = [...parsed.problems]
  for (const question of open) {
    if (!parsed.questions.some((card) => questionNumber(card.id) === question.number)) problems.push(`Open question ${question.number} in plan.md ("${question.text}") has no "q${question.number}" in the file`)
  }
  for (const card of parsed.questions) {
    if (questionNumber(card.id) < 1 || questionNumber(card.id) > planQuestions.length) problems.push(`${card.id} has no matching item in plan.md's Open questions checklist`)
  }
  return problems
}

/** Whether a card still needs you: no answer yet, and the planner hasn't ticked it in plan.md. */
export function isOpen(card: QuestionCard, planQuestions: PlanQuestion[]): boolean {
  return card.answer === null && !planQuestions[questionNumber(card.id) - 1]?.answered
}

/** An answer in words, as the folded card and the message to the planner show it. */
export function answerText(card: QuestionCard, answer: Pick<QuestionAnswer, 'options' | 'text'>): string {
  const labels = answer.options.map((id) => card.options.find((option) => option.id === id)?.label).filter((label): label is string => Boolean(label))
  const own = answer.text?.trim()
  if (labels.length === 0) return own ?? ''
  return own ? `${labels.join(', ')}. Also: ${own}` : labels.join(', ')
}

/** The one message that tells the planner what you chose: "Q1: Add a small Pest test. Q2: something else: keep the old route." */
export function answersMessage(cards: QuestionCard[]): string {
  return cards
    .filter((card) => card.answer !== null)
    .map((card) => {
      const answer = card.answer as QuestionAnswer
      const words = answerText(card, answer).replace(/[.\s]+$/, '')
      const own = card.kind !== 'text' && answer.options.length === 0
      return `Q${questionNumber(card.id)}: ${own ? 'something else: ' : ''}${words}.`
    })
    .join(' ')
}

/** The recommended option's answer for a card, if the agent recommended one. */
export function recommendedAnswer(card: QuestionCard): Pick<QuestionAnswer, 'options' | 'text'> | null {
  const picks = card.options.filter((option) => option.recommended && option.outcome === null)
  if (picks.length === 0) return null
  return { options: card.kind === 'single' ? [picks[0].id] : picks.map((option) => option.id), text: null }
}

/**
 * questions.json with answers written in. Everything else in the file is kept as the agent wrote it, so
 * fields Eregion doesn't know survive. Returns null when the file can't be read as JSON.
 */
export function withAnswers(source: string, answers: Record<string, QuestionAnswer | null>): string | null {
  try {
    const data = JSON.parse(source) as { questions?: Record<string, unknown>[] }
    if (!Array.isArray(data.questions)) return null
    for (const question of data.questions) {
      const id = typeof question?.id === 'string' ? question.id.trim() : ''
      if (id in answers) question.answer = answers[id]
    }
    return `${JSON.stringify(data, null, 2)}\n`
  } catch {
    return null
  }
}

/**
 * Which question to show after the one at `from` is answered: the next open one after it, coming round to the
 * start, or `from` itself when none is left open.
 */
export function nextOpen(count: number, from: number, isOpenAt: (index: number) => boolean): number {
  for (let step = 1; step < count; step++) {
    const index = (from + step) % count
    if (isOpenAt(index)) return index
  }
  return from
}
