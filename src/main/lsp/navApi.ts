import type { EregionApi } from '@shared/api'
import { languageForPath } from '@shared/diffReview'
import { DEFAULT_NAV_SETTINGS, isAbsolutePath, type NavSettings, type NavStatus, type NavTextMatch } from '@shared/nav'
import { getSetting, setSetting, type Db } from '../db'
import type { DiffTarget, DiffTargets } from '../diffs'
import { installCommand, NotInstalled, type LanguageServers, type NavPlace } from './servers'

export type NavApi = Pick<
  EregionApi,
  | 'getNavSettings'
  | 'saveNavSettings'
  | 'navStatus'
  | 'navStart'
  | 'navInstall'
  | 'navDefinition'
  | 'navReferences'
  | 'navHover'
  | 'navDocumentSymbols'
  | 'navWorkspaceSymbols'
  | 'navFiles'
  | 'navReadFile'
  | 'navTextSearch'
>

/** What text search leaves out: dependencies, minified bundles and built assets, which only add noise. */
const TEXT_SEARCH_SKIPS = [':(exclude,glob)**/vendor/**', ':(exclude,glob)**/node_modules/**', ':(exclude,glob)**/*.min.*', ':(exclude,glob)**/*.map', ':(exclude,glob)public/build/**', ':(exclude,glob)**/dist/**']

/** The largest file the viewer opens. */
const READ_LIMIT = 2 * 1024 * 1024

export function navSettings(db: Db, repoId: number): NavSettings {
  return { ...DEFAULT_NAV_SETTINGS, ...getSetting<Partial<NavSettings>>(db, `nav.repo.${repoId}`, {}) }
}

/**
 * Parses `git grep -n --column` output (path:line:column:text) into matches. Paths with colons are rare in code;
 * the line and column are the first two numbers after the path.
 */
export function parseGrep(output: string, limit = 200, focus?: string): NavTextMatch[] {
  const matches: NavTextMatch[] = []
  for (const line of output.split('\n')) {
    const match = /^(.+?):(\d+):(\d+):(.*)$/.exec(line)
    if (!match) continue
    let column = Number(match[3])
    // With a focus, the column moves on to that name (from the keyword before it).
    if (focus) {
      const at = match[4].slice(column - 1).search(new RegExp(`(?<![\\w$])${focus.replace(/[$\\]/g, '\\$&')}(?![\\w])`))
      if (at >= 0) column += at
    }
    matches.push({ path: match[1], line: Number(match[2]), column, text: match[4].trim().slice(0, 300) })
    if (matches.length >= limit) break
  }
  return matches
}

/** A file inside the worktree (no climbing out with ..). */
function safeRelative(path: string): boolean {
  return !isAbsolutePath(path) && !path.split(/[\\/]/).includes('..')
}

/**
 * Following the code in a diff's worktrees: language servers for definitions, usages, hovers and symbols; the
 * worktree's files for Go to file; and a text search for when no server can answer.
 */
