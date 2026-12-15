import type { Environment, EnvironmentRepo, EnvironmentStep } from '@shared/environment'
import { serviceKey } from '@shared/environment'
import type { Project, Repo } from '@shared/model'
import { FILTERS } from '@shared/template'
import { runnerForRuntimeId } from '../projects/detect'
import type { ProjectStore } from '../projects/store'
import { recipeContext, type TicketValues } from '../recipe/context'
import type { RunningService, ServiceManager } from '../recipe/services'
import { runSteps, type StepResult } from '../recipe/steps'
import type { Runner } from '../runner'
import type { RunnerFor } from '../runner/types'
import { ticketBase } from '@shared/subIssues'
import { baseRef, branchExists, ensureWorktree, gitIn, parentBase, removeWorktree, updateFromBase as bringInBase } from './git'

export interface WorkspaceTicket extends TicketValues {
  /** Repos the plan changes. They get the ticket branch; the rest stay detached at the base branch. */
  affectedRepoIds: number[]
  /** Bases already chosen for the ticket branch, by repo name (Ticket.baseBranches). */
  baseBranches?: Record<string, string>
  /** A sub-issue's parent: its feature branch, and whether it's yours (only then may Eregion create the branch). */
  parent?: { branch: string; mine: boolean } | null
}

export interface WorkspaceOptions {
  /** Called for every log line worth keeping with the ticket. */
  log?: (kind: string, message: string) => void
  /** Called when a repo's ticket branch is first given a base other than the default branch, to keep it on the ticket. */
  onBase?: (repoName: string, branch: string) => void
  /** Delete the ticket branch at teardown (used by the test run). */
  deleteBranch?: boolean
}

function stepFrom(result: Partial<StepResult> & { label: string }): EnvironmentStep {
  return { label: result.label, status: result.status ?? 'running', output: result.output ?? '', durationMs: result.durationMs }
}

/**
 * Creates and removes ticket environments: one git worktree per repo, the recipe's setup steps,
 * its services, and teardown. Everything lives under ~/.eregion/<project>/ inside each repo's own
 * runtime, so WSL repos keep their worktrees inside WSL.
 */
export class Workspaces {
  private readonly environments = new Map<string, Environment>()
  private readonly homes = new Map<string, Promise<string>>()
  private readonly repoLocks = new Map<string, Promise<unknown>>()
  /** One per environment while its setup runs, so it can be stopped. */
  private readonly setups = new Map<string, AbortController>()
  /** Called before a worktree is removed, to stop the terminals open in it (plan 7). */
  beforeRemove: ((path: string) => Promise<void>) | null = null

  constructor(
    private readonly projects: ProjectStore,
    private readonly services: ServiceManager,
    private readonly onChange: (environment: Environment) => void,
    private readonly runnerFor: RunnerFor = runnerForRuntimeId,
    /** Overrides $HOME/.eregion, for tests. */
    private readonly rootOverride?: string
  ) {}

  get(key: string): Environment | undefined {
    return this.environments.get(key)
  }

  list(projectId?: number): Environment[] {
    return [...this.environments.values()].filter((environment) => projectId === undefined || environment.projectId === projectId)
  }

  /** Slots taken by live environments of a project that aren't recorded on tickets (the test run). */
  liveSlots(projectId: number): number[] {
    return this.list(projectId)
      .filter((environment) => environment.phase !== 'torn-down')
      .map((environment) => environment.slot)
  }

  private async root(runner: Runner, runtime: string): Promise<string> {
    if (this.rootOverride) return this.rootOverride
    if (!this.homes.has(runtime)) {
      this.homes.set(
        runtime,
        runner.exec(['sh', '-c', 'printf %s "$HOME"']).then((result) => {
          if (result.code !== 0 || !result.stdout) throw new Error(`Couldn't find the home folder in ${runtime}`)
          return runner.join(result.stdout, '.eregion')
        })
      )
    }
    return this.homes.get(runtime) as Promise<string>
  }

  private projectFolder(project: Project): string {
    return FILTERS.slug(project.name) || `project-${project.id}`
  }

