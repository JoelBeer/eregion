import { describe, expect, it } from 'vitest'
import type { EregionEvent } from '@shared/api'
import { TAG_COLOURS } from '@shared/tags'
import { createApi, type Host } from '../api'
import { openDatabase } from '../db'
import { TicketStore } from '../pipeline/stores'
import { commitSubject, compareSubject } from '@shared/git'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { git, makeRepo } from '../testing/git'

function fakeHost(): Host {
  const events: EregionEvent[] = []
  return {
    appVersion: '0.1.0',
    databasePath: ':memory:',
    pickFolder: async () => null,
    pickSaveFile: async () => null,
    pickOpenFile: async () => null,
    openExternal: async () => undefined,
    emit: (event) => events.push(event)
  }
}

describe.skipIf(process.platform === 'win32')('git API', () => {
  it('colours a family once for the whole project, across its repos', async () => {
    const api = createApi(openDatabase(':memory:'), fakeHost())
    const project = await api.createProject('Word Magic')
    const first = await makeRepo({ 'a.txt': 'one\n' })
    const second = await makeRepo({ 'a.txt': 'one\n' })
    git(first.clone, 'tag', 'v1.54.6')
    git(first.clone, 'tag', 'v1.54.7')
    git(first.clone, 'tag', 'p1.54.6')
    git(second.clone, 'tag', 'p2.0.0')
    git(second.clone, 'tag', 'latest')
    const api1 = await api.addRepo(project.id, { name: 'api', path: first.clone, runtime: 'native', defaultBranch: 'main' })
    const web = await api.addRepo(project.id, { name: 'web', path: second.clone, runtime: 'native', defaultBranch: 'main' })

    const refs = await api.getGitRefs(api1.id)
    expect(refs.branch).toBe('main')
    expect(refs.families.map((family) => [family.family, family.count])).toEqual([
      ['v…', 2],
      ['p…', 1]
    ])
    expect(refs.releaseFamily).toBe('v…')
    expect(refs.releaseFamilyChosen).toBe(false)
    const colourOf = new Map(refs.families.map((family) => [family.family, family.colour]))
    expect(new Set(colourOf.values()).size).toBe(2)

    const webRefs = await api.getGitRefs(web.id)
    const webColours = new Map(webRefs.families.map((family) => [family.family, family.colour]))
    expect(webColours.get('p…')).toBe(colourOf.get('p…'))
    expect(webColours.get('latest')).not.toBe(colourOf.get('v…'))
    expect(webColours.get('latest')).not.toBe(colourOf.get('p…'))

    await api.setTagFamilyColour(project.id, 'p…', 'lilac')
    expect((await api.getGitRefs(web.id)).families.find((family) => family.family === 'p…')).toMatchObject({ colour: 'lilac', chosen: true })
    expect((await api.listTagFamilies(project.id)).map((family) => family.family)).toEqual(expect.arrayContaining(['v…', 'p…', 'latest']))
    expect(TAG_COLOURS).toContain(colourOf.get('v…'))

    await api.setReleaseFamily(api1.id, 'p…')
    expect(await api.getGitRefs(api1.id)).toMatchObject({ releaseFamily: 'p…', releaseFamilyChosen: true })
  })

  it('compares two tags, diffs a commit, and places a ticket branch', async () => {
    const db = openDatabase(':memory:')
    const api = createApi(db, fakeHost())
    const project = await api.createProject('Word Magic')
    const { clone } = await makeRepo({ 'a.txt': 'one\n' })
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com']]) git(clone, 'config', key, value)
    const repo = await api.addRepo(project.id, { name: 'api', path: clone, runtime: 'native', defaultBranch: 'main' })
    const ticket = await api.createTicket(project.id, 'Invoices', '')
    new TicketStore(db).update(ticket.id, { branch: 'wm-1-invoices', affectedRepos: ['api'] })
    git(clone, 'tag', 'v1.0.0')
    git(clone, 'push', 'origin', 'v1.0.0')

    git(clone, 'switch', '-c', 'wm-1-invoices')
    await writeFile(join(clone, 'b.txt'), 'two\n')
    git(clone, 'add', '-A')
    git(clone, 'commit', '-m', `${ticket.key}: Add invoices (build pass 1)`)
    git(clone, 'switch', 'main')
    await writeFile(join(clone, 'c.txt'), 'base\n')
    git(clone, 'add', '-A')
    git(clone, 'commit', '-m', 'Meanwhile on main')
    git(clone, 'push', 'origin', 'main')

    const [placed] = await api.getTicketGit(ticket.id)
    expect(placed).toMatchObject({ repo: 'api', base: 'origin/main', branch: 'wm-1-invoices', error: null, since: 'v1.0.0', baseAhead: 1 })
    // Commits made in the same second can come in either order; the branch point is always last.
    expect(placed.commits.map((item) => [item.side, item.stage])).toEqual(expect.arrayContaining([['base', null], ['branch', 'Build pass 1']]))
    expect(placed.commits.at(-1)?.side).toBe('point')
    expect(placed.commits).toHaveLength(3)

    git(clone, 'merge', '--no-ff', '-m', 'Merge pull request #7 from acme/wm-1-invoices', 'wm-1-invoices')
    git(clone, 'tag', 'v1.0.1')

    const compare = await api.getGitCompare(repo.id, 'v1.0.0', 'v1.0.1')
    expect(compare).toMatchObject({ commitCount: 3, truncated: false, filesChanged: 2, githubError: null })
    expect(compare.pullRequests).toEqual([{ number: 7, title: 'Merged from acme/wm-1-invoices', author: null, url: null, ticketId: null, ticketKey: null }])
    expect(compare.tickets).toEqual([{ id: ticket.id, key: ticket.key, title: 'Invoices' }])
    const [diff] = await api.getGitDiff(compareSubject(repo.id, 'v1.0.0', 'v1.0.1'))
    expect(diff.files.map((file) => [file.path, file.status])).toEqual([
      ['b.txt', 'added'],
      ['c.txt', 'added']
    ])
    const file = await api.getDiffFile(compareSubject(repo.id, 'v1.0.0', 'v1.0.1'), 'api', 'b.txt', null)
    expect(file).toMatchObject({ original: null, modified: 'two\n' })

    // The first commit diffs against nothing.
    const first = git(clone, 'rev-parse', 'v1.0.0')
    const [initial] = await api.getGitDiff(commitSubject(repo.id, first))
    expect(initial.files.map((item) => item.path)).toEqual(['a.txt'])
    await expect(api.navStatus(commitSubject(repo.id, first), 'api')).rejects.toThrow('Following the code needs a worktree')

  })
})
