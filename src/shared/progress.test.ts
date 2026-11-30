import { describe, expect, it } from 'vitest'
import { parseProgress, progressCounts } from './progress'

describe('parseProgress', () => {
  it('reads the steps, their status and the summary', () => {
    const progress = parseProgress(
      JSON.stringify({
        steps: [
          { title: 'Read the game screen', status: 'done' },
          { title: 'Slice A: the Hint button', status: 'in_progress' },
          { title: 'Run the tests', status: 'pending' }
        ],
        summary: ' The button is half built. '
      })
    )
    expect(progress).toEqual({
      steps: [
        { title: 'Read the game screen', status: 'done' },
        { title: 'Slice A: the Hint button', status: 'in_progress' },
        { title: 'Run the tests', status: 'pending' }
      ],
      summary: 'The button is half built.'
    })
    expect(progressCounts(progress as NonNullable<typeof progress>)).toMatchObject({ done: 1, total: 3, current: { title: 'Slice A: the Hint button' } })
  })

  it('takes the words agents tend to use for a status, and treats anything else as not started', () => {
    const progress = parseProgress(JSON.stringify({ steps: [{ title: 'A', status: 'completed' }, { title: 'B', status: 'In-Progress' }, { title: 'C', status: 'later' }, { title: 'D' }] }))
    expect(progress?.steps.map((step) => step.status)).toEqual(['done', 'in_progress', 'pending', 'pending'])
    expect(progress?.summary).toBeNull()
  })

  it('shows nothing for a missing, broken or empty file', () => {
    expect(parseProgress(null)).toBeNull()
    expect(parseProgress('{ not json')).toBeNull()
    expect(parseProgress('{"steps": "soon"}')).toBeNull()
    expect(parseProgress('{"steps": [{"title": "  "}]}')).toBeNull()
  })
})
