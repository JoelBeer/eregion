/** Following the code: types and pure helpers shared by the language server layer and the viewer. */

export type NavServer = 'intelephense' | 'phpactor'

/** Per repo: whether code navigation is on, which server runs it, and what to run in a worktree first. */
export interface NavSettings {
  enabled: boolean
  server: NavServer
  /**
   * A command run once in each worktree before the server indexes it, such as `composer install --no-scripts`.
   * Empty for none.
   */
  beforeIndexing: string
  /**
   * Index the main checkout's vendor folder when a worktree has none of its own, so jumps into packages (and
   * generated IDE helpers kept there) work without installing anything per worktree.
   */
  useMainVendor: boolean
  /** The command that starts the server, when it isn't on the PATH as `intelephense` or `phpactor`. Empty for that. */
  command: string
}

export const DEFAULT_NAV_SETTINGS: NavSettings = { enabled: true, server: 'intelephense', beforeIndexing: '', useMainVendor: true, command: '' }

/** The languages a server is asked about, by Monaco language id. */
export const NAV_LANGUAGES: Record<NavServer, string[]> = { intelephense: ['php'], phpactor: ['php'] }

export type NavState = 'off' | 'not-installed' | 'idle' | 'preparing' | 'starting' | 'indexing' | 'ready' | 'failed'

export interface NavStatus {
  state: NavState
  server: NavServer
  /** 0 to 100 while indexing, when the server says. */
  percent: number | null
  /** Why it failed, or what preparing is running. */
  message: string | null
  /** The command that installs the server, for Set up. */
  install: string
}

/** Where a symbol is. `path` is relative to the worktree, or absolute for a file outside it (the main checkout's vendor). */
export interface NavLocation {
  path: string
  /** 1-based, as Monaco counts. */
  line: number
  column: number
  endLine: number
  endColumn: number
}

export interface NavSymbol {
  name: string
  /** LSP SymbolKind. */
  kind: number
  detail: string
  line: number
  column: number
  endLine: number
  endColumn: number
  children: NavSymbol[]
}

export interface NavWorkspaceSymbol {
  name: string
  kind: number
  container: string
  location: NavLocation
}

export interface NavTextMatch {
  path: string
  line: number
  column: number
  text: string
}

export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

/** A file URI for a path inside a runtime: POSIX (macOS, Linux, WSL) or Windows. */
export function pathToUri(path: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(path)
  const slashed = path.replace(/\\/g, '/')
  const encoded = slashed
    .split('/')
    .map((part, index) => (windows && index === 0 ? `${part[0].toLowerCase()}%3A` : encodeURIComponent(part)))
    .join('/')
  return windows ? `file:///${encoded}` : `file://${encoded}`
}

/** The path a file URI names, as `pathToUri` wrote it (or as a server wrote it: drive letters in either case). */
export function uriToPath(uri: string): string {
  const rest = uri.replace(/^file:\/\//i, '')
  const windows = /^\/[A-Za-z](:|%3A)/i.test(rest)
  const decoded = decodeURIComponent(rest)
  if (!windows) return decoded
  const [drive, ...parts] = decoded.slice(1).split('/')
  return `${drive[0].toUpperCase()}:\\${parts.join('\\')}`
}

/** A path relative to the worktree when it's inside it, otherwise the absolute path. */
export function relativeToRoot(path: string, root: string): string {
  const normalise = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '')
  const file = normalise(path)
  const base = normalise(root)
  const windows = /^[A-Za-z]:/.test(base)
  const same = windows ? file.toLowerCase().startsWith(`${base.toLowerCase()}/`) : file.startsWith(`${base}/`)
  return same ? file.slice(base.length + 1) : path
}

/**
 * The Monaco model URI for a file the viewer shows, which the navigation providers read back: the diff subject and
 * repo go in the authority, the file in the path. Paths outside the worktree keep their absolute form.
 */
