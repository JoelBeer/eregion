import { useEffect, useState } from 'react'

export const SETUP_STEPS = ['repos', 'variables', 'setup', 'services', 'pipeline', 'integrations', 'test'] as const
export type SetupStep = (typeof SETUP_STEPS)[number]

export const SETUP_STEP_LABELS: Record<SetupStep, string> = {
  repos: 'Repos',
  variables: 'Variables',
  setup: 'Setup',
  services: 'Services and teardown',
  pipeline: 'Pipeline',
  integrations: 'Tickets and code',
  test: 'Test run'
}

export const TICKET_TABS = ['conversation', 'proof', 'outputs', 'diff', 'git', 'log'] as const
export type TicketTab = (typeof TICKET_TABS)[number]

export type Route =
  | { name: 'home' }
  | { name: 'welcome' }
  | { name: 'projects' }
  | { name: 'new-project' }
  | { name: 'setup'; projectId: number; step: SetupStep }
  | { name: 'board'; projectId: number }
  | { name: 'ticket'; projectId: number; ticketId: number; tab: TicketTab; thread?: string | null }
  | { name: 'settings'; tab: string }
  | { name: 'costs'; projectId: number }
  | { name: 'forge'; projectId: number; chatId: number | null }
  | { name: 'reviews'; projectId: number }
  | { name: 'review'; projectId: number; reviewId: number }
  | { name: 'git'; projectId: number; repoId: number | null }
  | { name: 'git-compare'; projectId: number; repoId: number; from: string; to: string }
  /** The Files screen: a repo's files at a branch, tag or commit (null: your checkout's). */
  | { name: 'files'; projectId: number; repoId: number | null; ref: string | null }
  | { name: 'crew'; view: 'list' | 'new' | 'catalogue' | 'edit'; id: number | null }

export function parseRoute(hash: string): Route {
  // What follows a ? is for the screen itself (Send to Build's preselected comments), not the route.
  const parts = hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean)
  const id = Number(parts[1])
  switch (parts[0]) {
    case 'projects':
      if (parts[1] === 'new') return { name: 'new-project' }
      if (Number.isInteger(id) && parts[2] === 'setup') {
        const step = SETUP_STEPS.includes(parts[3] as SetupStep) ? (parts[3] as SetupStep) : 'repos'
        return { name: 'setup', projectId: id, step }
      }
      if (Number.isInteger(id) && parts[2] === 'board') return { name: 'board', projectId: id }
      if (Number.isInteger(id) && parts[2] === 'costs') return { name: 'costs', projectId: id }
      if (Number.isInteger(id) && parts[2] === 'reviews') {
        const reviewId = Number(parts[3])
        return parts[3] && Number.isInteger(reviewId) ? { name: 'review', projectId: id, reviewId } : { name: 'reviews', projectId: id }
      }
      if (Number.isInteger(id) && parts[2] === 'git') {
        const repoId = Number(parts[3])
        if (parts[3] && Number.isInteger(repoId) && parts[4] === 'compare' && parts[5] && parts[6]) {
          return { name: 'git-compare', projectId: id, repoId, from: decodeURIComponent(parts[5]), to: decodeURIComponent(parts[6]) }
        }
        return { name: 'git', projectId: id, repoId: parts[3] && Number.isInteger(repoId) ? repoId : null }
      }
      if (Number.isInteger(id) && parts[2] === 'files') {
        const repoId = Number(parts[3])
        const hasRepo = Boolean(parts[3]) && Number.isInteger(repoId)
        return { name: 'files', projectId: id, repoId: hasRepo ? repoId : null, ref: hasRepo && parts[4] ? decodeURIComponent(parts[4]) : null }
      }
      if (Number.isInteger(id) && parts[2] === 'forge') return { name: 'forge', projectId: id, chatId: Number.isInteger(Number(parts[3])) && parts[3] ? Number(parts[3]) : null }
      if (Number.isInteger(id) && parts[2] === 'tickets' && Number.isInteger(Number(parts[3]))) {
        const tab = TICKET_TABS.includes(parts[4] as TicketTab) ? (parts[4] as TicketTab) : 'conversation'
        return { name: 'ticket', projectId: id, ticketId: Number(parts[3]), tab, thread: tab === 'diff' && parts[5] ? decodeURIComponent(parts[5]) : null }
      }
      return { name: 'projects' }
    case 'settings':
      return { name: 'settings', tab: parts[1] ?? 'integrations' }
    case 'crew':
      if (parts[1] === 'new') return { name: 'crew', view: 'new', id: null }
      if (parts[1] === 'catalogue') return { name: 'crew', view: 'catalogue', id: null }
      if (Number.isInteger(id) && parts[1]) return { name: 'crew', view: 'edit', id }
      return { name: 'crew', view: 'list', id: null }
    case 'welcome':
      return { name: 'welcome' }
    default:
      return { name: 'home' }
  }
}

export function href(route: Route): string {
  switch (route.name) {
    case 'home':
      return '#/home'
    case 'welcome':
      return '#/welcome'
    case 'projects':
      return '#/projects'
    case 'new-project':
      return '#/projects/new'
    case 'setup':
      return `#/projects/${route.projectId}/setup/${route.step}`
    case 'board':
      return `#/projects/${route.projectId}/board`
    case 'ticket':
      return `#/projects/${route.projectId}/tickets/${route.ticketId}/${route.tab}${route.tab === 'diff' && route.thread ? `/${encodeURIComponent(route.thread)}` : ''}`
    case 'settings':
      return `#/settings/${route.tab}`
    case 'costs':
      return `#/projects/${route.projectId}/costs`
    case 'reviews':
      return `#/projects/${route.projectId}/reviews`
    case 'review':
      return `#/projects/${route.projectId}/reviews/${route.reviewId}`
    case 'git':
      return `#/projects/${route.projectId}/git${route.repoId ? `/${route.repoId}` : ''}`
    case 'git-compare':
      return `#/projects/${route.projectId}/git/${route.repoId}/compare/${encodeURIComponent(route.from)}/${encodeURIComponent(route.to)}`
    case 'files':
      return `#/projects/${route.projectId}/files${route.repoId ? `/${route.repoId}${route.ref ? `/${encodeURIComponent(route.ref)}` : ''}` : ''}`
    case 'forge':
      return `#/projects/${route.projectId}/forge${route.chatId ? `/${route.chatId}` : ''}`
    case 'crew':
      return route.view === 'edit' ? `#/crew/${route.id}` : route.view === 'list' ? '#/crew' : `#/crew/${route.view}`
  }
}

export function navigate(route: Route): void {
  window.location.hash = href(route)
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash))
  useEffect(() => {
    const onChange = (): void => setRoute(parseRoute(window.location.hash))
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}
