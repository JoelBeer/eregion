import { describe, expect, it } from 'vitest'
import { canFail, defaultPipeline, holdsPushes, interactiveReviewStage, moveStage, walksThroughFixes, nextStage, opensOnStage, stageAccess, stageFromTemplate, validatePipeline, verdictFile, writesReviewerNotes, type StageConfig } from './pipeline'

function custom(id: string): StageConfig {
  return { ...defaultPipeline()[1], id, name: id, kind: 'custom', goal: 'Do it' }
}

const ids = (stages: StageConfig[]): string[] => stages.map((stage) => stage.id)

/** The default pipeline as it was before Interactive review, which these tests were written against. */
const older = (): StageConfig[] => defaultPipeline().filter((stage) => stage.kind !== 'interactive-review')

describe('checkIgnored', () => {
  it('matches a check by name in any case, from the ticket or the stage', async () => {
    const { checkIgnored } = await import('./pipeline')
    expect(checkIgnored('codecov/patch', ['Codecov/Patch'])).toBe(true)
    expect(checkIgnored('coverage', [], ['coverage'])).toBe(true)
    expect(checkIgnored('tests', ['coverage'], ['lint'])).toBe(false)
  })
})

describe('defaultPipeline', () => {
  it('is valid', () => {
    expect(validatePipeline(defaultPipeline())).toEqual([])
  })
})

describe('moveStage', () => {
  const stages = [...older().slice(0, 3), custom('docs'), ...older().slice(3)]

  it('moves a stage', () => {
    expect(ids(moveStage(stages, 3, 1))).toEqual(['plan', 'docs', 'build', 'review', 'pr', 'ci'])
  })

  it('never moves a stage before Plan or after Watch CI', () => {
    expect(ids(moveStage(stages, 3, 0))).toEqual(['plan', 'docs', 'build', 'review', 'pr', 'ci'])
    expect(ids(moveStage(stages, 3, 9))).toEqual(['plan', 'build', 'review', 'pr', 'docs', 'ci'])
  })

  it('leaves Plan and Watch CI where they are', () => {
    expect(moveStage(stages, 0, 2)).toBe(stages)
    expect(moveStage(stages, 5, 1)).toBe(stages)
  })
})

describe('validatePipeline', () => {
  it('wants Plan first and Watch CI last', () => {
    const [plan, build, ...rest] = older()
    expect(validatePipeline([build, plan, ...rest])).toContain('The pipeline must start with exactly one Plan stage')
    const stages = older()
    expect(validatePipeline([...stages.slice(0, 3), stages[4], stages[3]])).toContain('Watch CI must be the last stage')
  })

  it('needs a goal and a real stage to return to', () => {
    const stages = older()
    stages[1] = { ...stages[1], goal: ' ' }
    stages[2] = { ...stages[2], onFailure: { returnTo: 'nowhere', maxLoops: 2 } }
    expect(validatePipeline(stages)).toEqual(['Build has no goal', "Review goes back to a stage that doesn't exist"])
  })
})

describe('generic stages', () => {
  it('needs a verdict file, a done command, and an earlier stage to go back to', () => {
    const stages = older()
    stages[2] = { ...stages[2], outputs: ['notes.md'] }
    stages.splice(2, 0, { ...custom('tests'), doneWhen: 'command', onFailure: { returnTo: 'review', maxLoops: 2 } })
    expect(validatePipeline(stages)).toEqual([
      'tests is done when a command passes, but has no command',
      'tests can only go back to an earlier stage',
      'Review reads a verdict, so it needs a .json output to write it in'
    ])
    expect(validatePipeline([...older().slice(0, 4), { ...older()[3], id: 'pr-2' }, older()[4]])).toEqual(['There can only be one Pull requests stage'])
    const backToPlan = older()
    backToPlan[2] = { ...backToPlan[2], onFailure: { returnTo: 'plan', maxLoops: 2 } }
    expect(validatePipeline(backToPlan)).toEqual(["Review can't go back to Plan"])
  })

  it('makes stages from templates with ids of their own, a Review going back to the nearest stage that changes files', () => {
    const stages = older()
    const build = stageFromTemplate('build', stages, 3)
    expect(build).toMatchObject({ id: 'build-2', name: 'Build', kind: 'build', outputs: ['build-notes.md'] })
    const withBuild = [...stages.slice(0, 3), build, ...stages.slice(3)]
    expect(stageFromTemplate('review', withBuild, 4)).toMatchObject({ id: 'review-2', onFailure: { returnTo: 'build-2', maxLoops: 2 }, access: 'read-only' })
    expect(stageFromTemplate('custom', stages, 1)).toMatchObject({ id: 'custom-1', name: 'New stage', goal: '', doneWhen: 'agent-finishes' })
    expect(stageFromTemplate('custom', [...stages, stageFromTemplate('custom', stages, 1)], 1).id).toBe('custom-2')
  })

  it('adds Intelligent review only from its template: read-only, never failing, before Pull requests', () => {
    const stages = older()
    expect(stages.some((stage) => stage.kind === 'intelligent-review')).toBe(false)
    const notes = stageFromTemplate('intelligent-review', stages, 3)
    expect(notes).toMatchObject({ id: 'intelligent-review', name: 'Intelligent review', outputs: ['reviewer-notes.md'], doneWhen: 'agent-finishes', onFailure: undefined })
    expect([stageAccess(notes), canFail(notes)]).toEqual(['read-only', false])
    const before = [...stages.slice(0, 3), notes, ...stages.slice(3)]
    expect(validatePipeline(before)).toEqual([])
    expect(writesReviewerNotes(before, 'pr')).toBe(true)
    expect(writesReviewerNotes(stages, 'pr')).toBe(false)
    const after = [...stages.slice(0, 4), notes, stages[4]]
    expect(validatePipeline(after)).toEqual(['Intelligent review must come before Pull requests, so its notes go in the descriptions'])
    expect(writesReviewerNotes(after, 'pr')).toBe(false)
    expect(validatePipeline([...before.slice(0, 4), { ...notes, id: 'intelligent-review-2' }, ...before.slice(4)])).toEqual(['There can only be one Intelligent review stage'])
  })

  it('reads access and the verdict file from the fields', () => {
    const [plan, build, review] = older()
    expect([stageAccess(plan), stageAccess(build), stageAccess(review)]).toEqual(['read-only', 'changes', 'read-only'])
    expect(stageAccess({ ...review, access: 'changes' })).toBe('changes')
    expect([verdictFile(build), verdictFile(review), verdictFile({ ...build, doneWhen: 'verdict', outputs: ['notes.md', 'check.json'] })]).toEqual([null, 'review.json', 'check.json'])
  })
})