  /**
   * Eregion's own folder for a project, in each runtime its repos use: ticket worktrees, outputs, the plan checkout
   * and Forge chats. Left out when another project shares the folder name, so deleting one can't take the other's.
   */
  async projectFolders(project: Project, others: Project[]): Promise<{ runner: Runner; path: string }[]> {
    const name = this.projectFolder(project)
    if (others.some((other) => other.id !== project.id && this.projectFolder(other) === name)) return []
    const folders = new Map<string, { runner: Runner; path: string }>()
    for (const repo of project.repos) {
      const runner = this.runnerFor(repo.runtime)
      const path = runner.join(await this.root(runner, repo.runtime), name)
      folders.set(`${repo.runtime}:${path}`, { runner, path })
    }
    return [...folders.values()]
  }

  async ticketFolder(project: Project, repo: Repo, ticketKey: string): Promise<string> {
    const runner = this.runnerFor(repo.runtime)
    return runner.join(await this.root(runner, repo.runtime), this.projectFolder(project), 'work', ticketKey)
  }

  async worktreePath(project: Project, repo: Repo, ticketKey: string): Promise<string> {
    return this.runnerFor(repo.runtime).join(await this.ticketFolder(project, repo, ticketKey), repo.name)
  }

  /** Where a ticket's stage outputs (plan.md, review.json…) live: next to the first repo's worktrees. */
  async outputsFolder(project: Project, ticketKey: string): Promise<string> {
    const repo = project.repos[0]
    if (!repo) throw new Error('This project has no repos')
    const runner = this.runnerFor(repo.runtime)
    return runner.join(await this.root(runner, repo.runtime), this.projectFolder(project), 'tickets', ticketKey)
  }

  async planFolder(project: Project): Promise<string> {
    const repo = project.repos[0]
    if (!repo) throw new Error('This project has no repos')
    const runner = this.runnerFor(repo.runtime)
    return runner.join(await this.root(runner, repo.runtime), this.projectFolder(project), 'plan')
  }

  /** Where Forge chats run: an empty folder, so a chat reads only the repos you attach. */
  async forgeFolder(project: Project): Promise<string> {
    const repo = project.repos[0]
    if (!repo) throw new Error('This project has no repos')
    const runner = this.runnerFor(repo.runtime)
    const folder = runner.join(await this.root(runner, repo.runtime), this.projectFolder(project), 'forge')
    await runner.exec(['mkdir', '-p', folder])
    return folder
  }

  /** One git operation per repo at a time: worktree commands take a lock on the repo. */
  private withRepoLock<T>(repo: Repo, task: () => Promise<T>): Promise<T> {
    const previous = this.repoLocks.get(repo.path) ?? Promise.resolve()
    const next = previous.then(task, task)
    this.repoLocks.set(
      repo.path,
      next.catch(() => undefined)
    )
    return next
  }

  /**
   * Brings the shared plan checkout up to date: every repo detached at the latest base branch,
   * with local changes thrown away. Planning reads it; nothing is ever committed there.
   */
  async refreshPlanCheckout(project: Project): Promise<{ path: string; repos: { name: string; path: string; base: string }[] }> {
    const folder = await this.planFolder(project)
    const repos = []
    for (const repo of project.repos) {
      const runner = this.runnerFor(repo.runtime, project)
      const path = runner.join(folder, repo.name)
      const base = await this.withRepoLock(repo, async () => {
        const { ref } = await baseRef(runner, repo.path, repo.defaultBranch)
        await ensureWorktree(runner, repo.path, path, ref, null)
        await gitIn(runner, path, ['checkout', '--detach', '--force', ref])
        await gitIn(runner, path, ['clean', '-fdq'])
        return ref
      })
      repos.push({ name: repo.name, path, base })
    }
    return { path: folder, repos }
  }

  /** Where a review's worktree lives: ~/.eregion/<project>/reviews/<slug>, in the repo's runtime. */
  async reviewWorktreePath(project: Project, repo: Repo, slug: string): Promise<string> {
    const runner = this.runnerFor(repo.runtime, project)
    return runner.join(await this.root(runner, repo.runtime), this.projectFolder(project), 'reviews', slug)
  }

