import { describe, expect, it } from 'vitest'
import type { Project } from '@shared/model'
import type { TicketParent } from '@shared/tickets'
import { openDatabase } from '../db'
import { ProjectStore } from '../projects/store'
import type { Runner } from '../runner/types'
import { ParentPrs } from './parentPrs'
import { TicketStore } from './stores'

function setup(parent: TicketParent, unfinished: string[] = []) {
  const db = openDatabase(':memory:')
  const projects = new ProjectStore(db)
  const tickets = new TicketStore(db)
  const project = projects.create('Oathbound')
  projects.addRepo(project.id, { name: 'app', path: '/work/app', runtime: 'native', defaultBranch: 'main' })
  const created: { base: string; branch: string; title: string }[] = []
  const notices: string[] = []
  const parentPrs = new ParentPrs({
    db,
    tickets,
    projects,
    github: { createPr: async (_runner, _cwd, options) => (created.push(options), `https://github.com/x/app/pull/${created.length}`) },
    runnerFor: () => ({}) as Runner,
    unfinishedChildren: async () => unfinished,
    notify: (title) => notices.push(title)
  })
  const slice = (key: string, stage: string) => {
    const ticket = tickets.create({ projectId: project.id, key, title: `Slice ${key}`, linearId: `id-${key}`, linear: { parent } })
    return tickets.update(ticket.id, { stage, baseBranches: { app: 'oath-40-guild-invites' } })
  }
  return { parentPrs, tickets, project: projects.get(project.id) as Project, slice, created, notices }
}

const mine: TicketParent = { id: 'id-OATH-40', key: 'OATH-40', title: 'Guild invites', url: 'https://linear.app/x/OATH-40', mine: true }

describe('ParentPrs', () => {
  it('does nothing while one of your slices is still in progress', async () => {
    const { parentPrs, slice, created, notices } = setup(mine)
    slice('OATH-42', 'build')
    await parentPrs.ticketDone(slice('OATH-41', 'done'))
    expect(created).toEqual([])
    expect(notices).toEqual([])
  })

  it('opens the pull request when the last slice finishes, and not again', async () => {
    const { parentPrs, slice, created, notices } = setup(mine)
    slice('OATH-41', 'done')
    const last = slice('OATH-42', 'done')
    await parentPrs.ticketDone(last)
    await parentPrs.ticketDone(last)
    expect(created).toEqual([expect.objectContaining({ base: 'main', branch: 'oath-40-guild-invites', title: 'OATH-40: Guild invites' })])
    expect(notices).toEqual(['OATH-40 is ready for main'])
  })

  it("waits while the parent has other sub-issues unfinished in the tracker, not counting ones done here", async () => {
    const { parentPrs, slice, created, tickets } = setup(mine, ['OATH-42', 'OATH-50'])
    const last = slice('OATH-42', 'done')
    await parentPrs.ticketDone(last)
    expect(created).toEqual([])
    expect(tickets.logEntries(last.id).at(-1)?.message).toContain('(OATH-50)')
  })

  it("says your slices are done for someone else's parent, and opens nothing", async () => {
    const { parentPrs, slice, created, notices } = setup({ ...mine, mine: false })
    const last = slice('OATH-41', 'done')
    await parentPrs.ticketDone(last)
    expect(created).toEqual([])
    expect(notices).toEqual(['Your slices of OATH-40 are done'])
  })
})
