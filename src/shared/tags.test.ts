import { describe, expect, it } from 'vitest'
import { assignColours, compareTags, defaultReleaseFamily, highestTag, nextVersions, parseTag, previousTag, TAG_COLOURS } from './tags'

describe('parseTag', () => {
  it.each([
    ['v1.54.6', 'v…', [1, 54, 6], null],
    ['v1.54.7', 'v…', [1, 54, 7], null],
    ['p1.54.6', 'p…', [1, 54, 6], null],
    ['v1.55.0-rc.1', 'v…', [1, 55, 0], 'rc.1'],
    ['v1.55.0+build.7', 'v…', [1, 55, 0], null],
    ['v1.55.0-beta.2+exp', 'v…', [1, 55, 0], 'beta.2'],
    ['1.54.6', '…', [1, 54, 6], null],
    ['api/v2.3.0', 'api/v…', [2, 3, 0], null],
    ['api2/v1.0.0', 'api2/v…', [1, 0, 0], null],
    ['release-2024.11.03', 'release-…', [2024, 11, 3], null],
    ['build-1234', 'build-…', [1234], null],
    ['v1.2.3_android', 'v…_android', [1, 2, 3], null],
    ['latest', 'latest', null, null]
  ])('%s is family %s', (name, family, version, prerelease) => {
    expect(parseTag(name)).toMatchObject({ family, version, prerelease })
  })

  it('takes the first run when two are as long', () => {
    expect(parseTag('a1-b2')).toMatchObject({ family: 'a…', version: [1], prerelease: 'b2' })
  })
})

describe('compareTags', () => {
  const sorted = (names: string[]): string[] => names.map(parseTag).sort(compareTags).map((tag) => tag.name)

  it('orders by number, not by text', () => {
    expect(sorted(['v1.54.10', 'v1.54.9', 'v1.9.0', 'v2.0.0'])).toEqual(['v1.9.0', 'v1.54.9', 'v1.54.10', 'v2.0.0'])
  })

  it('puts pre-releases before their release, in semver order', () => {
    expect(sorted(['v1.55.0', 'v1.55.0-rc.10', 'v1.55.0-rc.2', 'v1.55.0-beta', 'v1.54.9'])).toEqual(['v1.54.9', 'v1.55.0-beta', 'v1.55.0-rc.2', 'v1.55.0-rc.10', 'v1.55.0'])
  })

  it('treats missing numbers as zero', () => {
    expect(compareTags(parseTag('v1.2'), parseTag('v1.2.0'))).toBeLessThan(0) // tie on version, then by name
    expect(compareTags(parseTag('v1.2.1'), parseTag('v1.2'))).toBeGreaterThan(0)
  })
})

describe('previousTag', () => {
  const tags = ['v1.54.6', 'v1.54.7', 'p1.54.6', 'p1.54.9', 'v1.55.0-rc.1', 'v1.55.0-rc.2', 'v1.55.0', 'latest']

  it('stays within the family', () => {
    expect(previousTag(tags, 'v1.54.7')).toBe('v1.54.6')
    expect(previousTag(tags, 'p1.54.9')).toBe('p1.54.6')
    expect(previousTag(tags, 'v1.54.6')).toBeNull()
  })

  it("skips pre-releases for a release, but not for a pre-release", () => {
    expect(previousTag(tags, 'v1.55.0')).toBe('v1.54.7')
    expect(previousTag(tags, 'v1.55.0-rc.2')).toBe('v1.55.0-rc.1')
    expect(previousTag(tags, 'v1.55.0-rc.1')).toBe('v1.54.7')
  })

  it('has none for a tag without a version', () => {
    expect(previousTag(tags, 'latest')).toBeNull()
  })

  it('works for a tag not yet made', () => {
    expect(previousTag(tags, 'v1.54.8')).toBe('v1.54.7')
  })

  it('finds the highest', () => {
    expect(highestTag(tags, 'v…')).toBe('v1.55.0')
    expect(highestTag(tags, 'x…')).toBeNull()
  })
})

describe('nextVersions', () => {
  it('bumps each part of a three-part version', () => {
    expect(nextVersions('v1.54.7')).toEqual({ patch: 'v1.54.8', minor: 'v1.55.0', major: 'v2.0.0' })
    expect(nextVersions('api/v2.3.0')).toEqual({ patch: 'api/v2.3.1', minor: 'api/v2.4.0', major: 'api/v3.0.0' })
  })

  it('keeps zero padding and suffixes', () => {
    expect(nextVersions('release-2024.11.03').patch).toBe('release-2024.11.04')
    expect(nextVersions('v1.2.3_android').minor).toBe('v1.3.0_android')
  })

  it('fits shorter versions', () => {
    expect(nextVersions('build-1234')).toEqual({ patch: 'build-1235', minor: null, major: null })
    expect(nextVersions('v3.1')).toEqual({ patch: null, minor: 'v3.2', major: 'v4.0' })
  })

  it("offers a pre-release's own release as its patch", () => {
    expect(nextVersions('v1.55.0-rc.1')).toEqual({ patch: 'v1.55.0', minor: 'v1.56.0', major: 'v2.0.0' })
  })

  it('has nothing for a tag without a version', () => {
    expect(nextVersions('latest')).toEqual({ patch: null, minor: null, major: null })
  })
})

describe('assignColours', () => {
  it('hands out free colours, oldest family first', () => {
    const assigned = assignColours(new Map(), [
      { family: 'p…', oldest: 200 },
      { family: 'v…', oldest: 100 }
    ])
    expect([...assigned]).toEqual([
      ['v…', TAG_COLOURS[0]],
      ['p…', TAG_COLOURS[1]]
    ])
  })

  it('keeps colours already given and skips them', () => {
    const assigned = assignColours(new Map([['v…', TAG_COLOURS[0]]]), [
      { family: 'v…', oldest: 1 },
      { family: 'p…', oldest: 2 }
    ])
    expect([...assigned]).toEqual([['p…', TAG_COLOURS[1]]])
  })

  it('takes the first free colour when one was chosen out of order', () => {
    const assigned = assignColours(new Map([['v…', TAG_COLOURS[2]]]), [{ family: 'p…', oldest: 1 }])
    expect(assigned.get('p…')).toBe(TAG_COLOURS[0])
  })

  it('hashes the name once all eight are taken, the same every time', () => {
    const taken = new Map(TAG_COLOURS.map((colour, index) => [`f${index}…`, colour]))
    const first = assignColours(taken, [{ family: 'ninth…', oldest: 1 }]).get('ninth…')
    expect(TAG_COLOURS).toContain(first)
    expect(assignColours(taken, [{ family: 'ninth…', oldest: 99 }]).get('ninth…')).toBe(first)
  })
})

describe('defaultReleaseFamily', () => {
  it('is the family with the most versioned tags', () => {
    expect(defaultReleaseFamily(['v1.0.0', 'v1.0.1', 'p1.0.0', 'latest', 'latest-2'])).toBe('v…')
    expect(defaultReleaseFamily(['latest'])).toBeNull()
  })
})
