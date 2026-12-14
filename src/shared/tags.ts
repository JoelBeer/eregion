/**
 * Tag families, version order and family colours (plan 6). A tag's family is its name with the version taken
 * out, so v1.54.6 and v1.54.7 are one family (`v…`) and p1.54.6 another (`p…`). Pure, so both sides can use it.
 */
import { PALETTES, type Palette } from './robot'

export interface ParsedTag {
  name: string
  /** The name with `…` for the version (`v…`, `api/v…`, `…`), or the whole name when it has no numbers. */
  family: string
  /** The version's numbers (1.54.6 → [1, 54, 6]), or null when the name has no numbers. */
  version: number[] | null
  /** The version as written, zeros kept (`2024.11.03`). */
  versionText: string | null
  /** What follows the version after a `-` (`rc.1`): a pre-release, which comes before its version. */
  prerelease: string | null
}

/** The eight colours a family can take, in the order they're handed out. */
export const TAG_COLOURS = Object.keys(PALETTES) as Palette[]

const NUMBERS = /\d+(?:\.\d+)*/g

/**
 * Splits a tag into family and version. The version is the longest run of numbers joined by dots (on a tie,
 * the first). Anything straight after it that starts with `-` or `+` is a pre-release or build note, not part
 * of the family; anything else after it is.
 */
export function parseTag(name: string): ParsedTag {
  let best: RegExpExecArray | null = null
  for (const match of name.matchAll(NUMBERS)) {
    if (!best || parts(match[0]) > parts(best[0])) best = match as RegExpExecArray
  }
  if (!best) return { name, family: name, version: null, versionText: null, prerelease: null }
  const prefix = name.slice(0, best.index)
  const rest = name.slice(best.index + best[0].length)
  let suffix = rest
  let prerelease: string | null = null
  if (rest.startsWith('-') || rest.startsWith('+')) {
    suffix = ''
    const pre = rest.startsWith('-') ? rest.slice(1).split('+')[0] : ''
    prerelease = pre || null
  }
  return { name, family: `${prefix}…${suffix}`, version: best[0].split('.').map(Number), versionText: best[0], prerelease }
}

function parts(version: string): number {
  return version.split('.').length
}

/** Pre-release identifiers compared the semver way: numbers as numbers and before words, shorter first on a tie. */
function comparePrerelease(a: string, b: string): number {
  const left = a.split('.')
  const right = b.split('.')
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    if (left[index] === undefined) return -1
    if (right[index] === undefined) return 1
    const leftNumber = /^\d+$/.test(left[index]) ? Number(left[index]) : null
    const rightNumber = /^\d+$/.test(right[index]) ? Number(right[index]) : null
    if (leftNumber !== null && rightNumber !== null) {
      if (leftNumber !== rightNumber) return leftNumber - rightNumber
    } else if (leftNumber !== null) return -1
    else if (rightNumber !== null) return 1
    else if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1
  }
  return 0
}

/**
 * Orders two tags of one family by version, number by number (1.54.10 after 1.54.9, 1.2 the same as 1.2.0).
 * A pre-release comes before its version. Tags that tie, or have no version, fall back to their names.
 */