  /**
   * Fetches what's being reviewed into a ref of Eregion's own (`refs/eregion/reviews/<slug>`) and puts the review's
   * worktree on it, detached: no local branch that could clash with yours, and nothing to push. A PR comes from
   * GitHub's pull ref, so PRs from forks work too. The base branch is fetched as well, for the diff. Called again,
   * it fetches the latest and moves the worktree on. Returns the worktree and the commit it's on.
   */
  async fetchReviewWorktree(project: Project, repo: Repo, slug: string, target: { prNumber: number } | { branch: string }, baseBranch: string): Promise<{ path: string; sha: string }> {
    const runner = this.runnerFor(repo.runtime, project)
    const path = await this.reviewWorktreePath(project, repo, slug)
    const ref = `refs/eregion/reviews/${slug}`
    const source = 'prNumber' in target ? `refs/pull/${target.prNumber}/head` : `refs/heads/${target.branch}`
    return this.withRepoLock(repo, async () => {
      await gitIn(runner, repo.path, ['fetch', '--no-tags', 'origin', `+${source}:${ref}`, `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`])
      const sha = await gitIn(runner, repo.path, ['rev-parse', ref])
      await ensureWorktree(runner, repo.path, path, ref, null)
      await gitIn(runner, path, ['checkout', '--detach', '--force', sha])
      return { path, sha }
    })
  }

  /** The commit a review's branch is at on origin now, without changing the worktree; null when it's gone. */
  async remoteReviewHead(project: Project, repo: Repo, target: { prNumber: number } | { branch: string }): Promise<string | null> {
    const runner = this.runnerFor(repo.runtime, project)
    const source = 'prNumber' in target ? `refs/pull/${target.prNumber}/head` : `refs/heads/${target.branch}`
    const result = await runner.exec(['git', 'ls-remote', 'origin', source], { cwd: repo.path, timeoutMs: 60_000 })
    if (result.code !== 0) throw new Error(`git ls-remote failed: ${(result.stderr || result.stdout).trim()}`)
    return result.stdout.trim().split(/\s+/)[0] || null
  }

  /** How many commits `to` has that `from` doesn't, in the repo; null when either isn't fetched. */
  async commitsBetween(project: Project, repo: Repo, from: string, to: string): Promise<number | null> {
    const runner = this.runnerFor(repo.runtime, project)
    const result = await runner.exec(['git', 'rev-list', '--count', `${from}..${to}`], { cwd: repo.path, timeoutMs: 60_000 })
    return result.code === 0 ? Number(result.stdout.trim()) : null
  }

  /** Removes a review's worktree and its ref. */
  async removeReviewWorktree(project: Project, repo: Repo, slug: string): Promise<void> {
    const runner = this.runnerFor(repo.runtime, project)
    const path = await this.reviewWorktreePath(project, repo, slug)
    await this.beforeRemove?.(path).catch(() => undefined)
    await this.withRepoLock(repo, async () => {
      await removeWorktree(runner, repo.path, path)
      await runner.exec(['git', 'update-ref', '-d', `refs/eregion/reviews/${slug}`], { cwd: repo.path, timeoutMs: 60_000 })
    })
  }

  private update(environment: Environment, patch: Partial<Environment> = {}): void {
    Object.assign(environment, patch)
    this.onChange({ ...environment, repos: environment.repos.map((repo) => ({ ...repo })), services: [...environment.services] })
  }

  private serviceSnapshot(environment: Environment): void {
    const live = this.services.list(`${environment.key}|`).map((service: RunningService) => {
      const [, repoName, name] = service.key.split('|')
      return { repoName, name, state: service.state, openUrl: service.openUrl, log: service.log.slice(-40) }
    })
    const same = (a: { repoName: string; name: string }, b: { repoName: string; name: string }): boolean => a.repoName === b.repoName && a.name === b.name
    // A service that has been stopped stays in the list as stopped, so the ticket still shows what it has.
    const kept = environment.services.map((old) => live.find((item) => same(item, old)) ?? { ...old, state: 'stopped' as const })
    environment.services = [...kept, ...live.filter((item) => !kept.some((old) => same(item, old)))]
  }

