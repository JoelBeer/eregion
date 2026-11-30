import type { ChildProcess } from 'node:child_process'
import { NAV_LANGUAGES, pathToUri, relativeToRoot, uriToPath, type NavLocation, type NavServer, type NavSettings, type NavState, type NavStatus, type NavSymbol, type NavWorkspaceSymbol } from '@shared/nav'
import type { Runner } from '../runner/types'
import { RpcConnection } from './jsonrpc'

/** Where a server runs: a worktree, in its repo's runtime, with that repo's navigation settings. */
export interface NavPlace {
  runner: Runner
  /** The worktree being read. */
  root: string
  /** The repo's main checkout, whose vendor folder a worktree without one can borrow. */
  mainPath: string
  settings: NavSettings
}

/** How each server is started and configured. */
const SERVERS: Record<NavServer, { command: string; args: string[]; install: string }> = {
  intelephense: { command: 'intelephense', args: ['--stdio'], install: 'npm install -g intelephense' },
  phpactor: { command: 'phpactor', args: ['language-server'], install: 'curl -fsSL -o ~/.local/bin/phpactor https://github.com/phpactor/phpactor/releases/latest/download/phpactor.phar && chmod +x ~/.local/bin/phpactor' }
}

/** Folders a server never indexes: tools' own copies of the repo, caches and dependencies of the front end. */
const EXCLUDE = ['**/.git/**', '**/.svn/**', '**/node_modules/**', '**/.claude/**', '**/storage/framework/**', '**/bootstrap/cache/**', '**/.idea/**']

