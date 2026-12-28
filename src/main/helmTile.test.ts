import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Backend } from './api'
import { countWaiting, findHelmTiles, helmTile, HelmTile, writeHelmTile } from './helmTile'

const now = new Date('2026-12-28T12:00:00Z')

describe("Helm's tile", () => {
  let folder: string
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'eregion-helm-'))
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(folder, { recursive: true })
  })

  it.each([
    [{ tickets: 0, reviews: 0 }, 'Nothing waiting', 'quiet'],
    [{ tickets: 1, reviews: 0 }, '1 ticket waiting', 'info'],
    [{ tickets: 0, reviews: 2 }, '2 reviews waiting', 'info'],
    [{ tickets: 3, reviews: 1 }, '3 tickets and 1 review waiting', 'info'],
    [{ tickets: 2, reviews: null }, '2 tickets waiting. Reviews not checked', 'info'],
    [{ tickets: 0, reviews: null }, 'No tickets waiting. Reviews not checked', 'quiet']
  ])('says %o as "%s"', (waiting, headline, status) => {
    expect(helmTile(waiting, now)).toMatchObject({ headline, status })
  })

  const backend = (listReviewRequests: () => Promise<unknown>): Backend =>
    ({
      projects: { list: () => [{ id: 1 }, { id: 2 }], get: () => ({ repos: [{ githubRepo: 'client/secret' }] }) },
      tickets: {
        list: (id: number) =>
          id === 1
            ? [
                { key: 'SECRET-1', title: 'Client name', stage: 'plan', status: 'needs_you', waitingFor: 'answers' },
                { key: 'SECRET-2', title: 'Client name', stage: 'build', status: 'running', waitingFor: null },
                { key: 'SECRET-3', title: 'Client name', stage: 'backlog', status: 'idle', waitingFor: null }
              ]
            : []
      },
      engine: { stage: () => ({ name: 'Plan' }) },
      api: { listReviewRequests }
    }) as unknown as Backend

  it('counts tickets that wait and each review once, and writes nothing but counts', async () => {
    const waiting = await countWaiting(backend(async () => [{ url: 'https://github.com/client/secret/pull/4', title: 'Client name' }]))
    expect(waiting).toEqual({ tickets: 1, reviews: 1 })
    await writeHelmTile(join(folder, 'tiles'), waiting, now)
    const text = await readFile(join(folder, 'tiles', 'eregion.json'), 'utf8')
    expect(text).not.toMatch(/secret|client/i)
    expect(await readdir(join(folder, 'tiles'))).toEqual(['eregion.json'])
  })

  it("still counts tickets when GitHub can't be asked", async () => {
    expect(await countWaiting(backend(() => Promise.reject(new Error('offline'))))).toEqual({ tickets: 1, reviews: null })
  })

  it.runIf(process.platform === 'linux')('finds Helm on the Windows side, and only where it has been used', async () => {
    vi.stubEnv('WSL_DISTRO_NAME', 'Ubuntu')
    await mkdir(join(folder, 'Public'))
    expect(await findHelmTiles('', folder)).toBeNull()
    await mkdir(join(folder, 'someone', 'AppData', 'Roaming', 'helm-dashboard'), { recursive: true })
    expect(await findHelmTiles('', folder)).toBe(join(folder, 'someone', 'AppData', 'Roaming', 'helm-dashboard', 'tiles'))
  })

  it('makes one write out of several changes, and none once stopped', async () => {
    vi.useFakeTimers()
    const count = vi.fn(async () => ({ tickets: 1, reviews: 0 }))
    const tile = new HelmTile(async () => folder, count)
    await tile.start()
    tile.changed()
    tile.changed()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(count).toHaveBeenCalledTimes(1)
    tile.stop()
    tile.changed()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(count).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
    await vi.waitFor(async () => expect(await readdir(folder)).toEqual(['eregion.json']))
  })
})
