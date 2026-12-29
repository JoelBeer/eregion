import { mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ticketAttention } from '@shared/inbox'
import type { Backend } from './api'
import { insideWsl } from './openUrl'

/** How many of each wait on you. Reviews are null when GitHub couldn't be asked. */
export interface Waiting {
  tickets: number
  reviews: number | null
}

const EVERY_MS = 5 * 60_000
const SETTLE_MS = 5_000
/** Helm calls the tile old after this long without Eregion open. */
const STALE_AFTER_HOURS = 24

const counted = (count: number, thing: string): string => `${count} ${thing}${count === 1 ? '' : 's'}`

/**
 * Eregion's line on Helm, the person's own dashboard. Counts only: never a ticket's text, a repo, a project or
 * anyone's name, because Helm shows it on a screen others can see.
 */
export function helmTile({ tickets, reviews }: Waiting, now: Date): Record<string, unknown> {
  const parts = [...(tickets > 0 ? [counted(tickets, 'ticket')] : []), ...(reviews ? [counted(reviews, 'review')] : [])]
  const waiting = parts.length > 0 ? `${parts.join(' and ')} waiting` : reviews === null ? 'No tickets waiting' : 'Nothing waiting'
  return {
    version: 1,
    id: 'eregion',
    title: 'Eregion',
    kind: 'line',
    updatedAt: now.toISOString(),
    staleAfterHours: STALE_AFTER_HOURS,
    status: parts.length > 0 ? 'info' : 'quiet',
    headline: reviews === null ? `${waiting}. Reviews not checked` : waiting
  }
}

/** Counts what waits on you. Only reads: unlike Home's list, it never saves or replies to anything on GitHub. */
export async function countWaiting(backend: Pick<Backend, 'projects' | 'tickets' | 'engine' | 'api'>): Promise<Waiting> {
  const projects = backend.projects.list()
  const tickets = projects.flatMap(({ id }) => backend.tickets.list(id)).filter((ticket) => ticketAttention(ticket, backend.engine.stage(ticket)?.name ?? ticket.stage) !== null)
  const onGitHub = projects.filter(({ id }) => backend.projects.get(id).repos.some((repo) => repo.githubRepo))
  const requests = await Promise.all(onGitHub.map(({ id }) => backend.api.listReviewRequests(id))).catch(() => null)
  return { tickets: tickets.length, reviews: requests && new Set(requests.flat().map(({ url }) => url)).size }
}

/** Helm's tiles folder, or null when Helm isn't on this computer. Inside WSL it's on the Windows side. */
export async function findHelmTiles(appData: string, windowsUsers = '/mnt/c/Users'): Promise<string | null> {
  const people = insideWsl() ? await readdir(windowsUsers).catch(() => []) : []
  const roots = process.platform === 'win32' ? [appData] : people.map((name) => join(windowsUsers, name, 'AppData', 'Roaming'))
  for (const root of roots) {
    const helm = join(root, 'helm-dashboard')
    if (await stat(helm).then((entry) => entry.isDirectory(), () => false)) return join(helm, 'tiles')
  }
  return null
}

/** Writes the tile whole, so Helm never reads half of one. */
export async function writeHelmTile(folder: string, waiting: Waiting, now: Date): Promise<void> {
  const path = join(folder, 'eregion.json')
  await mkdir(dirname(path), { recursive: true })
  await writeFile(`${path}.tmp`, JSON.stringify(helmTile(waiting, now), null, 2))
  await rename(`${path}.tmp`, path)
}

/** Keeps the tile up to date while Eregion is open. Does nothing where there is no Helm. */
export class HelmTile {
  private timer: ReturnType<typeof setTimeout> | null = null
  private folder: string | null = null

  constructor(
    private readonly find: () => Promise<string | null>,
    private readonly count: () => Promise<Waiting>
  ) {}

  async start(): Promise<void> {
    this.folder = await this.find()
    if (this.folder) this.wait(SETTLE_MS)
  }

  /** Something may have started or stopped waiting. Several changes together make one write. */
  changed(): void {
    if (this.folder) this.wait(SETTLE_MS)
  }

  stop(): void {
    this.folder = null
    if (this.timer) clearTimeout(this.timer)
  }

  private wait(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.write(), ms)
  }

  private async write(): Promise<void> {
    if (!this.folder) return
    await writeHelmTile(this.folder, await this.count(), new Date()).catch((error: Error) => console.error("Helm's tile couldn't be written:", error.message))
    if (this.folder) this.wait(EVERY_MS)
  }
}