function shellQuote(value: string): string {
  return /^[\w@%+=:,./~-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

export function installCommand(server: NavServer): string {
  return SERVERS[server].install
}

async function onPath(runner: Runner, command: string): Promise<boolean> {
  const result = await runner.exec(runner.shell(`command -v ${shellQuote(command)}`), { timeoutMs: 20_000 })
  return result.code === 0 && result.stdout.trim() !== ''
}

/**
 * How to start a repo's server, or null when it isn't installed: the command from its settings, the one on the
 * PATH, or, for Intelephense, the copy in npm's global folder, run with node. That last one covers a global npm
 * folder whose bin isn't on the PATH (node and npm linked in from elsewhere), and a script that lost its execute bit.
 */
export async function launchCommand(runner: Runner, settings: NavSettings): Promise<string[] | null> {
  const spec = SERVERS[settings.server]
  const custom = settings.command.trim()
  if (custom) return (await onPath(runner, custom)) ? [custom, ...spec.args] : null
  if (await onPath(runner, spec.command)) return [spec.command, ...spec.args]
  if (settings.server === 'intelephense') {
    const root = await runner.exec(runner.shell('npm root -g'), { timeoutMs: 30_000 })
    const folder = root.code === 0 ? root.stdout.trim().split('\n').pop()?.trim() : ''
    if (folder) {
      const script = runner.join(folder, 'intelephense', 'lib', 'intelephense.js')
      if (await runner.exists(script)) return ['node', script, ...spec.args]
    }
  }
  return null
}

interface LspRange {
  start: { line: number; character: number }
  end: { line: number; character: number }
}

function toLocation(uri: string, range: LspRange, root: string): NavLocation {
  return { path: relativeToRoot(uriToPath(uri), root), line: range.start.line + 1, column: range.start.character + 1, endLine: range.end.line + 1, endColumn: range.end.character + 1 }
}

/** Location, Location[] or LocationLink[], as a definition or references answer may be. */
export function toLocations(result: unknown, root: string): NavLocation[] {
  const list = Array.isArray(result) ? result : result ? [result] : []
  return list.flatMap((item: { uri?: string; range?: LspRange; targetUri?: string; targetSelectionRange?: LspRange; targetRange?: LspRange }) => {
    if (item.targetUri && (item.targetSelectionRange ?? item.targetRange)) return [toLocation(item.targetUri, (item.targetSelectionRange ?? item.targetRange) as LspRange, root)]
    if (item.uri && item.range) return [toLocation(item.uri, item.range, root)]
    return []
  })
}

/** A hover's contents as Markdown: MarkupContent, a MarkedString or a list of them. */
export function hoverMarkdown(result: unknown): string | null {
  const contents = (result as { contents?: unknown } | null)?.contents
  if (!contents) return null
  const part = (value: unknown): string => {
    if (typeof value === 'string') return value
    const item = value as { language?: string; value?: string; kind?: string }
    if (item.language) return `\`\`\`${item.language}\n${item.value ?? ''}\n\`\`\``
    return item.value ?? ''
  }
  const text = (Array.isArray(contents) ? contents.map(part) : [part(contents)]).filter((value) => value.trim()).join('\n\n')
  return text.trim() ? text : null
}

/** DocumentSymbol[] (a tree) or SymbolInformation[] (flat), as a tree. */
export function toSymbols(result: unknown): NavSymbol[] {
  const list = Array.isArray(result) ? result : []
  const convert = (item: { name: string; kind: number; detail?: string; range?: LspRange; location?: { range: LspRange }; children?: unknown[] }): NavSymbol => {
    const range = item.range ?? item.location?.range ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }
    return { name: item.name, kind: item.kind, detail: item.detail ?? '', line: range.start.line + 1, column: range.start.character + 1, endLine: range.end.line + 1, endColumn: range.end.character + 1, children: (item.children ?? []).map((child) => convert(child as never)) }
  }
  return list.map((item) => convert(item as never))
}

export function toWorkspaceSymbols(result: unknown, root: string): NavWorkspaceSymbol[] {
  const list = Array.isArray(result) ? result : []
  return list.flatMap((item: { name: string; kind: number; containerName?: string; location?: { uri: string; range?: LspRange } }) =>
    item.location?.uri ? [{ name: item.name, kind: item.kind, container: item.containerName ?? '', location: toLocation(item.location.uri, item.location.range ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, root) }] : []
  )
}

/** One running language server on one worktree. */
class Server {
  state: NavState = 'starting'
  percent: number | null = null
  message: string | null = null
  lastUsed = Date.now()
  connection: RpcConnection | null = null
  private process: ChildProcess | null = null
  private readonly opened = new Set<string>()
  private readonly indexTokens = new Set<string | number>()
  ready: Promise<void>

  constructor(
    readonly place: NavPlace,
    /** The command line that starts it (see launchCommand). */
    private readonly launch: string[],
    private readonly cacheDir: string,
    private readonly includePaths: string[],
    private readonly changed: () => void
  ) {
    this.ready = this.start()
  }

  private set(state: NavState, patch: { percent?: number | null; message?: string | null } = {}): void {
    const before = { state: this.state, percent: this.percent, message: this.message }
    this.state = state
    if ('percent' in patch) this.percent = patch.percent ?? null
    if ('message' in patch) this.message = patch.message ?? null
    // Progress reports come many times a second; the screen only hears of a new state or every 5%.
    const moved = this.percent !== null && (before.percent === null || Math.abs(this.percent - before.percent) >= 5)
    if (before.state !== this.state || before.message !== this.message || moved || (before.percent !== null && this.percent === null)) this.changed()
    else if (!moved && this.percent !== null && before.percent !== null) this.percent = before.percent
  }

  private configuration(): Record<string, unknown> {
    return { files: { exclude: EXCLUDE, maxSize: 5_000_000 }, environment: { includePaths: this.includePaths }, telemetry: { enabled: false } }
  }

  private async start(): Promise<void> {
    const { runner, root, settings } = this.place
    const child = runner.spawn(runner.shell(this.launch.map(shellQuote).join(' ')), { cwd: root })
    this.process = child
    if (!child.stdout || !child.stdin) throw new Error('The language server has no stdio')
    const connection = new RpcConnection(child.stdout, child.stdin, (method, params) => {
      if (method === 'workspace/configuration') {
        return ((params as { items?: { section?: string }[] }).items ?? []).map((item) => (item.section === 'intelephense' ? this.configuration() : null))
      }
      return null
    })
    this.connection = connection
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)))
    child.on('exit', (code) => {
      connection.close(new Error('The language server stopped'))
      if (this.state !== 'idle') this.set('failed', { message: stderr.trim().split('\n').slice(-3).join(' ') || `It stopped (exit code ${code ?? 'unknown'})` })
    })
    child.on('error', (error) => this.set('failed', { message: error.message }))
    connection.onNotification((method, params) => this.notified(method, params))

    const rootUri = pathToUri(root)
    const options =
      settings.server === 'intelephense'
        ? { storagePath: this.cacheDir, globalStoragePath: this.cacheDir, clearCache: false, ...this.configuration() }
        : { 'language_server_phpstan.enabled': false, 'language_server_psalm.enabled': false, 'indexer.enabled_watchers': [], 'indexer.exclude_patterns': ['/vendor/**/Tests/**', '/vendor/**/tests/**', '/.claude/**', '/node_modules/**', '/storage/**'] }
    await connection.request(
      'initialize',
      {
        processId: null,
        clientInfo: { name: 'Eregion' },
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: root.split(/[\\/]/).pop() ?? 'repo' }],
        capabilities: {
          window: { workDoneProgress: true },
          workspace: { configuration: true, workspaceFolders: true, symbol: {} },
          textDocument: { definition: { linkSupport: true }, references: {}, hover: { contentFormat: ['markdown', 'plaintext'] }, documentSymbol: { hierarchicalDocumentSymbolSupport: true } }
        },
        initializationOptions: options
      },
      120_000
    )
    connection.notify('initialized', {})
    if (settings.server === 'intelephense') connection.notify('workspace/didChangeConfiguration', { settings: { intelephense: this.configuration() } })
    this.set('indexing', { percent: null, message: null })
    // A server that never says it's indexing is taken as ready.
    setTimeout(() => {
      if (this.state === 'indexing' && this.indexTokens.size === 0 && this.percent === null) this.set('ready')
    }, 15_000)
  }

  private notified(method: string, params: unknown): void {
    if (method === 'indexingStarted') this.set('indexing', { percent: null })
    else if (method === 'indexingEnded') this.set('ready', { percent: null })
    else if (method === '$/progress') {
      const { token, value } = params as { token: string | number; value: { kind: string; title?: string; message?: string; percentage?: number } }
      if (value.kind === 'begin' && /index/i.test(`${value.title ?? ''} ${value.message ?? ''}`)) {
        this.indexTokens.add(token)
        this.set('indexing', { percent: value.percentage ?? null })
      } else if (value.kind === 'report' && this.indexTokens.has(token)) {
        this.set('indexing', { percent: value.percentage ?? this.percent })
      } else if (value.kind === 'end' && this.indexTokens.delete(token) && this.indexTokens.size === 0) {
        this.set('ready', { percent: null })
      }
    }
  }

  private path(file: string): string {
    return /^([A-Za-z]:[\\/]|\/)/.test(file) ? file : this.place.runner.join(this.place.root, file)
  }

  /** Opens a file with the server before asking about it; files are read-only here, so it's never changed. */
  async open(file: string, language: string): Promise<string> {
    const path = this.path(file)
    const uri = pathToUri(path)
    if (this.opened.has(uri)) return uri
    const text = await this.place.runner.readFile(path)
    if (text === null) throw new Error(`Couldn't read ${file}`)
    this.connection?.notify('textDocument/didOpen', { textDocument: { uri, languageId: language, version: 1, text } })
    this.opened.add(uri)
    // Keep at most 200 files open.
    if (this.opened.size > 200) {
      const oldest = this.opened.values().next().value as string
      this.opened.delete(oldest)
      this.connection?.notify('textDocument/didClose', { textDocument: { uri: oldest } })
    }
    return uri
  }

  async ask<T>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
    await this.ready
    this.lastUsed = Date.now()
    if (!this.connection) throw new Error('The language server isn\'t running')
    return this.connection.request<T>(method, params, timeoutMs)
  }

  async stop(): Promise<void> {
    this.state = 'idle'
    const connection = this.connection
    try {
      if (connection && !connection.isClosed) {
        await connection.request('shutdown', null, 5_000)
        connection.notify('exit', null)
      }
    } catch {
      /* It's stopped below either way. */
    }
    const pid = this.process?.pid
    if (pid) await this.place.runner.killTree(pid).catch(() => undefined)
    this.changed()
  }
}

