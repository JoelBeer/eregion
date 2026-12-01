import { describe, expect, it } from 'vitest'
import type { PlanQuestion } from './outputs'
import { answersMessage, answerText, isOpen, nextOpen, parseQuestions, questionsFileProblems, recommendedAnswer, withAnswers } from './questions'

const FILE = JSON.stringify({
  questions: [
    {
      id: 'q1',
      title: 'How should this ticket finish?',
      context: 'The fix already landed with WM-1.',
      kind: 'single',
      options: [
        { id: 'a', label: 'Close with no code change', detail: 'Nothing to build.', outcome: 'no-change' },
        { id: 'b', label: 'Add a small Pest test', detail: 'So the folder stays.', recommended: true }
      ],
      answer: null
    },
    { id: 'q2', title: 'What should the route be called?', kind: 'text', answer: null }
  ]
})

const open = (count: number): PlanQuestion[] => Array.from({ length: count }, (_, index) => ({ text: `Question ${index + 1}`, answered: false }))

describe('parseQuestions', () => {
  it('reads cards, options, the recommended pick and an outcome', () => {
    const { questions, problems } = parseQuestions(FILE)
    expect(problems).toEqual([])
    expect(questions.map((card) => [card.id, card.kind, card.options.length])).toEqual([
      ['q1', 'single', 2],
      ['q2', 'text', 0]
    ])
    expect(questions[0].options[0]).toMatchObject({ outcome: 'no-change', recommended: false })
    expect(questions[0].options[1]).toMatchObject({ outcome: null, recommended: true })
    expect(questions[0].context).toBe('The fix already landed with WM-1.')
  })

  it('says what is wrong with a file', () => {
    expect(parseQuestions('not json').problems[0]).toMatch(/isn't valid JSON/)
    expect(parseQuestions('{}').problems).toEqual(['It needs a "questions" list'])
    const bad = JSON.stringify({
      questions: [
        { id: 'one', title: 'A', kind: 'single', options: [{ id: 'a', label: 'Only one' }] },
        { id: 'q2', title: '', kind: 'pick', options: [] },
        { id: 'q3', title: 'C', kind: 'single', options: [{ id: 'a', label: 'A', recommended: true }, { id: 'b', label: 'B', recommended: true }] },
        { id: 'q3', title: 'D', kind: 'text' }
      ]
    })
    expect(parseQuestions(bad).problems).toEqual([
      'one needs an id like "q1"',
      'one needs two to five options (it has 1)',
      'q2 needs a "title"',
      'q2 needs "kind": "single", "multi" or "text"',
      'q3 marks more than one option as recommended',
      'q3 is used twice'
    ])
  })

  it('keeps an answer Eregion wrote, and drops option ids that no longer exist', () => {
    const answered = withAnswers(FILE, { q1: { options: ['b', 'gone'], text: null, sent: true } }) as string
    expect(parseQuestions(answered).questions[0].answer).toEqual({ options: ['b'], text: null, sent: true })
  })
})

describe('questionsFileProblems', () => {
  it('wants a card for every open question in plan.md, and the reverse', () => {
    expect(questionsFileProblems(FILE, open(2))).toEqual([])
    expect(questionsFileProblems(FILE, open(3))).toEqual(['Open question 3 in plan.md ("Question 3") has no "q3" in the file'])
    expect(questionsFileProblems(FILE, open(1))).toEqual(["q2 has no matching item in plan.md's Open questions checklist"])
  })

  it('only minds a missing file while a question is open', () => {
    expect(questionsFileProblems(null, [])).toEqual([])
    expect(questionsFileProblems(null, [{ text: 'Done', answered: true }])).toEqual([])
    expect(questionsFileProblems(null, open(1))).toEqual(["It isn't written yet, and plan.md has an open question"])
  })
})

describe('answers', () => {
  const [q1, q2] = parseQuestions(FILE).questions

  it('puts an answer in words', () => {
    expect(answerText(q1, { options: ['b'], text: null })).toBe('Add a small Pest test')
    expect(answerText(q1, { options: [], text: 'Keep it as it is' })).toBe('Keep it as it is')
  })

  it('writes one message for the planner, naming something else as your own words', () => {
    const cards = [
      { ...q1, answer: { options: [], text: 'keep the old route for now.', sent: false } },
      { ...q2, answer: { options: [], text: 'hints.show', sent: false } }
    ]
    expect(answersMessage(cards)).toBe('Q1: something else: keep the old route for now. Q2: hints.show.')
    expect(answersMessage([{ ...q1, answer: { options: ['b'], text: null, sent: false } }])).toBe('Q1: Add a small Pest test.')
  })

  it('recommends the tagged option, but never one that closes the ticket', () => {
    expect(recommendedAnswer(q1)).toEqual({ options: ['b'], text: null })
    expect(recommendedAnswer(q2)).toBeNull()
    const closing = { ...q1, options: q1.options.map((option) => ({ ...option, recommended: option.id === 'a' })) }
    expect(recommendedAnswer(closing)).toBeNull()
  })

  it('counts a card as open until it has an answer or the planner ticks it', () => {
    expect(isOpen(q1, open(2))).toBe(true)
    expect(isOpen({ ...q1, answer: { options: ['b'], text: null, sent: false } }, open(2))).toBe(false)
    expect(isOpen(q1, [{ text: 'Q', answered: true }])).toBe(false)
  })

  it('writes answers into the file and leaves the rest as the agent wrote it', () => {
    const next = JSON.parse(withAnswers(FILE, { q2: { options: [], text: 'hints.show', sent: false } }) as string)
    expect(next.questions[1].answer).toEqual({ options: [], text: 'hints.show', sent: false })
    expect(next.questions[0]).toEqual(JSON.parse(FILE).questions[0])
    expect(withAnswers('nope', {})).toBeNull()
  })
})

describe('nextOpen', () => {
  it('moves on to the next open question, comes round to the start, and stays put when none is left', () => {
    const open = (...indexes: number[]) => (index: number) => indexes.includes(index)
    expect(nextOpen(5, 1, open(1, 3, 4))).toBe(3)
    expect(nextOpen(5, 4, open(0, 2, 4))).toBe(0)
    expect(nextOpen(5, 2, open(2))).toBe(2)
    expect(nextOpen(1, 0, open(0))).toBe(0)
  })
})