export function modelUri(subject: string, repo: string, path: string): string {
  const where = encodeURIComponent(`${subject}|${repo}`)
  const file = isAbsolutePath(path) ? `/~abs${path.startsWith('/') ? '' : '/'}${path.replace(/\\/g, '/')}` : `/${path}`
  return `eregion://${where}${file.split('/').map(encodeURIComponent).join('/')}`
}

export function parseModelUri(uri: string): { subject: string; repo: string; path: string } | null {
  const match = /^eregion:\/\/([^/]+)(\/.*)$/.exec(uri)
  if (!match) return null
  const [subject, repo] = decodeURIComponent(match[1]).split('|')
  if (!subject || !repo) return null
  const raw = match[2].split('/').map(decodeURIComponent).join('/')
  const path = raw.startsWith('/~abs/') ? (/^\/~abs\/[A-Za-z]:\//.test(raw) ? raw.slice(6) : raw.slice(5)) : raw.slice(1)
  return { subject, repo, path }
}

/** Fuzzy file matching for Go to file: every typed character in order, scored to prefer file names and runs. */
export function fuzzyScore(query: string, path: string): number | null {
  const needle = query.toLowerCase().replace(/\s+/g, '')
  if (!needle) return 0
  const haystack = path.toLowerCase()
  const nameStart = haystack.lastIndexOf('/') + 1
  let score = 0
  let position = -1
  let run = 0
  for (const char of needle) {
    const found = haystack.indexOf(char, position + 1)
    if (found < 0) return null
    run = found === position + 1 ? run + 1 : 0
    score += 1 + run * 2 + (found >= nameStart ? 3 : 0) + (found === nameStart || haystack[found - 1] === '/' || haystack[found - 1] === '_' || haystack[found - 1] === '.' ? 4 : 0)
    position = found
  }
  return score - haystack.length * 0.01
}

/** The best matches for a query, at most `limit`. */
export function fuzzyFilter(query: string, paths: string[], limit = 50): string[] {
  const scored: { path: string; score: number }[] = []
  for (const path of paths) {
    const score = fuzzyScore(query, path)
    if (score !== null) scored.push({ path, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
    .slice(0, limit)
    .map((item) => item.path)
}

/** LSP symbol kinds left out of breadcrumbs: variables and parameters, which servers list inside functions. */
const NOT_IN_TRAIL = new Set([13])

/** The symbol path to a line ("InvoiceService › total"), for breadcrumbs. */
export function symbolTrail(symbols: NavSymbol[], line: number): NavSymbol[] {
  const trail: NavSymbol[] = []
  let level = symbols
  for (;;) {
    const inside = level.find((symbol) => !NOT_IN_TRAIL.has(symbol.kind) && symbol.line <= line && symbol.endLine >= line)
    if (!inside) return trail
    trail.push(inside)
    level = inside.children
  }
}

/**
 * Spots Shift pressed twice on its own (PhpStorm's Search Everywhere): two clean taps, each a press and release with
 * no other key, the second released within `windowMs` of the first. Holding Shift, or Shift with another key
 * (a capital letter, Shift-F12), doesn't count. Feed it every keydown and keyup; it says true on the second tap.
 */
export function doubleShift(windowMs = 400): (event: { type: 'keydown' | 'keyup'; key: string; repeat?: boolean }, at: number) => boolean {
  let downAt: number | null = null
  let lastTap: number | null = null
  return (event, at) => {
    if (event.key !== 'Shift') {
      if (event.type === 'keydown') {
        downAt = null
        lastTap = null
      }
      return false
    }
    if (event.type === 'keydown') {
      if (!event.repeat) downAt = at
      return false
    }
    const clean = downAt !== null && at - downAt <= windowMs
    downAt = null
    if (!clean) {
      lastTap = null
      return false
    }
    if (lastTap !== null && at - lastTap <= windowMs) {
      lastTap = null
      return true
    }
    lastTap = at
    return false
  }
}