export interface LanguageServersOptions {
  /** Where servers keep their index, in a runtime: ~/.eregion/lsp-cache. */
  cacheRoot(runner: Runner): Promise<string>
  /** Called when a server's state changes. */
  changed(root: string): void
  /** Servers running at once; the least recently used stops first. */
  max?: number
  /** A server unused this long stops. */
  idleMs?: number
}

/**
 * Language servers for the worktrees being read: started on first use, one per worktree and server, stopped when
 * unused for a while or when too many are running. Each runs through its repo's runner, so a WSL repo's server
 * runs inside WSL with Linux paths.
 */
export class LanguageServers {
  private readonly servers = new Map<string, Server>()
  private readonly prepared = new Map<string, Promise<string | null>>()
  private readonly timer: ReturnType<typeof setInterval>

  constructor(private readonly options: LanguageServersOptions) {
    this.timer = setInterval(() => void this.stopIdle(), 60_000)
    this.timer.unref?.()
  }

  private key(place: NavPlace): string {
    return `${JSON.stringify(place.runner.runtime)}|${place.root}|${place.settings.server}`
  }

  async installed(place: NavPlace): Promise<boolean> {
    return (await launchCommand(place.runner, place.settings)) !== null
  }

  status(place: NavPlace): NavStatus {
    const install = installCommand(place.settings.server)
    if (!place.settings.enabled) return { state: 'off', server: place.settings.server, percent: null, message: null, install }
    const server = this.servers.get(this.key(place))
    if (!server) return { state: 'idle', server: place.settings.server, percent: null, message: null, install }
    return { state: server.state, server: place.settings.server, percent: server.percent, message: server.message, install }
  }

