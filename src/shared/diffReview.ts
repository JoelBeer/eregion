import type { ReviewerNoteTag, ViewedState } from './ticketDetail'

/** What a diff is of: a ticket's branches, or a PR or branch you're reviewing (`review:<id>`). */
export type DiffSubject = `ticket:${number}` | `review:${number}`

export function ticketSubject(ticketId: number): DiffSubject {
  return `ticket:${ticketId}`
}

export function reviewSubject(reviewId: number): DiffSubject {
  return `review:${reviewId}`
}

export function parseDiffSubject(subject: string): { kind: 'ticket' | 'review'; id: number } {
  const match = subject.match(/^(ticket|review):(\d+)$/)
  if (!match) throw new Error(`Unknown diff subject "${subject}"`)
  return { kind: match[1] as 'ticket' | 'review', id: Number(match[2]) }
}

/** The blob recorded for a deleted file, which has none on the branch. */
export const DELETED_BLOB = 'deleted'

/** Viewed while the file's blob is still the one you marked viewed; changed once a later commit changes it. */
export function viewedState(markedBlob: string | undefined, blob: string): ViewedState {
  if (markedBlob === undefined) return 'no'
  return markedBlob === blob ? 'yes' : 'changed'
}

const LOCK_FILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'composer.lock',
  'Gemfile.lock',
  'Cargo.lock',
  'poetry.lock',
  'Pipfile.lock',
  'uv.lock',
  'go.sum',
  'mix.lock',
  'Podfile.lock',
  'packages.lock.json',
  'flake.lock'
])

/**
 * The generated-file rule (the Screen specs' "Generated" tag): lock files, minified bundles and source maps,
 * test snapshots, build output at the top of the repo or in Laravel's public/build, and Laravel IDE helper
 * files. `.gitattributes`' linguist-generated is added to this by the main process.
 */
export function isGeneratedPath(path: string): boolean {
  const parts = path.split('/')
  const name = parts.at(-1) ?? path
  if (LOCK_FILES.has(name)) return true
  if (/\.min\.(js|mjs|css)$/.test(name) || /\.(js|mjs|css)\.map$/.test(name)) return true
  if (parts.includes('__snapshots__') || name.endsWith('.snap')) return true
  if (parts.length > 1 && (parts[0] === 'dist' || parts[0] === 'build')) return true
  if (path.startsWith('public/build/')) return true
  if (/^_ide_helper.*\.php$/.test(name) || name === '.phpstorm.meta.php') return true
  return false
}

const NOTE_HEADINGS: Record<string, ReviewerNoteTag> = {
  'start here': 'start-here',
  'worth a second look': 'second-look',
  'safe to skim': 'skim'
}
const NOTE_RANK: Record<ReviewerNoteTag, number> = { 'start-here': 0, 'second-look': 1, skim: 2 }

/**
 * The files reviewer-notes.md names for a repo, in the order it names them, from the backticked paths under its
 * "### Start here", "### Worth a second look" and "### Safe to skim" headings in that repo's "## <repo>" section.
 * A file named under more than one heading keeps the first of Start here, Worth a second look, Safe to skim.
 */
export function reviewerNoteTags(markdown: string, repo: string): Map<string, { tag: ReviewerNoteTag; order: number }> {
  const result = new Map<string, { tag: ReviewerNoteTag; order: number }>()
  let inRepo = false
  let tag: ReviewerNoteTag | null = null
  let order = 0
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const section = line.match(/^##\s+(.+?)\s*$/)
    if (section) {
      inRepo = section[1] === repo
      tag = null
      continue
    }
    if (!inRepo) continue
    const sub = line.match(/^###\s+(.+?)\s*$/)
    if (sub) {
      tag = NOTE_HEADINGS[sub[1].toLowerCase()] ?? null
      continue
    }
    if (!tag) continue
    for (const match of line.matchAll(/`([^`\s]+)`/g)) {
      const path = match[1]
        .replace(/^\.\//, '')
        .replace(/(#L\d+.*|:\d+.*)$/, '')
        .replace(new RegExp(`^${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '')
      if (!/[/.]/.test(path)) continue
      const existing = result.get(path)
      if (existing && NOTE_RANK[existing.tag] <= NOTE_RANK[tag]) continue
      result.set(path, { tag, order: existing?.order ?? order++ })
    }
  }
  return result
}