describe('Interactive review', () => {
  it('is in the default pipeline, after Review and before Pull requests, waiting for your walkthrough', () => {
    const stages = defaultPipeline()
    expect(ids(stages)).toEqual(['plan', 'build', 'review', 'interactive-review', 'pr', 'ci'])
    expect(stages[3]).toMatchObject({ kind: 'interactive-review', crewRole: 'Reviewer', doneWhen: 'walkthrough', access: 'read-only' })
  })

  it('must come after Build, Review and Intelligent review, and before Pull requests', () => {
    const [plan, build, review, walk, pr, ci] = defaultPipeline()
    expect(validatePipeline([plan, build, walk, review, pr, ci])).toEqual(["Interactive review must come after Build and Review, so there's finished code to walk through"])
    expect(validatePipeline([plan, build, review, pr, walk, ci])).toEqual(["Interactive review must come before Pull requests, so nothing is pushed before you've walked through it"])
    const notes = stageFromTemplate('intelligent-review', defaultPipeline(), 3)
    expect(validatePipeline([plan, build, review, notes, walk, pr, ci])).toEqual([])
    expect(validatePipeline([plan, build, review, walk, notes, pr, ci])).toEqual(["Interactive review must come after Build and Review, so there's finished code to walk through"])
    expect(validatePipeline([plan, build, review, walk, { ...interactiveReviewStage(), id: 'interactive-review-2' }, pr, ci])).toContain('There can only be one Interactive review stage')
  })

  it('holds pushes from the stages before it, and CI fixes for a walkthrough', () => {
    const stages = defaultPipeline()
    expect([holdsPushes(stages, 'build'), holdsPushes(stages, 'pr'), holdsPushes(stages, 'ci')]).toEqual([true, false, false])
    expect(holdsPushes(older(), 'build')).toBe(false)
    expect(holdsPushes(stages.map((stage) => (stage.kind === 'interactive-review' ? { ...stage, enabled: false } : stage)), 'build')).toBe(false)
    expect([walksThroughFixes(stages), walksThroughFixes(older())]).toEqual([true, false])
  })
})

describe('nextStage', () => {
  it('skips a switched-off Watch CI', () => {
    const stages = older()
    stages[4] = { ...stages[4], enabled: false }
    expect(nextStage(stages, 'pr')).toBeNull()
    expect(nextStage(stages, 'review')?.id).toBe('pr')
  })
})

describe('opensOnStage', () => {
  it('opens Watch CI on its own screen even after its own fix runs, while no fix is running', () => {
    expect(opensOnStage({ stage: 'ci', currentRunId: null }, 'ci', 'ci')).toBe(true)
    expect(opensOnStage({ stage: 'ci', currentRunId: null }, 'ci', 'pr')).toBe(true)
    expect(opensOnStage({ stage: 'ci', currentRunId: 12 }, 'ci', 'ci')).toBe(false)
  })

  it('opens another stage on its own screen only before its agent starts', () => {
    expect(opensOnStage({ stage: 'build', currentRunId: null }, 'build', 'plan')).toBe(true)
    expect(opensOnStage({ stage: 'build', currentRunId: null }, 'build', 'build')).toBe(false)
    expect(opensOnStage({ stage: 'build', currentRunId: 7 }, 'build', 'plan')).toBe(false)
  })

  it('never for a ticket in the backlog or done', () => {
    expect(opensOnStage({ stage: 'done', currentRunId: null }, undefined, 'ci')).toBe(false)
    expect(opensOnStage({ stage: 'backlog', currentRunId: null }, undefined, undefined)).toBe(false)
  })
})