  /** The server for a worktree, started (after its "before indexing" command) if it isn't running. */
  async ensure(place: NavPlace): Promise<Server> {
    if (!place.settings.enabled) throw new Error('Code navigation is off for this repo')
    const key = this.key(place)
    const running = this.servers.get(key)
    if (running && running.state !== 'failed') {
      running.lastUsed = Date.now()
      return running
    }
    const launch = await launchCommand(place.runner, place.settings)
    if (!launch) throw new NotInstalled(place.settings.server)
    const max = this.options.max ?? 2
    const others = [...this.servers.entries()].filter(([other]) => other !== key).sort(([, a], [, b]) => a.lastUsed - b.lastUsed)
    while (others.length >= max) {
      const [oldest, server] = others.shift() as [string, Server]
      this.servers.delete(oldest)
      await server.stop()
    }
    const cacheRoot = await this.options.cacheRoot(place.runner)
    const cacheDir = place.runner.join(cacheRoot, place.settings.server, Buffer.from(place.root).toString('base64url').slice(-60))
    await place.runner.exec(['mkdir', '-p', cacheDir])
    const includePaths = await this.includePaths(place)
    const server = new Server(place, launch, cacheDir, includePaths, () => this.options.changed(place.root))
    this.servers.set(key, server)
    const prepared = await this.prepare(place, server)
    if (prepared) server.message = prepared
    server.ready.catch((error: Error) => {
      server.state = 'failed'
      server.message = error.message
      this.options.changed(place.root)
    })
    return server
  }

