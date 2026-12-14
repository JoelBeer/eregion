import { homedir } from 'node:os'
import type { Project, Repo } from '@shared/model'
import { reviewSlug, type Review } from '@shared/reviews'
import type { TerminalPlace } from '@shared/terminal'
import type { TicketStore } from '../pipeline/stores'
import { runnerForRuntimeId } from '../projects/detect'
import type { ProjectStore } from '../projects/store'
import type { ReviewStore } from '../reviews/store'
import { NativeRunner } from '../runner/native'
import type { Workspaces } from '../workspace/workspaces'
import type { ResolvedPlace } from './manager'

export interface PlaceDeps {
  projects: ProjectStore
  tickets: TicketStore
  reviews: ReviewStore
  workspaces: Workspaces
}

function reviewTarget(review: Review): { prNumber: number } | { branch: string } {
  return review.kind === 'pr' && review.prNumber !== null ? { prNumber: review.prNumber } : { branch: review.headRef }
}

/**
 * Finds the folder for a place: a ticket's worktree while its environment is up (else that repo's checkout), a
 * review's worktree, a repo's checkout, a project's first repo, or your home folder. Each in the repo's runtime, so
 * a WSL repo's terminal runs inside WSL. A folder that isn't there falls back to the repo's checkout.
 */
export function placeResolver(deps: PlaceDeps): { resolve(place: TerminalPlace): Promise<ResolvedPlace>; places(place: TerminalPlace): Promise<Array<{ label: string; place: TerminalPlace }>> } {
  const checkout = (repo: Repo): ResolvedPlace => ({ runner: runnerForRuntimeId(repo.runtime), cwd: repo.path, label: repo.name })
  const home = (): ResolvedPlace => ({ runner: new NativeRunner(), cwd: homedir(), label: '~' })
  const firstRepo = (project: Project): ResolvedPlace => (project.repos[0] ? checkout(project.repos[0]) : home())
  const existing = async (where: ResolvedPlace, fallback: ResolvedPlace): Promise<ResolvedPlace> => ((await where.runner.exists(where.cwd)) ? where : fallback)

  const resolve = async (place: TerminalPlace): Promise<ResolvedPlace> => {
    switch (place.kind) {
      case 'home':
        return home()
      case 'project':
        return firstRepo(deps.projects.get(place.projectId))
      case 'repo':
        return existing(checkout(deps.projects.repo(place.repoId)), home())
      case 'review': {
        const review = deps.reviews.get(place.reviewId)
        const project = deps.projects.get(review.projectId)
        const repo = deps.projects.repo(review.repoId)
        const path = await deps.workspaces.reviewWorktreePath(project, repo, reviewSlug(repo.name, reviewTarget(review)))
        const label = `Review · ${repo.name} ${review.kind === 'pr' && review.prNumber !== null ? `#${review.prNumber}` : review.headRef}`
        return existing({ runner: runnerForRuntimeId(repo.runtime), cwd: path, label }, checkout(repo))
      }
      case 'ticket': {
        const ticket = deps.tickets.get(place.ticketId)
        const project = deps.projects.get(ticket.projectId)
        const repo =
          project.repos.find((item) => item.id === place.repoId) ?? project.repos.find((item) => ticket.affectedRepos.includes(item.name)) ?? project.repos[0]
        if (!repo) return home()
        const environment = deps.workspaces.get(`ticket:${ticket.id}`)
        const up = environment && environment.phase !== 'torn-down' ? environment.repos.find((item) => item.repoId === repo.id) : undefined
        if (!up) return existing(checkout(repo), home())
        return existing({ runner: runnerForRuntimeId(repo.runtime), cwd: up.path, label: `${ticket.key} · ${repo.name}` }, checkout(repo))
      }
    }
  }

  const places = async (place: TerminalPlace): Promise<Array<{ label: string; place: TerminalPlace }>> => {
    const choices: Array<{ label: string; place: TerminalPlace }> = []
    let projectId: number | null = null
    if (place.kind === 'ticket') {
      const ticket = deps.tickets.get(place.ticketId)
      projectId = ticket.projectId
      const environment = deps.workspaces.get(`ticket:${ticket.id}`)
      if (environment && environment.phase !== 'torn-down') {
        for (const repo of environment.repos) choices.push({ label: `${ticket.key} · ${repo.name}`, place: { kind: 'ticket', ticketId: ticket.id, repoId: repo.repoId } })
      }
    } else if (place.kind === 'review') {
      const review = deps.reviews.get(place.reviewId)
      projectId = review.projectId
      choices.push({ label: (await resolve(place)).label, place })
    } else if (place.kind === 'repo') projectId = deps.projects.repo(place.repoId).projectId
    else if (place.kind === 'project') projectId = place.projectId
    if (projectId !== null) for (const repo of deps.projects.get(projectId).repos) choices.push({ label: repo.name, place: { kind: 'repo', repoId: repo.id } })
    choices.push({ label: 'Home folder (~)', place: { kind: 'home' } })
    return choices
  }

  return { resolve, places }
}
