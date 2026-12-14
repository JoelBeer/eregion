import { describe, expect, it } from 'vitest'
import { filterPattern, matchesFilters, parseYaml, tagPushTriggers } from './workflows'

describe('parseYaml', () => {
  it('reads the shapes workflow triggers use', () => {
    const text = [
      'name: Deploy # a comment',
      'on:',
      '  push:',
      '    tags:',
      "      - 'v*'",
      '      - "p*"',
      '    branches: [main, "release/**"]',
      '  workflow_dispatch:',
      'jobs:',
      '  deploy:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with: { fetch-depth: 0 }',
      '      - run: echo "#not a comment"'
    ].join('\n')
    expect(parseYaml(text)).toEqual({
      name: 'Deploy',
      on: { push: { tags: ['v*', 'p*'], branches: ['main', 'release/**'] }, workflow_dispatch: null },
      jobs: { deploy: { 'runs-on': 'ubuntu-latest', steps: [{ uses: 'actions/checkout@v4', with: { 'fetch-depth': '0' } }, { run: 'echo "#not a comment"' }] } }
    })
  })

  it('reads a list at the same indent as its key', () => {
    expect(parseYaml('on:\n  push:\n    tags:\n    - v*\n')).toEqual({ on: { push: { tags: ['v*'] } } })
  })
})

describe('filters', () => {
  it('matches GitHub patterns', () => {
    expect(filterPattern('v*').test('v1.54.7')).toBe(true)
    expect(filterPattern('v*').test('api/v1')).toBe(false)
    expect(filterPattern('**').test('api/v1')).toBe(true)
    expect(filterPattern('v[12].*').test('v2.0')).toBe(true)
    expect(filterPattern('v[0-9]+.[0-9]+.[0-9]+').test('v1.54.7')).toBe(true)
    expect(filterPattern('v[0-9]+.[0-9]+.[0-9]+').test('v1.54.7-rc.1')).toBe(false)
  })

  it('lets a later ! take a match back', () => {
    expect(matchesFilters('v1.0.0-rc.1', ['v*', '!v*-rc*'])).toBe(false)
    expect(matchesFilters('v1.0.0', ['v*', '!v*-rc*'])).toBe(true)
  })
})

describe('tagPushTriggers', () => {
  const workflow = (on: string): string => `name: x\non:\n${on}\njobs: {}\n`

  it('names the patterns that match', () => {
    expect(tagPushTriggers(workflow("  push:\n    tags: ['v*']"), 'v1.54.8')).toEqual(['v*'])
    expect(tagPushTriggers(workflow("  push:\n    tags: ['v*']"), 'p1.54.8')).toBeNull()
  })

  it('runs for any tag on a bare push', () => {
    expect(tagPushTriggers('on: push\n', 'v1')).toEqual([])
    expect(tagPushTriggers('on: [push, pull_request]\n', 'v1')).toEqual([])
    expect(tagPushTriggers(workflow('  push:'), 'v1')).toEqual([])
  })

  it("doesn't run for tags when only branches are filtered", () => {
    expect(tagPushTriggers(workflow('  push:\n    branches: [main]'), 'v1')).toBeNull()
    expect(tagPushTriggers(workflow('  pull_request:'), 'v1')).toBeNull()
  })

  it('honours tags-ignore', () => {
    expect(tagPushTriggers(workflow("  push:\n    tags-ignore: ['p*']"), 'p1')).toBeNull()
    expect(tagPushTriggers(workflow("  push:\n    tags-ignore: ['p*']"), 'v1')).toEqual(['not p*'])
  })

  it('ignores files it cannot read', () => {
    expect(tagPushTriggers('just: [broken', 'v1')).toBeNull()
  })
})
