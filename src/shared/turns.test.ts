import { describe, expect, it } from 'vitest'
import { TurnDetector, type TurnEvent } from './turns'

/** Feeds frames of 512 samples, each filled with its index so the clip shows which frames it kept. */
function feed(detector: TurnDetector, probabilities: number[], listening = true, from = 0): { events: { at: number; event: TurnEvent }[] } {
  const events: { at: number; event: TurnEvent }[] = []
  probabilities.forEach((probability, index) => {
    const event = detector.push(probability, new Float32Array(512).fill(from + index), listening)
    if (event) events.push({ at: from + index, event })
  })
  return { events }
}

const quiet = (n: number): number[] => Array(n).fill(0.02)
const talk = (n: number): number[] => Array(n).fill(0.9)

describe('TurnDetector', () => {
  it('starts a turn after a few frames of speech, and ends it after the pause', () => {
    const detector = new TurnDetector({ pauseMs: 320 })
    const { events } = feed(detector, [...quiet(20), ...talk(30), ...quiet(12)])
    expect(events.map((item) => [item.at, item.event.type])).toEqual([
      [22, 'start'],
      [59, 'end']
    ])
  })

  it('keeps a little audio from before speech was noticed, and only a little of the pause', () => {
    const detector = new TurnDetector({ pauseMs: 320 })
    const { events } = feed(detector, [...quiet(20), ...talk(30), ...quiet(12)])
    const end = events.find((item) => item.event.type === 'end')?.event
    if (end?.type !== 'end') throw new Error('no end')
    const frames = [...new Set(Array.from(end.audio))]
    // 320 ms of pre-roll is 10 frames, ending at the third frame of speech (22).
    expect(frames[0]).toBe(13)
    // Speech ran to frame 49; about 200 ms (6 frames) of the pause is kept.
    expect(frames.at(-1)).toBe(55)
  })

  it('carries on through a short pause in the middle of a sentence', () => {
    const detector = new TurnDetector({ pauseMs: 640 })
    const { events } = feed(detector, [...talk(10), ...quiet(10), ...talk(10), ...quiet(20)])
    expect(events.map((item) => item.event.type)).toEqual(['start', 'end'])
  })

  it('ignores a click, and drops a turn with too little speech in it', () => {
    const detector = new TurnDetector({ pauseMs: 320 })
    expect(feed(detector, [...quiet(5), ...talk(2), ...quiet(20)]).events).toEqual([])
    expect(feed(detector, [...talk(4), ...quiet(20)]).events.map((item) => item.event.type)).toEqual(['start', 'drop'])
  })

  it("doesn't start a turn while not listening, but finishes one under way", () => {
    const detector = new TurnDetector({ pauseMs: 320 })
    expect(feed(detector, talk(20), false).events).toEqual([])
    const started = feed(detector, talk(10))
    expect(started.events.map((item) => item.event.type)).toEqual(['start'])
    expect(feed(detector, [...talk(5), ...quiet(12)], false).events.map((item) => item.event.type)).toEqual(['end'])
  })

  it('ends a very long turn anyway, and carries on in a new one', () => {
    const detector = new TurnDetector({ pauseMs: 320, maxMs: 32 * 50 })
    expect(feed(detector, talk(60)).events.map((item) => [item.at, item.event.type])).toEqual([
      [2, 'start'],
      [49, 'end'],
      [52, 'start']
    ])
  })
})
