import { describe, expect, it } from 'vitest'
import {
  checkAgainstDiff,
  checkSources,
  diffHunks,
  estimatedMinutes,
  finishBlocker,
  isTestStop,
  mergeChunk,
  parseChangeNotes,
  parseChangeRequests,
  parseChunk,
  parseWalkthrough,
  parseWalkthroughSubject,
  stopForName,
  stopScript,
  stopsChangedBy,
  stopsToWrite,
  walkthroughCommand,
  walkthroughSubject,
  type Walkthrough
} from './walkthrough'

const DIFF = `diff --git a/app/Models/CaseFile.php b/app/Models/CaseFile.php
index 111..222 100644
--- a/app/Models/CaseFile.php
+++ b/app/Models/CaseFile.php
@@ -40,6 +40,9 @@ class CaseFile
     public function booted()
     {
         static::saving(function ($case) {
+            $case->applyCaseStatusRule();
+            // keep in step
+            return true;
         });
     }
 
diff --git a/app/Statuses/CaseFileStatus.php b/app/Statuses/CaseFileStatus.php
new file mode 100644
--- /dev/null
+++ b/app/Statuses/CaseFileStatus.php
@@ -0,0 +1,3 @@
+<?php
+enum CaseFileStatus: int {}
+
diff --git a/old.txt b/old.txt
deleted file mode 100644
--- a/old.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-one
-two
`

const outline = (extra: Partial<Walkthrough> = {}): Walkthrough => ({
  summary: 'Every case gets a status.',
  stops: [
    { id: 's1', title: 'The saving hook', ranges: [{ repo: 'api', path: 'app/Models/CaseFile.php', start: 43, end: 45 }], beats: [{ text: 'The hook calls the rule.', range: 0 }], why: { text: 'The plan says so.', sources: [{ kind: 'spec', id: 'S2' }, { kind: 'plan', step: '3' }] } },
    { id: 's2', title: 'The status enum', ranges: [{ repo: 'api', path: 'app/Statuses/CaseFileStatus.php', start: 1, end: 3 }] },
    { id: 's3', title: 'Tests', ranges: [{ repo: 'api', path: 'tests/Unit/CaseFileTest.php', start: 1, end: 20 }] }
  ],
  ...extra
})

describe('parseWalkthrough', () => {
  it('reads the outline leniently, keeping stops without text', () => {
    const { walkthrough, problems } = parseWalkthrough(
      JSON.stringify({
        summary: 'Hello.',
        stops: [
          { id: 's1', title: 'One', ranges: [{ repo: 'api', path: 'a.php', start: 9, end: 3 }, { repo: 'api' }], beats: ['First.', { text: 'Second.', range: 0 }, { text: 'Bad range.', range: 4 }], why: { text: 'Because.', sources: [{ kind: 'spec', id: 'S1' }, { kind: 'nonsense' }] }, notes: 'One note.' },
          { title: 'Two', ranges: [] },
          { ranges: [] }
        ]
      })
    )
    expect(problems).toEqual([])
    expect(walkthrough?.stops).toHaveLength(2)
    expect(walkthrough?.stops[0]).toEqual({
      id: 's1',
      title: 'One',
      ranges: [{ repo: 'api', path: 'a.php', start: 3, end: 9 }],
      beats: [{ text: 'First.' }, { text: 'Second.', range: 0 }, { text: 'Bad range.' }],
      why: { text: 'Because.', sources: [{ kind: 'spec', id: 'S1' }] },
      notes: ['One note.']
    })
    expect(walkthrough?.stops[1]).toEqual({ id: 's2', title: 'Two', ranges: [] })
  })

  it('marks a reason with no sources as unexplained', () => {
    const { walkthrough } = parseWalkthrough(JSON.stringify({ summary: 'S.', stops: [{ id: 's1', title: 'T', ranges: [], beats: ['B.'], why: { text: 'No idea.', sources: [] } }] }))
    expect(walkthrough?.stops[0].why).toEqual({ text: 'No idea.', sources: [], unexplained: true })
  })

  it('says what is wrong', () => {
    expect(parseWalkthrough('{').problems[0]).toMatch(/valid JSON/)
    expect(parseWalkthrough(JSON.stringify({ stops: [] })).problems).toEqual(['"summary" is missing', 'There are no stops'])
    expect(parseWalkthrough(JSON.stringify({ summary: 'S', stops: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] })).problems).toEqual(['Two stops share the id a'])
  })
})