  /** Whether an environment's setup is running now. */
  isSettingUp(key: string): boolean {
    return this.setups.has(key)
  }

  /**
   * Stops an environment's setup: the running step is killed with everything it started, no further step runs and
   * the services don't start. The environment ends up failed with "Setup was stopped", ready to tear down. Returns
   * false when no setup is running.
   */
  stopSetup(key: string): boolean {
    const controller = this.setups.get(key)
    if (!controller) return false
    controller.abort()
    return true
  }

  /**
   * Creates the ticket's worktrees, runs setup and starts services. Resolves when the environment
   * is ready or has failed; progress is reported through onChange as it happens.
   */
  async create(key: string, project: Project, ticket: WorkspaceTicket, options: WorkspaceOptions = {}): Promise<Environment> {
    this.setups.get(key)?.abort()
    const controller = new AbortController()
    this.setups.set(key, controller)
    try {
      return await this.setUp(key, project, ticket, options, controller.signal)
    } finally {
      if (this.setups.get(key) === controller) this.setups.delete(key)
    }
  }

  private async setUp(key: string, project: Project, ticket: WorkspaceTicket, options: WorkspaceOptions, signal: AbortSignal): Promise<Environment> {
    const context = recipeContext(project.variables, ticket)
    const variableErrors = Object.entries(context.variables.errors)
    const environment: Environment = {
      key,
      projectId: project.id,
      ticketKey: ticket.key,
      slot: ticket.slot,
      phase: 'setting-up',
      error: null,
      values: context.variables.values,
      repos: await Promise.all(
        project.repos.map(async (repo) => ({
          repoId: repo.id,
          name: repo.name,
          path: await this.worktreePath(project, repo, ticket.key),
          branch: ticket.affectedRepoIds.includes(repo.id) ? ticket.branch : null,
          steps: [],
          teardown: []
        }))
      ),
      services: []
    }
    this.environments.set(key, environment)
    this.update(environment)

    if (variableErrors.length > 0) {
      this.update(environment, { phase: 'failed', error: `Variables can't be worked out: ${variableErrors.map(([name, error]) => `${name} (${error})`).join(', ')}` })
      return environment
    }

    const setUpRepo = async (repo: Repo, state: EnvironmentRepo): Promise<boolean> => {
      if (signal.aborted) return false
      const runner = this.runnerFor(repo.runtime, project)
      const worktreeStep: EnvironmentStep = { label: state.branch ? `Create worktree on ${state.branch}` : `Create worktree at ${repo.defaultBranch} (read-only for this ticket)`, status: 'running', output: '' }
      state.steps.push(worktreeStep)
      this.update(environment)
      try {
        const started = Date.now()
        const outcome = await this.withRepoLock(repo, async () => {
          const base = state.branch ? await this.ticketBranchBase(runner, repo, ticket, state.branch, options) : repo.defaultBranch
          const { ref, fetched } = await baseRef(runner, repo.path, base)
          const result = await ensureWorktree(runner, repo.path, state.path, ref, state.branch)
          return `${result === 'created' ? 'Created' : result === 'switched' ? 'Switched to the ticket branch in' : 'Reused'} ${state.path} from ${ref}${fetched ? '' : ' (not fetched: offline or no origin)'}`
        })
        Object.assign(worktreeStep, { status: 'done', output: outcome, durationMs: Date.now() - started })
        options.log?.('worktree', `${repo.name}: ${outcome}`)
      } catch (error) {
        Object.assign(worktreeStep, { status: 'failed', output: (error as Error).message })
        options.log?.('error', `${repo.name}: ${(error as Error).message}`)
        this.update(environment)
        return false
      }
      this.update(environment)

      const offset = state.steps.length
      const { ok } = await runSteps(
        this.projects.steps(repo.id, 'setup'),
        { runner, cwd: state.path, mainPath: repo.path, lookup: context.lookupFor({ name: repo.name, path: state.path, mainPath: repo.path }), signal },
        (result) => {
          state.steps[offset + result.index] = stepFrom(result)
          if (result.status) options.log?.(`step-${result.status}`, `${repo.name}: ${result.label}${result.status === 'failed' ? `\n${result.output}` : ''}`)
          this.update(environment)
        }
      )
      return ok
    }

    const pairs = project.repos.map((repo, index) => [repo, environment.repos[index]] as const)
    let ok = true
    if (project.setupInParallel) {
      ok = (await Promise.all(pairs.map(([repo, state]) => setUpRepo(repo, state)))).every(Boolean)
    } else {
      for (const [repo, state] of pairs) {
        if (!(await setUpRepo(repo, state))) {
          ok = false
          break
        }
      }
    }
    if (signal.aborted) {
      this.update(environment, { phase: 'failed', error: 'Setup was stopped' })
      options.log?.('environment', 'Setup was stopped')
      return environment
    }
    if (!ok) {
      this.update(environment, { phase: 'failed', error: 'A setup step failed' })
      return environment
    }

    await this.startServices(key, project, ticket)
    const failed = environment.services.filter((service) => service.state === 'failed')
    this.update(environment, failed.length > 0 ? { phase: 'failed', error: `Service ${failed.map((service) => service.name).join(', ')} didn't become ready` } : { phase: 'ready' })
    options.log?.('environment', failed.length > 0 ? `Setup failed: ${environment.error}` : 'Environment ready')
    return environment
  }