const LANGUAGES: Record<string, string> = {
  php: 'php',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  vue: 'html',
  md: 'markdown',
  mdx: 'mdx',
  yml: 'yaml',
  yaml: 'yaml',
  xml: 'xml',
  svg: 'xml',
  sql: 'sql',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  cs: 'csharp',
  graphql: 'graphql',
  gql: 'graphql',
  ini: 'ini',
  toml: 'ini',
  twig: 'twig',
  dockerfile: 'dockerfile'
}

/** Monaco's language id for a file, from its name; plain text when there's none. */
export function languageForPath(path: string): string {
  const name = (path.split('/').at(-1) ?? path).toLowerCase()
  if (name.endsWith('.blade.php')) return 'html'
  if (name === 'dockerfile' || name.startsWith('dockerfile.')) return 'dockerfile'
  if (name === '.env' || name.startsWith('.env.')) return 'ini'
  const extension = name.includes('.') ? name.split('.').at(-1) ?? '' : ''
  return LANGUAGES[extension] ?? 'plaintext'
}

export interface TreeFolder<T> {
  /** The folder's path relative to its parent; single-child folders are joined ("src/main/workspace"). */
  name: string
  path: string
  folders: TreeFolder<T>[]
  files: { name: string; item: T }[]
}

/**
 * Groups files into folders for the file tree, folders before files and both sorted by name. A folder whose
 * only content is another folder is joined to it, as GitHub does.
 */
export function buildFileTree<T>(items: T[], pathOf: (item: T) => string): TreeFolder<T> {
  const root: TreeFolder<T> = { name: '', path: '', folders: [], files: [] }
  for (const item of items) {
    const parts = pathOf(item).split('/')
    let folder = root
    for (const part of parts.slice(0, -1)) {
      let next = folder.folders.find((child) => child.name === part)
      if (!next) {
        next = { name: part, path: folder.path ? `${folder.path}/${part}` : part, folders: [], files: [] }
        folder.folders.push(next)
      }
      folder = next
    }
    folder.files.push({ name: parts.at(-1) ?? '', item })
  }
  const tidy = (folder: TreeFolder<T>): TreeFolder<T> => {
    let current = folder
    while (current !== root && current.files.length === 0 && current.folders.length === 1) {
      const only = current.folders[0]
      current = { ...only, name: `${current.name}/${only.name}` }
    }
    return {
      ...current,
      folders: current.folders.map(tidy).sort((a, b) => a.name.localeCompare(b.name)),
      files: [...current.files].sort((a, b) => a.name.localeCompare(b.name))
    }
  }
  return tidy(root)
}

/** Files in the order the tree shows them, so next and previous file follow what you see. */
export function treeOrder<T>(folder: TreeFolder<T>): T[] {
  return [...folder.folders.flatMap((child) => treeOrder(child)), ...folder.files.map((file) => file.item)]
}

export interface DiffGroups<T> {
  /** Files reviewer-notes.md puts under Start here, in its order. */
  startHere: T[]
  /** Everything else worth reading, as a folder tree. */
  tree: TreeFolder<T>
  /** Files the notes say are safe to skim. */
  skim: T[]
  /** Generated files: collapsed, and not counted in viewed progress. */
  generated: T[]
}

/**
 * How the file tree groups a repo's files: Start here first, then the rest by folder, then Safe to skim, then
 * Generated. A generated file stays in Generated even when the notes name it.
 */
export function diffGroups<T extends { path: string; generated: boolean; note: { tag: ReviewerNoteTag; order: number } | null }>(files: T[]): DiffGroups<T> {
  const generated = files.filter((file) => file.generated)
  const rest = files.filter((file) => !file.generated)
  const startHere = rest.filter((file) => file.note?.tag === 'start-here').sort((a, b) => (a.note?.order ?? 0) - (b.note?.order ?? 0))
  const skim = rest.filter((file) => file.note?.tag === 'skim').sort((a, b) => a.path.localeCompare(b.path))
  const tree = buildFileTree(
    rest.filter((file) => file.note?.tag !== 'start-here' && file.note?.tag !== 'skim'),
    (file) => file.path
  )
  return { startHere, tree, skim, generated: generated.sort((a, b) => a.path.localeCompare(b.path)) }
}

/** The files in the order the tree shows them, which next and previous file follow. */
export function groupsOrder<T>(groups: DiffGroups<T>): T[] {
  return [...groups.startHere, ...treeOrder(groups.tree), ...groups.skim, ...groups.generated]
}