  /** The main checkout's vendor folder, for a worktree that has none (and when the repo allows it). */
  private async includePaths(place: NavPlace): Promise<string[]> {
    if (!place.settings.useMainVendor || place.root === place.mainPath) return []
    const { runner } = place
    if (await runner.exists(runner.join(place.root, 'vendor'))) return []
    const main = runner.join(place.mainPath, 'vendor')
    return (await runner.exists(main)) ? [main] : []
  }

  /** Runs the repo's "before indexing" command once per worktree; returns why it failed, if it did. */
  private prepare(place: NavPlace, server: Server): Promise<string | null> {
    const command = place.settings.beforeIndexing.trim()
    if (!command) return Promise.resolve(null)
    const key = `${JSON.stringify(place.runner.runtime)}|${place.root}|${command}`
    if (!this.prepared.has(key)) {
      server.state = 'preparing'
      server.message = command
      this.options.changed(place.root)
      this.prepared.set(
        key,
        place.runner.exec(place.runner.shell(command), { cwd: place.root, timeoutMs: 15 * 60_000 }).then((result) => (result.code === 0 ? null : `"${command}" failed: ${(result.stderr || result.stdout).trim().split('\n').slice(-2).join(' ')}`))
      )
    }
    return this.prepared.get(key) as Promise<string | null>
  }

  async definition(place: NavPlace, file: string, language: string, line: number, column: number): Promise<NavLocation[]> {
    const server = await this.ensure(place)
    const uri = await this.opened(server, file, language)
    return toLocations(await server.ask('textDocument/definition', { textDocument: { uri }, position: { line: line - 1, character: column - 1 } }), place.root)
  }

  async references(place: NavPlace, file: string, language: string, line: number, column: number): Promise<NavLocation[]> {
    const server = await this.ensure(place)
    const uri = await this.opened(server, file, language)
    return toLocations(await server.ask('textDocument/references', { textDocument: { uri }, position: { line: line - 1, character: column - 1 }, context: { includeDeclaration: false } }, 120_000), place.root)
  }

  async hover(place: NavPlace, file: string, language: string, line: number, column: number): Promise<string | null> {
    const server = await this.ensure(place)
    const uri = await this.opened(server, file, language)
    return hoverMarkdown(await server.ask('textDocument/hover', { textDocument: { uri }, position: { line: line - 1, character: column - 1 } }))
  }

  async documentSymbols(place: NavPlace, file: string, language: string): Promise<NavSymbol[]> {
    const server = await this.ensure(place)
    const uri = await this.opened(server, file, language)
    return toSymbols(await server.ask('textDocument/documentSymbol', { textDocument: { uri } }))
  }

  async workspaceSymbols(place: NavPlace, query: string): Promise<NavWorkspaceSymbol[]> {
    const server = await this.ensure(place)
    return toWorkspaceSymbols(await server.ask('workspace/symbol', { query }), place.root).slice(0, 100)
  }

  private async opened(server: Server, file: string, language: string): Promise<string> {
    if (!NAV_LANGUAGES[server.place.settings.server].includes(language)) throw new Error(`${server.place.settings.server} doesn't read ${language}`)
    return server.open(file, language)
  }

  /** Stops the servers of a worktree (when it's removed). */
  async stopFor(root: string): Promise<void> {
    for (const [key, server] of [...this.servers]) {
      if (server.place.root !== root) continue
      this.servers.delete(key)
      await server.stop()
    }
  }

  private async stopIdle(): Promise<void> {
    const idleMs = this.options.idleMs ?? 10 * 60_000
    for (const [key, server] of [...this.servers]) {
      if (Date.now() - server.lastUsed < idleMs) continue
      this.servers.delete(key)
      await server.stop()
      this.options.changed(server.place.root)
    }
  }

  async stopAll(): Promise<void> {
    clearInterval(this.timer)
    await Promise.all([...this.servers.values()].map((server) => server.stop()))
    this.servers.clear()
  }
}

export class NotInstalled extends Error {
  constructor(readonly server: NavServer) {
    super(`${server === 'intelephense' ? 'Intelephense' : 'Phpactor'} isn't installed. Set it up with: ${installCommand(server)}`)
  }
}
