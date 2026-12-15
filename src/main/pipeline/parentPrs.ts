import type { Project } from '@shared/model'
import { parentBranchName } from '@shared/subIssues'
import type { Ticket, TicketParent } from '@shared/tickets'
import { getSetting, setSetting, type Db } from '../db'
import type { GitHub } from '../integrations/github'
import type { ProjectStore } from '../projects/store'
import type { RunnerFor } from '../runner/types'
import type { TicketStore } from './stores'

export interface ParentPrsDeps {
  db: Db
  tickets: TicketStore
  projects: ProjectStore
  github: Pick<GitHub, 'createPr'>
  runnerFor: RunnerFor
  /** The parent's sub-issues in the tracker that aren't finished, whoever they're assigned to. */
  unfinishedChildren: (project: Project, parentId: string) => Promise<string[]>
  notify: (title: string, body: string) => void
}

/** Where the URL of a parent's pull request to main is kept, so it is only ever opened once per repo. */
const recordKey = (projectId: number, parentId: string, repoId: number): string => `parentPr.${projectId}.${parentId}.${repoId}`

/**
 * What happens when the last of your sub-issues of a parent is done. For a parent that's yours, once every one of
 * its sub-issues is finished in the tracker, Eregion opens one pull request per repo from the parent's branch to
 * the default branch. For someone else's parent, it says your slices are done and leaves the pull request to them.
 */
export class ParentPrs {
  constructor(private readonly deps: ParentPrsDeps) {}

  /** The URL of the parent's pull request in a repo, once opened. */
  opened(projectId: number, parentId: string, repoId: number): string | null {
    return getSetting<string | null>(this.deps.db, recordKey(projectId, parentId, repoId), null)
  }

  async ticketDone(ticket: Ticket): Promise<void> {
    const parent = ticket.linear.parent
    if (!parent) return
    const slices = this.deps.tickets.list(ticket.projectId).filter((item) => item.linear.parent?.id === parent.id)
    if (slices.some((item) => item.stage !== 'done')) return
    if (!parent.mine) {
      for (const slice of slices) this.deps.tickets.log(slice.id, 'source', `All your slices of ${parent.key} are done. ${parent.key} isn't assigned to you, so its pull request to main is left to its owner.`)
      this.deps.notify(`Your slices of ${parent.key} are done`, parent.title)
      return
    }
    const project = this.deps.projects.get(ticket.projectId)
    // A slice done here may not be marked finished in the tracker yet: Eregion's word counts for its own tickets.
    const left = (await this.deps.unfinishedChildren(project, parent.id)).filter((key) => !slices.some((slice) => slice.key === key))
    if (left.length > 0) {
      this.deps.tickets.log(ticket.id, 'source', `${parent.key} still has ${left.length === 1 ? 'a sub-issue' : `${left.length} sub-issues`} to finish (${left.join(', ')}) before its pull request to main`)
      return
    }
    await this.openParentPrs(project, parent, slices)
  }

  private async openParentPrs(project: Project, parent: TicketParent, slices: Ticket[]): Promise<void> {
    const branch = parentBranchName(parent)
    for (const repo of project.repos) {
      if (!slices.some((slice) => slice.baseBranches[repo.name] === branch)) continue
      if (this.opened(project.id, parent.id, repo.id)) continue
      const body = [`Brings the slices of [${parent.key}](${parent.url}) into ${repo.defaultBranch}:`, '', ...slices.map((slice) => `- ${slice.key}: ${slice.title}`)].join('\n')
      try {
        const url = await this.deps.github.createPr(this.deps.runnerFor(repo.runtime, project), repo.path, { base: repo.defaultBranch, branch, title: `${parent.key}: ${parent.title}`, body, draft: project.github.draft !== false })
        setSetting(this.deps.db, recordKey(project.id, parent.id, repo.id), url)
        for (const slice of slices) this.deps.tickets.log(slice.id, 'github', `Opened ${repo.name}'s pull request for ${parent.key} from ${branch} to ${repo.defaultBranch}: ${url}`)
        this.deps.notify(`${parent.key} is ready for main`, `Opened ${repo.name}'s pull request from ${branch}`)
      } catch (error) {
        for (const slice of slices) this.deps.tickets.log(slice.id, 'warning', `Couldn't open ${repo.name}'s pull request for ${parent.key}: ${(error as Error).message}`)
      }
    }
  }
}