  /**
   * The base for a repo's ticket branch. One chosen before is kept. A sub-issue whose branch doesn't exist yet starts
   * from its parent's feature branch (see parentBase); a branch made before the ticket had a parent stays on the default.
   */
  private async ticketBranchBase(runner: Runner, repo: Repo, ticket: WorkspaceTicket, branch: string, options: WorkspaceOptions): Promise<string> {
    const chosen = ticket.baseBranches?.[repo.name]
    if (chosen) return chosen
    if (!ticket.parent || (await branchExists(runner, repo.path, branch))) return repo.defaultBranch
    const { branch: base, created } = await parentBase(runner, repo.path, { parentBranch: ticket.parent.branch, defaultBranch: repo.defaultBranch, create: ticket.parent.mine })
    if (created) options.log?.('git', `${repo.name}: created the parent's branch ${base} from ${repo.defaultBranch}`)
    if (base !== repo.defaultBranch) {
      options.log?.('git', `${repo.name}: ${branch} starts from the parent's branch ${base}`)
      options.onBase?.(repo.name, base)
    }
    return base
  }

  async startServices(key: string, project: Project, ticket: TicketValues): Promise<void> {
    const environment = this.environments.get(key)
    if (!environment) throw new Error('No environment for this ticket')
    const context = recipeContext(project.variables, ticket)
    await Promise.all(
      project.repos.flatMap((repo) => {
        const state = environment.repos.find((item) => item.repoId === repo.id)
        if (!state) return []
        const runner = this.runnerFor(repo.runtime)
        const lookup = context.lookupFor({ name: repo.name, path: state.path, mainPath: repo.path })
        return this.projects.services(repo.id).map((service) =>
          this.services.start(serviceKey(key, repo.name, service.name), service, runner, state.path, lookup, () => {
            this.serviceSnapshot(environment)
            this.update(environment)
          })
        )
      })
    )
    this.serviceSnapshot(environment)
    this.update(environment)
  }

  async stopServices(key: string): Promise<void> {
    await this.services.stopAll(`${key}|`)
    const environment = this.environments.get(key)
    if (environment) {
      this.serviceSnapshot(environment)
      this.update(environment)
    }
  }