describe('chunks', () => {
  it('reads a chunk and leaves out stops with no beats', () => {
    const { stops, problems } = parseChunk(JSON.stringify({ stops: [{ id: 's2', title: 'Enum', ranges: [], beats: ['Two values.'] }, { id: 's3', title: 'Tests', ranges: [] }] }))
    expect(stops.map((stop) => stop.id)).toEqual(['s2'])
    expect(problems).toEqual(['s3 has no beats'])
  })

  it('fills in stops without moving their lines, and keeps what you already heard', () => {
    const merged = mergeChunk(
      outline(),
      [
        { id: 's1', title: 'Changed', ranges: [], beats: [{ text: 'New words.' }] },
        { id: 's2', title: 'Changed', ranges: [{ repo: 'api', path: 'elsewhere.php', start: 1, end: 1 }], beats: [{ text: 'Two values.', range: 3 }], notes: ['Watch out.'] },
        { id: 's9', title: 'Not in the outline', ranges: [], beats: [{ text: 'Ignored.' }] }
      ],
      new Set(['s1'])
    )
    expect(merged.stops[0].beats).toEqual([{ text: 'The hook calls the rule.', range: 0 }])
    expect(merged.stops[1]).toMatchObject({ title: 'The status enum', ranges: [{ path: 'app/Statuses/CaseFileStatus.php' }], beats: [{ text: 'Two values.' }], notes: ['Watch out.'] })
    expect(merged.stops).toHaveLength(3)
  })

  it('writes the stop you are on and up to two ahead', () => {
    const stops = outline().stops
    expect(stopsToWrite(stops, 0)).toEqual(['s2', 's3'])
    expect(stopsToWrite(stops, 2)).toEqual(['s3'])
    expect(stopsToWrite(stops, 0, 1)).toEqual(['s2'])
  })
})

describe('diffHunks', () => {
  it('finds changed and shown lines, new files and deleted files', () => {
    expect(diffHunks('api', DIFF)).toEqual([
      { repo: 'api', path: 'app/Models/CaseFile.php', start: 43, end: 45, shownStart: 40, shownEnd: 48 },
      { repo: 'api', path: 'app/Statuses/CaseFileStatus.php', start: 1, end: 3, shownStart: 1, shownEnd: 3 },
      { repo: 'api', path: 'old.txt', start: 1, end: 2, shownStart: 1, shownEnd: 2 }
    ])
  })
})

describe('checkAgainstDiff', () => {
  it('drops ranges outside the diff and adds a stop for hunks left out', () => {
    const { walkthrough, dropped, uncovered } = checkAgainstDiff(outline(), diffHunks('api', DIFF))
    expect(dropped).toEqual(['s3 api/tests/Unit/CaseFileTest.php:1-20'])
    expect(uncovered.map((hunk) => hunk.path)).toEqual(['old.txt'])
    expect(walkthrough.stops.at(-1)).toMatchObject({ id: 'x1', title: 'Changes the walkthrough left out', ranges: [{ path: 'old.txt', start: 1, end: 2 }], skim: true })
    expect(walkthrough.stops[2].ranges).toEqual([])
  })

  it('keeps a beat pointing at the same range after one before it is dropped', () => {
    const stop = { id: 's1', title: 'T', ranges: [{ repo: 'api', path: 'gone.php', start: 1, end: 2 }, { repo: 'api', path: 'app/Models/CaseFile.php', start: 43, end: 44 }], beats: [{ text: 'A', range: 0 }, { text: 'B', range: 1 }] }
    const { walkthrough } = checkAgainstDiff({ summary: 'S', stops: [stop] }, diffHunks('api', DIFF))
    expect(walkthrough.stops[0].beats).toEqual([{ text: 'A' }, { text: 'B', range: 0 }])
  })
})

describe('checkSources', () => {
  it('keeps only sources found in the ticket files', () => {
    const files = { spec: '- S1: one\n- S2: two', plan: '## Steps\n3. [api] Every case write applies the rule\n', buildNotes: 'Not in the original plan; required by review r1-2.', reviews: '{"issues":[{"id":"r1-2"}]}' }
    expect(checkSources(outline(), files).walkthrough.stops[0].why).toEqual({ text: 'The plan says so.', sources: [{ kind: 'spec', id: 'S2' }, { kind: 'plan', step: '3' }] })
    const missing = checkSources(outline(), { spec: '- S1: one' })
    expect(missing.dropped).toEqual(['s1 Spec S2', 's1 Plan step 3'])
    expect(missing.walkthrough.stops[0].why).toEqual({ text: 'The plan says so.', sources: [], unexplained: true })
  })

  it('checks quotes loosely, ignoring case, quotes and spacing', () => {
    const stop = { id: 's1', title: 'T', ranges: [], beats: [{ text: 'B' }], why: { text: 'W', sources: [{ kind: 'build-notes' as const, quote: 'Not in the  ORIGINAL plan' }, { kind: 'review' as const, fix: 'r9' }] } }
    const { walkthrough } = checkSources({ summary: 'S', stops: [stop] }, { buildNotes: 'Not in the `original` plan; required.', reviews: 'r1-2' })
    expect(walkthrough.stops[0].why?.sources).toEqual([{ kind: 'build-notes', quote: 'Not in the  ORIGINAL plan' }])
  })
})