export function createNavApi(deps: { db: Db; targets: DiffTargets; servers: LanguageServers; changed(): void }): NavApi {
  const { db, servers } = deps
  /** Remembered so a status read doesn't run `command -v` each time. */
  const missing = new Set<string>()
  /** Installs running, so a second click on Set up waits for the first instead of starting another npm. */
  const installing = new Map<string, Promise<void>>()
  /** Files outside the worktree a server pointed to (its PHP stubs, say), which the viewer may then open. */
  const served = new Set<string>()
  const remember = <T extends { path: string }>(locations: T[]): T[] => {
    for (const location of locations) if (isAbsolutePath(location.path)) served.add(location.path)
    return locations
  }

  const target = async (subject: string, repo: string): Promise<DiffTarget> => {
    const found = (await deps.targets(subject)).find((item) => item.repo === repo)
    if (!found) throw new Error(`${repo} isn't one of this diff's repos`)
    if (found.navigable === false) throw new Error('Following the code needs a worktree, so it works on tickets and reviews')
    return found
  }
  const place = async (subject: string, repo: string): Promise<{ place: NavPlace; target: DiffTarget }> => {
    const found = await target(subject, repo)
    return { target: found, place: { runner: found.runner, root: found.path, mainPath: found.mainPath, settings: navSettings(db, found.repoId) } }
  }
  const missingKey = (where: NavPlace): string => `${JSON.stringify(where.runner.runtime)}|${where.settings.server}|${where.settings.command}`

  /** A file the viewer may read: in the worktree, or in the folders the server indexes for it (the main vendor). */
  const readable = (where: NavPlace, path: string): string | null => {
    if (safeRelative(path)) return where.runner.join(where.root, path)
    const vendor = where.runner.join(where.mainPath, 'vendor')
    const normal = path.replace(/\\/g, '/')
    if (normal.split('/').includes('..')) return null
    if (where.settings.useMainVendor && normal.startsWith(`${vendor.replace(/\\/g, '/')}/`)) return path
    return served.has(path) ? path : null
  }

  return {
    getNavSettings: async (repoId) => navSettings(db, repoId),

    saveNavSettings: async (repoId, settings) => {
      const next: NavSettings = { ...navSettings(db, repoId), ...settings }
      if (next.server !== 'intelephense' && next.server !== 'phpactor') throw new Error(`Unknown language server: ${String(next.server)}`)
      setSetting(db, `nav.repo.${repoId}`, next)
      missing.clear()
      deps.changed()
      return next
    },

    navStatus: async (subject, repo) => {
      const { place: where } = await place(subject, repo)
      const status: NavStatus = servers.status(where)
      if (status.state === 'idle' && missing.has(missingKey(where))) return { ...status, state: 'not-installed' }
      return status
    },

    navStart: async (subject, repo) => {
      const { place: where } = await place(subject, repo)
      if (!where.settings.enabled) return servers.status(where)
      try {
        await servers.ensure(where)
        missing.delete(missingKey(where))
      } catch (error) {
        if (error instanceof NotInstalled) {
          missing.add(missingKey(where))
          return { ...servers.status(where), state: 'not-installed' }
        }
        throw error
      }
      return servers.status(where)
    },

    navInstall: async (subject, repo) => {
      const { place: where } = await place(subject, repo)
      const key = missingKey(where)
      if (!installing.has(key)) {
        const command = installCommand(where.settings.server)
        installing.set(
          key,
          (async () => {
            const result = await where.runner.exec(where.runner.shell(command), { timeoutMs: 10 * 60_000 })
            if (result.code !== 0) throw new Error(`"${command}" failed: ${(result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')}`)
            if (!(await servers.installed(where))) throw new Error(`"${command}" finished, but Eregion still can't find ${where.settings.server}. Put its path in the repo's Code navigation settings (Command).`)
          })().finally(() => installing.delete(key))
        )
      }
      await installing.get(key)
      missing.delete(key)
      deps.changed()
    },

    navDefinition: async (subject, repo, path, line, column) => {
      const { place: where } = await place(subject, repo)
      return remember(await servers.definition(where, path, languageForPath(path), line, column))
    },

    navReferences: async (subject, repo, path, line, column) => {
      const { place: where } = await place(subject, repo)
      return remember(await servers.references(where, path, languageForPath(path), line, column))
    },

    navHover: async (subject, repo, path, line, column) => {
      const { place: where } = await place(subject, repo)
      return servers.hover(where, path, languageForPath(path), line, column)
    },

    navDocumentSymbols: async (subject, repo, path) => {
      const { place: where } = await place(subject, repo)
      return servers.documentSymbols(where, path, languageForPath(path))
    },

    navWorkspaceSymbols: async (subject, repo, query) => {
      const { place: where } = await place(subject, repo)
      if (!query.trim()) return []
      const symbols = await servers.workspaceSymbols(where, query.trim())
      remember(symbols.map((symbol) => symbol.location))
      return symbols
    },

    navFiles: async (subject, repo) => {
      const found = await target(subject, repo)
      const result = await found.runner.exec(['git', 'ls-files', '-z'], { cwd: found.path, timeoutMs: 60_000 })
      if (result.code !== 0) throw new Error(`git ls-files failed: ${result.stderr.trim()}`)
      return result.stdout.split('\0').filter(Boolean)
    },

    navReadFile: async (subject, repo, path) => {
      const { place: where } = await place(subject, repo)
      const full = readable(where, path)
      if (!full) throw new Error(`${path} isn't in this worktree`)
      const text = await where.runner.readFile(full)
      if (text === null) throw new Error(`Couldn't read ${path}`)
      if (text.length > READ_LIMIT) throw new Error(`${path} is over 2 MB, so it isn't shown`)
      return { text, language: languageForPath(path) }
    },

    navTextSearch: async (subject, repo, word, mode = 'word') => {
      const found = await target(subject, repo)
      const term = word.trim()
      if (!/^[\w$\\]+$/.test(term)) return []
      // 'definition' looks for where a name is declared: a function, class, interface, trait, enum or constant.
      const pattern = mode === 'definition' ? ['-E', '-e', `(function|class|interface|trait|enum|const)[[:space:]]+&?${term.replace(/^\$/, '')}([^[:alnum:]_]|$)`] : ['-w', '-F', '-e', term]
      const result = await found.runner.exec(['git', 'grep', '-n', '--column', '-I', ...pattern, '--', '.', ...TEXT_SEARCH_SKIPS], { cwd: found.path, timeoutMs: 60_000 })
      // git grep exits 1 when nothing matches.
      if (result.code > 1) throw new Error(`git grep failed: ${result.stderr.trim()}`)
      return parseGrep(result.stdout, 200, mode === 'definition' ? term.replace(/^\$/, '') : undefined)
    }
  }
}
