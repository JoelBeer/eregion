/**
 * Which GitHub workflows a tag push starts, read from their `on:` blocks. Only the part of YAML workflows use
 * for triggers is read: block and flow maps and lists, quoted and plain strings, comments.
 */

type Yaml = string | Yaml[] | { [key: string]: Yaml } | null

interface Line {
  indent: number
  text: string
}

function stripComment(text: string): string {
  let quote: string | null = null
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      if (char === quote) quote = null
    } else if (char === '"' || char === "'") quote = char
    else if (char === '#' && (index === 0 || /\s/.test(text[index - 1]))) return text.slice(0, index)
  }
  return text
}

function scalar(text: string): Yaml {
  const value = text.trim()
  if (value === '' || value === '~' || value === 'null') return null
  if (value.startsWith('[')) return flowList(value)
  if (value.startsWith('{')) return flowMap(value)
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return value.slice(1, -1)
  return value
}

/** Splits a flow collection's inside on top-level commas. */
function splitFlow(inner: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | null = null
  let current = ''
  for (const char of inner) {
    if (quote) {
      if (char === quote) quote = null
    } else if (char === '"' || char === "'") quote = char
    else if (char === '[' || char === '{') depth++
    else if (char === ']' || char === '}') depth--
    else if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) parts.push(current)
  return parts
}

function flowList(text: string): Yaml[] {
  return splitFlow(text.trim().slice(1, -1)).map(scalar)
}

function flowMap(text: string): { [key: string]: Yaml } {
  const map: { [key: string]: Yaml } = {}
  for (const part of splitFlow(text.trim().slice(1, -1))) {
    const colon = part.indexOf(':')
    if (colon === -1) map[part.trim()] = null
    else map[unquote(part.slice(0, colon))] = scalar(part.slice(colon + 1))
  }
  return map
}

function unquote(key: string): string {
  const value = key.trim()
  return /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value
}

/** `key: rest`, with the colon outside quotes and followed by a space or the end. */
function splitKey(text: string): [string, string] | null {
  const match = text.match(/^((?:"[^"]*"|'[^']*'|[^:"'])+?):(?:\s+(.*)|$)/)
  return match ? [unquote(match[1]), match[2] ?? ''] : null
}

function parseBlock(lines: Line[], start: number, indent: number): [Yaml, number] {
  if (start >= lines.length || lines[start].indent < indent) return [null, start]
  const first = lines[start]
  if (first.text.startsWith('- ') || first.text === '-') {
    const list: Yaml[] = []
    let index = start
    while (index < lines.length && lines[index].indent === first.indent && (lines[index].text.startsWith('- ') || lines[index].text === '-')) {
      const rest = lines[index].text.slice(1).trim()
      if (rest === '') {
        const [value, next] = parseBlock(lines, index + 1, first.indent + 1)
        list.push(value)
        index = next
      } else if (splitKey(rest) && !rest.startsWith('[') && !rest.startsWith('{')) {
        // A map inside a list item: its first key is on the dash's line.
        const nested: Line[] = [{ indent: first.indent + 2, text: rest }]
        let next = index + 1
        while (next < lines.length && lines[next].indent > first.indent) nested.push(lines[next++])
        list.push(parseBlock(nested, 0, first.indent + 2)[0])
        index = next
      } else {
        list.push(scalar(rest))
        index++
      }
    }
    return [list, index]
  }
  const map: { [key: string]: Yaml } = {}
  let index = start
  while (index < lines.length && lines[index].indent === first.indent) {
    const pair = splitKey(lines[index].text)
    if (!pair) {
      index++
      continue
    }
    const [key, rest] = pair
    if (rest.trim() === '' || rest.trim() === '|' || rest.trim() === '>') {
      const [value, next] = parseBlock(lines, index + 1, first.indent + 1)
      // A list may sit at the same indent as its key.
      if (value === null && next === index + 1 && index + 1 < lines.length && lines[index + 1].indent === first.indent && lines[index + 1].text.startsWith('-')) {
        const [list, after] = parseBlock(lines, index + 1, first.indent)
        map[key] = list
        index = after
      } else {
        map[key] = value
        index = next
      }
    } else {
      map[key] = scalar(rest)
      index++
    }
  }
  return [map, index]
}

/** Reads the subset of YAML described above. */
export function parseYaml(text: string): Yaml {
  const lines: Line[] = []
  for (const raw of text.split(/\r?\n/)) {
    const stripped = stripComment(raw).replace(/\s+$/, '')
    if (!stripped.trim() || stripped.trim() === '---') continue
    lines.push({ indent: stripped.length - stripped.trimStart().length, text: stripped.trim() })
  }
  return parseBlock(lines, 0, 0)[0]
}

/** A GitHub filter pattern as a regex: `*` stops at `/`, `**` doesn't, `?` and `+` repeat what's before them. */
export function filterPattern(pattern: string): RegExp {
  let source = ''
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*'
        index++
      } else source += '[^/]*'
    } else if (char === '?' || char === '+') source += char
    else if (char === '[') {
      const end = pattern.indexOf(']', index)
      if (end === -1) source += '\\['
      else {
        source += pattern.slice(index, end + 1)
        index = end
      }
    } else source += char.replace(/[.^$|(){}\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

/** Whether a name passes a GitHub filter list, where a later `!pattern` takes back an earlier match. */
export function matchesFilters(name: string, patterns: string[]): boolean {
  let matched = false
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (filterPattern(pattern.slice(1)).test(name)) matched = false
    } else if (filterPattern(pattern).test(name)) matched = true
  }
  return matched
}

function strings(value: Yaml | undefined): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string')
  return []
}

/**
 * Whether pushing this tag starts the workflow, and the tag patterns that say so (empty when a bare
 * `on: push` starts it for any tag). Null when it doesn't.
 */
export function tagPushTriggers(workflow: string, tag: string): string[] | null {
  let parsed: Yaml
  try {
    parsed = parseYaml(workflow)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const on = parsed.on ?? parsed.true ?? null
  if (on === 'push') return []
  if (Array.isArray(on)) return on.includes('push') ? [] : null
  if (!on || typeof on !== 'object') return null
  if (!('push' in on)) return null
  const push = on.push
  if (push === null || typeof push !== 'object' || Array.isArray(push)) return []
  const tags = strings(push.tags)
  const ignored = strings(push['tags-ignore'])
  if (tags.length > 0) return matchesFilters(tag, tags) ? tags : null
  if (ignored.length > 0) return matchesFilters(tag, ignored) ? null : ignored.map((pattern) => `not ${pattern}`)
  // Branch filters alone mean tag pushes don't run it.
  if ('branches' in push || 'branches-ignore' in push) return null
  return []
}