export function compareTags(a: ParsedTag, b: ParsedTag): number {
  if (a.version && b.version) {
    for (let index = 0; index < Math.max(a.version.length, b.version.length); index++) {
      const difference = (a.version[index] ?? 0) - (b.version[index] ?? 0)
      if (difference !== 0) return difference
    }
    if (a.prerelease !== b.prerelease) {
      if (a.prerelease === null) return 1
      if (b.prerelease === null) return -1
      const difference = comparePrerelease(a.prerelease, b.prerelease)
      if (difference !== 0) return difference
    }
  }
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

/** The tags of one family, lowest version first. */
export function familyTags(names: string[], family: string): ParsedTag[] {
  return names
    .map(parseTag)
    .filter((tag) => tag.family === family && tag.version)
    .sort(compareTags)
}

/**
 * The tag before this one in its family: the highest-versioned tag below it. A release's previous tag is the
 * release before it (v1.55.0 → v1.54.7, skipping v1.55.0-rc.1); a pre-release's is whatever comes before it.
 */
export function previousTag(names: string[], name: string): string | null {
  const tag = parseTag(name)
  if (!tag.version) return null
  const before = familyTags(names, tag.family).filter((other) => compareTags(other, tag) < 0 && (tag.prerelease !== null || other.prerelease === null))
  return before.at(-1)?.name ?? null
}

/** The family's highest-versioned tag, pre-releases included. */
export function highestTag(names: string[], family: string): string | null {
  return familyTags(names, family).at(-1)?.name ?? null
}

export interface NextVersions {
  patch: string | null
  minor: string | null
  major: string | null
}

/**
 * The next versions after a tag, in its family's shape and with its zero padding (release-2024.11.03 →
 * release-2024.11.04). Three or more numbers have all three (patch bumps the last); two have minor and major;
 * one (build-1234) only a next one, given as patch. A pre-release's patch is its own release
 * (v1.55.0-rc.1 → v1.55.0).
 */
export function nextVersions(name: string): NextVersions {
  const tag = parseTag(name)
  if (!tag.version || !tag.versionText) return { patch: null, minor: null, major: null }
  const version = tag.version
  const written = tag.versionText.split('.')
  const marker = tag.family.indexOf('…')
  const prefix = tag.family.slice(0, marker)
  const suffix = tag.family.slice(marker + 1)
  // A part written with a leading zero (the 03 of 2024.11.03) keeps its width.
  const width = (index: number): number => (written[index].length > 1 && written[index].startsWith('0') ? written[index].length : 1)
  const build = (numbers: number[]): string => `${prefix}${numbers.map((value, index) => String(value).padStart(width(index), '0')).join('.')}${suffix}`
  const bump = (at: number): string => build(version.map((value, index) => (index < at ? value : index === at ? value + 1 : 0)))
  const count = version.length
  return {
    patch: tag.prerelease !== null ? build(version) : count === 2 ? null : bump(count - 1),
    minor: count >= 2 ? bump(1) : null,
    major: count >= 2 ? bump(0) : null
  }
}

/** FNV-1a, so a family's fallback colour is the same on every machine. */
function hash(text: string): number {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193) >>> 0
  }
  return value
}

export interface SeenFamily {
  family: string
  /** When its oldest tag was made, in unix seconds. */
  oldest: number
}

/**
 * Colours for families a project hasn't coloured yet. Each takes the first colour no family in the project
 * has, oldest tag first; once all eight are taken, one from a hash of its name, so two families may share.
 */
export function assignColours(taken: Map<string, Palette>, seen: SeenFamily[]): Map<string, Palette> {
  const used = new Set(taken.values())
  const assigned = new Map<string, Palette>()
  const fresh = seen.filter((family) => !taken.has(family.family)).sort((a, b) => a.oldest - b.oldest || (a.family < b.family ? -1 : 1))
  for (const { family } of fresh) {
    if (assigned.has(family)) continue
    const colour = TAG_COLOURS.find((candidate) => !used.has(candidate)) ?? TAG_COLOURS[hash(family) % TAG_COLOURS.length]
    used.add(colour)
    assigned.set(family, colour)
  }
  return assigned
}

/** The family used for "since" lines when none is chosen: the one with the most versioned tags (oldest name on a tie). */
export function defaultReleaseFamily(names: string[]): string | null {
  const counts = new Map<string, number>()
  for (const name of names) {
    const tag = parseTag(name)
    if (tag.version) counts.set(tag.family, (counts.get(tag.family) ?? 0) + 1)
  }
  let best: string | null = null
  for (const [family, count] of counts) {
    if (best === null || count > (counts.get(best) ?? 0) || (count === counts.get(best) && family < best)) best = family
  }
  return best
}
