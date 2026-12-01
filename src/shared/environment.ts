/** Live state of one ticket environment (or a project's test run), pushed to screens as it changes. */

export type EnvironmentPhase = 'setting-up' | 'ready' | 'failed' | 'tearing-down' | 'torn-down' | 'teardown-failed'

export type EnvironmentStepStatus = 'running' | 'done' | 'skipped' | 'failed' | 'failed-continued'

export interface EnvironmentStep {
  label: string
  status: EnvironmentStepStatus
  output: string
  durationMs?: number
}

export interface EnvironmentRepo {
  repoId: number
  name: string
  /** The worktree, inside the repo's runtime. */
  path: string
  /** The ticket branch, or null when the repo is detached at the base branch (read-only for this ticket). */
  branch: string | null
  steps: EnvironmentStep[]
  teardown: EnvironmentStep[]
}

export type ServiceState = 'starting' | 'ready' | 'failed' | 'stopped'

export interface EnvironmentService {
  repoName: string
  name: string
  state: ServiceState
  openUrl: string | null
  log: string[]
}

export interface Environment {
  /** `ticket:<id>` for a ticket, `test:<projectId>` for a project's test run. */
  key: string
  projectId: number
  ticketKey: string
  slot: number
  phase: EnvironmentPhase
  error: string | null
  /** Resolved project variables for this ticket, e.g. app_port = 8101. */
  values: Record<string, string>
  repos: EnvironmentRepo[]
  services: EnvironmentService[]
}

export type EnvironmentLight = 'green' | 'amber' | 'red'

/**
 * The environment's state as one light. Green: set up, and every service is running. Amber: something is on its
 * way (setting up, tearing down, a service starting) or only some services are running. Red: nothing is running,
 * or setup or a service failed.
 */
export function environmentLight(environment: Environment | null): { light: EnvironmentLight; label: string } {
  if (!environment || environment.phase === 'torn-down') return { light: 'red', label: 'Not running' }
  if (environment.phase === 'failed') return { light: 'red', label: 'Setup failed' }
  if (environment.phase === 'teardown-failed') return { light: 'red', label: 'Teardown failed' }
  if (environment.phase === 'setting-up') return { light: 'amber', label: 'Setting up' }
  if (environment.phase === 'tearing-down') return { light: 'amber', label: 'Tearing down' }
  const states = environment.services.map((service) => service.state)
  const failed = states.filter((state) => state === 'failed').length
  if (failed > 0) return { light: 'red', label: failed === 1 ? 'A service failed' : `${failed} services failed` }
  if (states.includes('starting')) return { light: 'amber', label: 'Services starting' }
  const ready = states.filter((state) => state === 'ready').length
  if (states.length === 0) return { light: 'green', label: 'Set up' }
  if (ready === 0) return { light: 'red', label: 'Services stopped' }
  if (ready < states.length) return { light: 'amber', label: `${ready} of ${states.length} services running` }
  return { light: 'green', label: 'Running' }
}

export function serviceKey(environmentKey: string, repoName: string, serviceName: string): string {
  return `${environmentKey}|${repoName}|${serviceName}`
}