  /**
   * Brings a ticket's worktrees up to date with their base branches, then sets the environment up
   * again: services stop, the base is merged in (or a read-only worktree moves to it), setup runs,
   * services start. If a merge conflicts, nothing changes and the services come back as they were.
   */
  async updateFromBase(key: string, project: Project, ticket: WorkspaceTicket, options: WorkspaceOptions = {}): Promise<Environment> {
    const hadServices = (this.environments.get(key)?.services ?? []).some((service) => service.state === 'ready' || service.state === 'starting')
    await this.stopServices(key)
    try {
      for (const repo of project.repos) {
        const runner = this.runnerFor(repo.runtime, project)
        const path = await this.worktreePath(project, repo, ticket.key)
        if (!(await runner.exists(path))) continue
        const onTicketBranch = ticket.affectedRepoIds.includes(repo.id)
        const outcome = await this.withRepoLock(repo, async () => {
          const { ref } = await baseRef(runner, repo.path, onTicketBranch ? ticketBase({ baseBranches: ticket.baseBranches ?? {} }, repo) : repo.defaultBranch)
          return bringInBase(runner, path, ref, onTicketBranch)
        })
        options.log?.('git', `${repo.name}: ${outcome}`)
      }
    } catch (error) {
      if (hadServices && this.environments.has(key)) await this.startServices(key, project, ticket)
      throw error
    }
    return this.create(key, project, ticket, options)
  }

  /** Stops services, runs teardown steps, and removes the worktrees. The ticket branch is kept unless asked. */
  async teardown(key: string, project: Project, ticket: WorkspaceTicket, options: WorkspaceOptions = {}): Promise<Environment> {
    const environment =
      this.environments.get(key) ??
      ({
        key,
        projectId: project.id,
        ticketKey: ticket.key,
        slot: ticket.slot,
        phase: 'tearing-down',
        error: null,
        values: {},
        repos: await Promise.all(project.repos.map(async (repo) => ({ repoId: repo.id, name: repo.name, path: await this.worktreePath(project, repo, ticket.key), branch: null, steps: [], teardown: [] }))),
        services: []
      } satisfies Environment)
    this.environments.set(key, environment)
    this.update(environment, { phase: 'tearing-down', error: null })
    await this.stopServices(key)

    const context = recipeContext(project.variables, ticket)
    let ok = true
    for (const repo of project.repos) {
      const state = environment.repos.find((item) => item.repoId === repo.id)
      if (!state) continue
      const runner = this.runnerFor(repo.runtime)
      state.teardown = []
      const result = await runSteps(
        this.projects.steps(repo.id, 'teardown'),
        { runner, cwd: state.path, mainPath: repo.path, lookup: context.lookupFor({ name: repo.name, path: state.path, mainPath: repo.path }) },
        (step) => {
          state.teardown[step.index] = stepFrom(step)
          this.update(environment)
        }
      )
      ok &&= result.ok
      const removal: EnvironmentStep = { label: 'Remove worktree', status: 'running', output: '' }
      state.teardown.push(removal)
      this.update(environment)
      try {
        await this.beforeRemove?.(state.path).catch(() => undefined)
        await this.withRepoLock(repo, async () => {
          await removeWorktree(runner, repo.path, state.path)
          if (options.deleteBranch && (await branchExists(runner, repo.path, ticket.branch))) {
            await gitIn(runner, repo.path, ['branch', '-D', ticket.branch])
          }
        })
        Object.assign(removal, { status: 'done', output: `Removed ${state.path}` })
      } catch (error) {
        ok = false
        Object.assign(removal, { status: 'failed', output: (error as Error).message })
      }
      this.update(environment)
      // Remove the ticket folder once its last worktree is gone; rmdir leaves it if anything is left.
      await runner.exec(['sh', '-c', 'rmdir "$1" 2>/dev/null; true', 'sh', await this.ticketFolder(project, repo, ticket.key)])
    }
    options.log?.('environment', ok ? 'Torn down' : 'Teardown had problems')
    this.update(environment, ok ? { phase: 'torn-down' } : { phase: 'teardown-failed', error: 'A teardown step failed. The worktree may still exist.' })
    return environment
  }

  forget(key: string): void {
    this.environments.delete(key)
  }
}