describe('walkthroughCommand', () => {
  it.each([
    ['Next.', { type: 'next' }],
    ['OK, go on', { type: 'next' }],
    ['go back', { type: 'previous' }],
    ['Say that again?', { type: 'repeat' }],
    ['pause', { type: 'pause' }],
    ['Yes.', { type: 'resume' }],
    ['Skip the tests.', { type: 'skip-tests' }],
    ['go to stop 7', { type: 'go-to-stop', stop: 7 }],
    ['stop seven', { type: 'go-to-stop', stop: 7 }],
    ['go to the controller', { type: 'go-to-file', name: 'controller' }],
    ['Cancel that change.', { type: 'cancel-change' }],
    ['approve', { type: 'approve' }],
    ['Reject that change', { type: 'reject' }]
  ])('%s', (text, command) => {
    expect(walkthroughCommand(text)).toEqual(command)
  })

  it.each(['next time use a job', 'go back to what you said about the job', 'why is this here', 'stop using the rate limiter', ''])('leaves "%s" to the guide', (text) => {
    expect(walkthroughCommand(text)).toBeNull()
  })
})

describe('moving around', () => {
  it('finds a stop by name, and test stops', () => {
    const stops = outline().stops
    expect(stopForName(stops, 'status enum')).toBe(1)
    expect(stopForName(stops, 'case file')).toBe(0)
    expect(stopForName(stops, 'controller')).toBe(-1)
    expect(stops.map(isTestStop)).toEqual([false, false, true])
  })
})

describe('reading', () => {
  it('reads beats, then the reason, then each point worth knowing', () => {
    const stop = { ...outline().stops[0], notes: ['One.', 'Two.'] }
    expect(stopScript(stop).map((line) => [line.part, line.text, line.range])).toEqual([
      ['beat', 'The hook calls the rule.', 0],
      ['why', 'The plan says so.', undefined],
      ['note', 'One.', undefined],
      ['note', 'Two.', undefined]
    ])
  })

  it('estimates minutes, counting unwritten stops', () => {
    expect(estimatedMinutes(outline())).toBe(2)
  })
})

describe('change requests', () => {
  it('reads the list', () => {
    const { requests, problems } = parseChangeRequests(
      JSON.stringify([
        { id: 'c1', stopId: 's3', summary: 'Use the RateLimiter', instructions: 'Replace ExportThrottle with RateLimiter.', files: [{ repo: 'api', path: 'a.php', line: 4 }, { repo: 'api' }], specChange: [{ id: 'S3', wording: 'exports over 5,000 rows' }] },
        { id: 'c2', instructions: 'No summary' }
      ])
    )
    expect(requests).toEqual([{ id: 'c1', stopId: 's3', summary: 'Use the RateLimiter', instructions: 'Replace ExportThrottle with RateLimiter.', files: [{ repo: 'api', path: 'a.php', line: 4 }], specChange: [{ id: 'S3', wording: 'exports over 5,000 rows' }] }])
    expect(problems).toEqual(['c2 has no summary'])
  })

  it('reads what a sub-agent wrote', () => {
    expect(parseChangeNotes('## Summary\nSwapped it.\n\n## Commit\nfix(PP-1): use the rate limiter\n\n## Change request\nDone.')).toEqual({ notes: { done: true, summary: 'Swapped it.', subject: 'fix(PP-1): use the rate limiter', why: null }, problems: [] })
    expect(parseChangeNotes('## Summary\nTried.\n\n## Change request\nNot done: the limiter has no per-user key.').notes).toEqual({ done: false, summary: 'Tried.', subject: null, why: 'the limiter has no per-user key.' })
    expect(parseChangeNotes('nothing').problems).toHaveLength(2)
  })

  it('finds the stops a change touched', () => {
    expect(stopsChangedBy(outline().stops, [{ repo: 'api', path: 'app/Statuses/CaseFileStatus.php' }])).toEqual(['s2'])
  })

  it('holds Finish until every change is settled', () => {
    const change = { id: 'c1', stopId: 's1', summary: '', instructions: '', specChange: [], runId: null, note: null, repos: [], comment: null }
    expect(finishBlocker({ walkthrough: outline(), seen: [], changes: [{ ...change, state: 'running' }] })).toEqual({ reason: 'Change 1 is still running', stopId: 'c1' })
    expect(finishBlocker({ walkthrough: outline(), seen: [], changes: [{ ...change, state: 'ready' }] })?.reason).toBe('Change 1 needs approving or rejecting')
    expect(finishBlocker({ walkthrough: outline(), seen: [], changes: [{ ...change, state: 'approved' }, { ...change, id: 'c2', state: 'cancelled' }] })).toBeNull()
  })
})

describe('subjects', () => {
  it('round-trips', () => {
    expect(parseWalkthroughSubject(walkthroughSubject(4))).toEqual({ id: 4, change: null })
    expect(parseWalkthroughSubject(walkthroughSubject(4, 'c2'))).toEqual({ id: 4, change: 'c2' })
    expect(parseWalkthroughSubject('ticket:4')).toBeNull()
  })
})
