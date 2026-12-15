import { usageLimitDetail, usageLimitMessage } from '@shared/agent'
import type { Environment } from '@shared/environment'
import { branchName, type Project, type Repo } from '@shared/model'
import { noChangeBlockers, noChangeFindings, parseBuildNotes, parseFixes, parsePlan, parseReview, parseReviewerNotes, parseSpec, planApprovalBlockers, specApprovalBlockers, type ParsedBuildNotes, type ParsedPlan, type Review } from '@shared/outputs'
import { holdsPushes, isGenericStage, nextStage, readsVerdict, REVIEWER_NOTES, sendBackTarget, stageAccess, stageById, verdictFile, writesChecks, writesSpec, type StageConfig, type StageKind } from '@shared/pipeline'
import { PROGRESS_FILE } from '@shared/progress'
import { CHECKS_FILE, checksApprovalBlockers, evidenceFiles, parseChecks, parseProof, PROOF_DIR, PROOF_FILE, proofIssues } from '@shared/proof'
import { composePrompt, NO_CHANGE_MESSAGE, PROGRESS_EXAMPLES, progressPrompt, PROOF_PROMPTS, QUESTIONS_PROMPT, SPEC_PROMPTS } from '@shared/prompts'
import { answersMessage, isOpen, parseQuestions, questionNumber, questionsFileProblems, withAnswers, type QuestionAnswer } from '@shared/questions'
import type { CrewMember } from '@shared/runs'
import { nextFreeSlot } from '@shared/slots'
import { render } from '@shared/template'
import { stageLoops, type StopReason, type Ticket, type WaitingFor } from '@shared/tickets'
import type { RunTooling } from '@shared/tooling'
import type { CrewStore } from '../agents/crew'
import type { AgentManager, RunNotice } from '../agents/manager'
import type { PermissionProfile, SessionOutcome } from '../agents/session'
import { runnerForRuntimeId } from '../projects/detect'
import type { ProjectStore } from '../projects/store'
import type { Runner } from '../runner'
import type { RunnerFor } from '../runner/types'
import { branchExists, changedFiles, commitAll, discardChanges, gitIn, gitOk, hasOrigin, pushBranch, syncWithOrigin } from '../workspace/git'
import { commitRules } from '../workspace/commitRules'
import { commitPrompt, conventionalSubject, prTitlePrompt, subjectProblems, type CommitRules } from '@shared/commits'
import type { WorkspaceOptions, WorkspaceTicket, Workspaces } from '../workspace/workspaces'
import { parentBranchName, ticketBase } from '@shared/subIssues'
import { canSplit, parseSlices, SLICES_FILE, SLICES_PROMPT, type Slice } from '@shared/slices'
import type { PipelineStore, TicketPatch, TicketStore } from './stores'

export interface EngineSettings {
  userName(): string
  /** Eregion's rules plus the project's, added to every stage prompt. */
  houseRules(project: Project): string
}

/** Hooks into Linear, GitHub and notifications. Every hook is optional and failures are only logged. */
export interface Integrations {
  stageEntered?(ticket: Ticket, stage: StageConfig, project: Project): Promise<void>
  planApproved?(ticket: Ticket, planMarkdown: string, project: Project): Promise<void>
  /** The spec approved with the plan, when the pipeline writes one. */
  specApproved?(ticket: Ticket, specMarkdown: string, project: Project): Promise<void>
  prsOpened?(ticket: Ticket, prs: { repo: string; number: number; url: string; title: string }[], project: Project): Promise<void>
  /** The build log, written once the PRs are open (build-log.md). */
  buildLogReady?(ticket: Ticket, markdown: string, project: Project): Promise<void>
  ticketDone?(ticket: Ticket, project: Project): Promise<void>
  /** Closed in Plan with nothing to build: the planner's findings go to the tracker, with the status for it. */
  closedNoChange?(ticket: Ticket, findings: string, project: Project): Promise<void>
  /** Creates the approved slices as sub-issues of the ticket's issue, each with its plan, and imports them. Their keys. */
  splitTicket?(ticket: Ticket, slices: Slice[], project: Project): Promise<string[]>
  notify?(title: string, body: string): void
}

/** The planner's questions as data, beside plan.md. */
export const QUESTIONS_FILE = 'questions.json'

export type StageHandler = (ticket: Ticket, stage: StageConfig, note?: string) => Promise<void>

export interface EngineDeps {
  projects: ProjectStore
  tickets: TicketStore
  pipelines: PipelineStore
  crew: CrewStore
  agents: AgentManager
  workspaces: Workspaces
  settings: EngineSettings
  integrations?: Integrations
  onTicketChanged(ticket: Ticket): void
  runnerFor?: RunnerFor
  /** The MCP servers and skill rules each run gets (Settings › MCP servers and Skills). */
  tooling?: (project: Project, repoPaths: Record<string, string>, values: Record<string, string>) => Promise<RunTooling>
}

/** Where an earlier copy of an output file is kept: review.json for loop 2 is history/review-2.json. */
export function historyName(file: string, suffix: string): string {
  const dot = file.lastIndexOf('.')
  return dot > 0 ? `${file.slice(0, dot)}-${suffix}${file.slice(dot)}` : `${file}-${suffix}`
}

/** What a resumed run is told: it's the same conversation, so this is all it needs. */
export const RESUME_MESSAGE = 'You were paused. Carry on from where you stopped: the files you wrote are still there.'

/** The message Eregion sends when a stage's output file doesn't pass its checks. */
export function formatFixMessage(file: string, problems: string[]): string {
  return `${file} isn't valid: ${problems.join('; ')}. Fix the file and don't change anything else.`
}

/**
 * Moves tickets through their pipeline: starts each stage's run, checks what it wrote, commits and
 * pushes its work, loops failed work back to an earlier stage, and stops a ticket with a reason when it needs you.
 * Everything that matters is saved on the ticket, so the board survives restarts.
 */
export class PipelineEngine {
  private readonly handlers = new Map<StageKind, StageHandler>()
  private readonly fixRequested = new Set<number>()
  /** Tickets whose next run carries on a paused conversation, by ticket id: the session to resume. */
  private readonly resuming = new Map<number, string>()
  /** Tickets sent back to resolve merge conflicts: Build starts the merge first. */
  private readonly pendingMerges = new Set<number>()
  /** The merges Build is resolving, per ticket: each repo's worktree and the files that conflicted. */
  private readonly merging = new Map<number, BaseMerge[]>()
  /** Tickets you closed as no change needed, waiting for the planner to finish the plan that says so. */
  private readonly closing = new Set<number>()
  private readonly locks = new Map<number, Promise<unknown>>()
  private readonly runnerFor: RunnerFor
  /**
   * Ends a ticket's open walkthrough (Interactive review) without committing anything, before the ticket leaves
   * it another way: a send-back, a reset to Plan, a teardown, back to the Backlog. Set once the walkthroughs exist.
   */
  beforeLeave: ((ticketId: number, why: string) => Promise<void>) | null = null
  /** Called once a ticket is done by merging: a sub-issue's parent may now be ready for main. */
  afterDone: ((ticket: Ticket) => Promise<void>) | null = null

  constructor(readonly deps: EngineDeps) {
    this.runnerFor = deps.runnerFor ?? runnerForRuntimeId
    this.handlers.set('plan', (ticket, stage, note) => this.runPlan(ticket, stage, note))
    // Every other stage runs from its fields (runStage); PR and Watch CI register their own.
  }

  /** Lets later modules add stages such as PR and Watch CI. */
  registerStage(kind: StageKind, handler: StageHandler): void {
    this.handlers.set(kind, handler)
  }

  // ---------- Helpers ----------

  serial<T>(ticketId: number, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(ticketId) ?? Promise.resolve()
    const next = previous.then(task, task)
    this.locks.set(
      ticketId,
      next.catch(() => undefined)
    )
    return next
  }

  project(ticket: Ticket): Project {
    return this.deps.projects.get(ticket.projectId)
  }

  stages(ticket: Ticket): StageConfig[] {
    const { pipelines } = this.deps
    return ticket.pipelineVersion ? pipelines.get(ticket.projectId, ticket.pipelineVersion).stages : pipelines.latest(ticket.projectId).stages
  }

  stage(ticket: Ticket): StageConfig | undefined {
    return stageById(this.stages(ticket), ticket.stage)
  }

  crewFor(stage: StageConfig): CrewMember {
    const { crew } = this.deps
    // A stage pinned to someone who has since left the crew falls back to its role.
    const pinned = stage.crewId ? crew.list().find((item) => item.id === stage.crewId) : undefined
    const member = pinned ?? (stage.crewRole ? crew.byRole(stage.crewRole) : undefined)
    const fallback = member ?? crew.list()[0]
    if (!fallback) throw new Error(`Nobody can run ${stage.name}: add a crew member first`)
    return fallback
  }

  /** The runner agents, git and gh use, as the project's GitHub account. A project's repos must share one runtime for agents to see them together. */
  runner(project: Project): Runner {
    const runtimes = new Set(project.repos.map((repo) => repo.runtime))
    if (runtimes.size === 0) throw new Error('This project has no repos')
    if (runtimes.size > 1) throw new Error("This project's repos run in different runtimes, so one agent can't work on them together")
    return this.runnerFor(project.repos[0].runtime, project)
  }

  async outputsDir(ticket: Ticket): Promise<string> {
    return this.deps.workspaces.outputsFolder(this.project(ticket), ticket.key)
  }

  async readOutput(ticket: Ticket, name: string): Promise<string | null> {
    const project = this.project(ticket)
    const runner = this.runner(project)
    return runner.readFile(runner.join(await this.outputsDir(ticket), name))
  }

  async keepHistory(ticket: Ticket, name: string, copyAs: string): Promise<void> {
    const project = this.project(ticket)
    const runner = this.runner(project)
    const dir = await this.outputsDir(ticket)
    const content = await runner.readFile(runner.join(dir, name))
    if (content !== null) await runner.writeFile(runner.join(dir, 'history', copyAs), content)
  }

  async removeOutput(ticket: Ticket, name: string): Promise<void> {
    const project = this.project(ticket)
    const runner = this.runner(project)
    await runner.exec(['rm', '-f', runner.join(await this.outputsDir(ticket), name)])
  }

  plan(ticket: Ticket, markdown: string): ParsedPlan {
    return parsePlan(markdown, this.project(ticket).repos.map((repo) => repo.name))
  }

  update(ticketId: number, patch: TicketPatch, log?: string): Ticket {
    const ticket = this.deps.tickets.update(ticketId, patch)
    if (log) this.deps.tickets.log(ticketId, 'pipeline', log)
    this.deps.onTicketChanged(ticket)
    return ticket
  }

  stop(ticket: Ticket, reason: StopReason, detail: string): Ticket {
    const stopped = this.update(ticket.id, { status: 'needs_you', stopReason: reason, stopDetail: detail, waitingFor: null, currentRunId: null }, `Stopped (${reason}): ${detail}`)
    this.deps.integrations?.notify?.(`${ticket.key} needs you`, detail)
    return stopped
  }

  needsYou(ticket: Ticket, waitingFor: WaitingFor, message: string): Ticket {
    const updated = this.update(ticket.id, { status: 'needs_you', waitingFor, stopReason: null, stopDetail: null }, message)
    if (ticket.status !== 'needs_you' || ticket.waitingFor !== waitingFor) this.deps.integrations?.notify?.(`${ticket.key} needs you`, message)
    return updated
  }

  repoLines(project: Project, paths: Record<string, string>, access: (repo: Repo) => string): string {
    return project.repos.map((repo) => `- ${repo.name}: ${paths[repo.name]} (${access(repo)})`).join('\n')
  }

  envSummary(environment: Environment | undefined): string {
    if (!environment) return 'Not running.'
    const services = environment.services.map((service) => `- ${service.name} (${service.repoName}): ${service.state}${service.openUrl ? ` at ${service.openUrl}` : ''}`)
    const values = Object.entries(environment.values).map(([name, value]) => `- ${name} = ${value}`)
    return [...services, ...values].join('\n') || 'No services.'
  }

  async promptFor(ticket: Ticket, stage: StageConfig, crew: CrewMember, values: Record<string, string>): Promise<string> {
    const project = this.project(ticket)
    const comments = (ticket.linear.comments ?? []).map((comment) => `${comment.author} (${comment.createdAt}): ${comment.body}`).join('\n\n')
    const labels = [ticket.linear.priority ? `Priority: ${ticket.linear.priority}` : null, ticket.linear.estimate ? `Estimate: ${ticket.linear.estimate}` : null, ...(ticket.linear.labels ?? [])]
      .filter(Boolean)
      .join(', ')
    const all: Record<string, string> = {
      'crew.name': crew.name,
      'user.name': this.deps.settings.userName(),
      'ticket.key': ticket.key,
      'ticket.title': ticket.title,
      'ticket.url': ticket.url ?? '',
      'ticket.description': ticket.description || '(No description in Linear.)',
      'ticket.comments': comments,
      'ticket.labels': labels,
      'project.name': project.name,
      'outputs.dir': await this.outputsDir(ticket),
      loop: String(ticket.loop),
      branch: ticket.branch ?? '',
      ...values
    }
    const spec = await this.readOutput(ticket, 'spec.md')
    all['outputs.spec'] = spec ?? ''
    const checks = await this.readOutput(ticket, CHECKS_FILE)
    const proof = await this.readOutput(ticket, PROOF_FILE)
    all['outputs.checks'] = checks ?? ''
    all['outputs.proof'] = proof ?? ''
    const additions = [this.progressPrompt(stage), stage.kind === 'plan' ? QUESTIONS_PROMPT : null, stage.kind === 'plan' && canSplit(ticket) ? SLICES_PROMPT : null, this.specPrompt(ticket, stage, spec !== null), this.proofPrompt(ticket, stage, checks !== null, proof !== null), await this.commitMessagePrompt(ticket, stage)].filter(Boolean)
    return render(composePrompt([stage.goal, ...additions].join('\n\n'), this.deps.settings.houseRules(project)), (name) => all[name] ?? '').text
  }

  /** The ticket's changing repos whose commit messages (and PR titles) are checked, with how. */
  async checkedRepos(ticket: Ticket): Promise<{ name: string; rules: CommitRules }[]> {
    const project = this.project(ticket)
    const runner = this.runner(project)
    const repos: { name: string; rules: CommitRules }[] = []
    for (const repo of project.repos.filter((item) => ticket.affectedRepos.includes(item.name))) {
      const rules = await commitRules(runner, repo)
      if (rules.conventional) repos.push({ name: repo.name, rules })
    }
    return repos
  }

  /** What a stage that commits is told about checked commit messages, and PR about checked titles. */
  private async commitMessagePrompt(ticket: Ticket, stage: StageConfig): Promise<string | null> {
    const commits = isGenericStage(stage) && stageAccess(stage) === 'changes' && stage.after.some((action) => action.type === 'commit')
    if (!commits && stage.kind !== 'pr') return null
    const repos = await this.checkedRepos(ticket)
    if (repos.length === 0) return null
    return commits ? commitPrompt(repos, ticket.key) : prTitlePrompt(repos, ticket.key)
  }

  /**
   * The commit subject for each repo that has changes and checks its commit messages, from build-notes.md's
   * "## Commit", or what's wrong with them.
   */
  private async commitSubjects(ticket: Ticket, environment: Environment, notes: ParsedBuildNotes | null): Promise<{ subjects: Record<string, string>; problems: string[] }> {
    const project = this.project(ticket)
    const runner = this.runner(project)
    const subjects: Record<string, string> = {}
    const problems: string[] = []
    for (const state of environment.repos.filter((item) => item.branch !== null)) {
      const repo = project.repos.find((item) => item.id === state.repoId)
      if (!repo) continue
      const rules = await commitRules(runner, repo)
      // A stage that writes no build notes gets a plain subject when it commits.
      if (!notes || !rules.conventional || (await changedFiles(runner, state.path)).length === 0) continue
      const subject = notes.commits[repo.name]
      if (!subject) {
        problems.push(`${repo.name} checks commit messages, so add "- ${repo.name}: <type>(${ticket.key}): <summary>" under "## Commit"`)
        continue
      }
      const wrong = subjectProblems(subject, rules, ticket.key)
      if (wrong.length > 0) problems.push(`${repo.name}'s commit subject "${subject}": ${wrong.join('; ')}`)
      else subjects[repo.name] = subject
    }
    return { subjects, problems }
  }

  /**
   * What a stage is told about the spec, on top of its own prompt: Plan writes one when its stage says so; once
   * the ticket has spec.md, stages that change files are held to it, Review audits it, PR tests from it, and the
   * rest get it for context.
   */
  /** Plan and the stages that run from their fields keep a list of their steps (progress.json), which the ticket shows live. */
  private progressPrompt(stage: StageConfig): string | null {
    if (stage.kind === 'plan') return progressPrompt(PROGRESS_EXAMPLES.plan)
    if (!isGenericStage(stage)) return null
    if (stage.kind === 'prove') return progressPrompt(PROGRESS_EXAMPLES.prove)
    return progressPrompt(stageAccess(stage) === 'changes' ? PROGRESS_EXAMPLES.changes : PROGRESS_EXAMPLES.readOnly)
  }

  /**
   * Proof of work, added to each stage's own prompt: Plan writes the checks, the first Build pass records what the
   * base branch does before it changes anything, and the stages after Prove are handed the proof.
   */
  private proofPrompt(ticket: Ticket, stage: StageConfig, hasChecks: boolean, hasProof: boolean): string | null {
    if (stage.kind === 'plan') return writesChecks(this.stages(ticket)) ? PROOF_PROMPTS.plan : null
    if (stage.kind === 'prove' || !isGenericStage(stage)) return null
    if (stageAccess(stage) === 'changes') return hasChecks && ticket.loop === 1 ? PROOF_PROMPTS.build : null
    if (!hasProof) return null
    return stage.kind === 'review' ? PROOF_PROMPTS.review : PROOF_PROMPTS.context
  }

  private specPrompt(ticket: Ticket, stage: StageConfig, hasSpec: boolean): string | null {
    if (stage.kind === 'plan') return writesSpec(this.stages(ticket)) ? SPEC_PROMPTS.plan : null
    if (!hasSpec) return null
    if (stage.kind === 'review') return SPEC_PROMPTS.review
    if (stage.kind === 'pr') return SPEC_PROMPTS.pr
    if (isGenericStage(stage) && stageAccess(stage) === 'changes') return SPEC_PROMPTS.build
    return SPEC_PROMPTS.context
  }

  /** Why the plan (and its spec, when the pipeline writes one) can't be approved yet. */
  async approvalBlockers(ticket: Ticket, plan: ParsedPlan): Promise<string[]> {
    const blockers = planApprovalBlockers(plan)
    const stages = this.stages(ticket)
    const spec = writesSpec(stages) ? await this.readOutput(ticket, 'spec.md') : null
    if (writesSpec(stages)) blockers.push(...specApprovalBlockers(spec))
    if (writesChecks(stages)) blockers.push(...checksApprovalBlockers(await this.readOutput(ticket, CHECKS_FILE), spec === null ? null : parseSpec(spec).behaviours.map((behaviour) => behaviour.id)))
    return blockers
  }

  /**
   * Starts a stage run and wires up what happens when a turn ends and when the run ends. Runs are
   * always conversational underneath so Eregion can ask for a fix in the same session.
   */
  async startRun(
    ticket: Ticket,
    stage: StageConfig,
    options: { cwd: string; prompt: string; profile: PermissionProfile; crew: CrewMember; note?: string; repoPaths?: Record<string, string> },
    onTurnEnd: (ticket: Ticket, runId: number) => Promise<void>
  ): Promise<number> {
    const project = this.project(ticket)
    const outputs = await this.outputsDir(ticket)
    const runner = this.runner(project)
    await runner.exec(['mkdir', '-p', outputs])
    // A repo's MCP servers run against this run's own copy of the repo: the ticket's worktrees, or the plan checkout.
    const environment = this.deps.workspaces.get(this.environmentKey(ticket))
    const repoPaths = options.repoPaths ?? (environment ? this.worktreePaths(environment) : {})
    const tooling = this.deps.tooling ? await this.deps.tooling(project, repoPaths, { ...(environment?.values ?? {}), 'ticket.key': ticket.key }) : null
    // A resumed run is the same conversation: it gets one message saying to carry on, not the stage prompt again.
    const resume = this.resuming.get(ticket.id)
    this.resuming.delete(ticket.id)
    // A fresh run starts its own list of steps; a resumed one carries on with the list it had.
    if (!resume) await this.removeOutput(ticket, PROGRESS_FILE)
    const { runId, done } = this.deps.agents.start({
      ticketId: ticket.id,
      stage: stage.id,
      loop: ticket.loop,
      crew: options.crew,
      runner,
      cwd: options.cwd,
      prompt: resume ? `${options.note ?? RESUME_MESSAGE}\nOutputs folder: ${outputs}` : options.prompt,
      resume,
      // Your message carrying on the conversation shows as yours, without the line Eregion adds to it.
      recordPrompt: resume && options.note ? options.note : undefined,
      profile: options.profile,
      addDirs: [outputs],
      mcpConfig: tooling?.mcpConfig,
      allowedTools: tooling?.allowedTools,
      deniedTools: tooling?.deniedTools,
      settings: tooling?.settings,
      conversational: true
    })
    this.update(ticket.id, { currentRunId: runId, status: 'running', waitingFor: null, stopReason: null, stopDetail: null }, resume ? `${stage.name} resumed with ${options.crew.name} (run ${runId})` : `${stage.name} started with ${options.crew.name} (run ${runId})`)
    if (options.note && !resume) this.deps.agents.send(runId, options.note, 'now')

    const unsubscribe = this.deps.agents.observe(runId, (notice: RunNotice) => {
      if (notice.type !== 'run-state') return
      if (notice.state === 'waiting') {
        void this.serial(ticket.id, async () => {
          const current = this.deps.tickets.get(ticket.id)
          if (current.currentRunId !== runId) return
          try {
            await onTurnEnd(current, runId)
          } catch (error) {
            this.deps.agents.end(runId)
            this.stop(this.deps.tickets.get(ticket.id), 'stuck', (error as Error).message)
          }
        })
      } else if (notice.state === 'running') {
        const current = this.deps.tickets.get(ticket.id)
        if (current.currentRunId === runId && current.status !== 'running') this.update(ticket.id, { status: 'running', waitingFor: null })
      }
    })
    void done.then((outcome: SessionOutcome) =>
      this.serial(ticket.id, async () => {
        unsubscribe()
        const current = this.deps.tickets.get(ticket.id)
        // The engine clears currentRunId before ending a run on purpose; anything else is a stop or a crash.
        if (current.currentRunId !== runId) return
        const limit = usageLimitMessage(outcome.error)
        const detail =
          outcome.state === 'stopped' ? 'You stopped the run. Start it again when you are ready.' : limit ? usageLimitDetail(limit) : `The agent stopped: ${outcome.error ?? 'no reason given'}`
        this.stop(current, 'stuck', detail)
      })
    )
    return runId
  }

  /** Ends the current run deliberately: the done handler sees currentRunId changed and does nothing. */
  endRun(ticket: Ticket): Ticket {
    const runId = ticket.currentRunId
    const updated = this.deps.tickets.update(ticket.id, { currentRunId: null })
    if (runId !== null) this.deps.agents.end(runId)
    return updated
  }

  /** The usage-limit message the run's last turn ended on, if it ran out of usage. */
  limitReached(runId: number): string | null {
    const last = this.deps.agents
      .view(runId)
      .events.filter((event) => event.kind === 'result')
      .at(-1)
    return last && last.kind === 'result' && !last.ok ? usageLimitMessage(last.text) : null
  }

  /**
   * Asks for a fixed output file once; returns false when it already asked and the file is still
   * wrong. Throws when the agent ran out of usage, since it can't fix anything until that resets.
   */
  requestFix(runId: number, file: string, problems: string[]): boolean {
    const limit = this.limitReached(runId)
    if (limit) throw new Error(usageLimitDetail(limit))
    if (this.fixRequested.has(runId)) return false
    // An agent that can't carry on a conversation can't be asked to fix its file: the ticket stops instead.
    if (!this.deps.agents.canFollowUp(runId)) return false
    this.fixRequested.add(runId)
    this.deps.agents.send(runId, formatFixMessage(file, problems), 'now')
    return true
  }

  // ---------- Moving between stages ----------

  /** Starts a backlog ticket at the first stage of the project's latest pipeline. */
  start(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      if (ticket.stage !== 'backlog') throw new Error(`${ticket.key} has already started`)
      const pipeline = this.deps.pipelines.latest(ticket.projectId)
      const updated = this.update(ticketId, {
        pipelineVersion: pipeline.version,
        branch: ticket.branch ?? branchName(ticket.key, ticket.title),
        loop: 1,
        loops: {},
        returnedFrom: null,
        linear: { ...ticket.linear, isNew: false }
      })
      const first = nextStage(pipeline.stages, '')
      if (!first) throw new Error('The pipeline has no stages')
      await this.enter(updated, first)
    })
  }

  private async enter(ticket: Ticket, stage: StageConfig, note?: string): Promise<void> {
    const entered = this.update(ticket.id, { stage: stage.id, status: 'running', waitingFor: null, stopReason: null, stopDetail: null }, `Entered ${stage.name}`)
    try {
      await this.deps.integrations?.stageEntered?.(entered, stage, this.project(entered))
    } catch (error) {
      this.deps.tickets.log(ticket.id, 'warning', `Couldn't update the tracker: ${(error as Error).message}`)
    }
    await this.runHandler(entered, stage, note)
  }

  /** Runs the stage's handler: Plan, PR and Watch CI have their own, every other stage runs from its fields. */
  private async runHandler(ticket: Ticket, stage: StageConfig, note?: string): Promise<void> {
    const handler = this.handlers.get(stage.kind) ?? (isGenericStage(stage) ? (current: Ticket, config: StageConfig, text?: string) => this.runStage(current, config, text) : undefined)
    if (!handler) {
      this.stop(ticket, 'stuck', `${stage.name} can't run yet in this version of Eregion`)
      return
    }
    try {
      await handler(ticket, stage, note)
    } catch (error) {
      // A resume that never got as far as its run mustn't turn a later fresh start into one.
      this.resuming.delete(ticket.id)
      this.stop(this.deps.tickets.get(ticket.id), 'stuck', (error as Error).message)
    }
  }

  /** Moves to the next stage, or finishes the ticket after the last one. */
  async advance(ticket: Ticket): Promise<void> {
    const next = nextStage(this.stages(ticket), ticket.stage)
    if (next) await this.enter(ticket, next)
    else await this.finish(ticket)
  }

  /** Tears down the environment and marks the ticket done. */
  async finish(ticket: Ticket): Promise<void> {
    await this.teardown(ticket)
    const done = this.update(ticket.id, { stage: 'done', status: 'done', waitingFor: null, stopReason: null, stopDetail: null, currentRunId: null }, 'Done')
    try {
      await this.deps.integrations?.ticketDone?.(done, this.project(done))
    } catch (error) {
      this.deps.tickets.log(ticket.id, 'warning', `Couldn't update Linear: ${(error as Error).message}`)
    }
    try {
      await this.afterDone?.(done)
    } catch (error) {
      this.deps.tickets.log(ticket.id, 'warning', `Couldn't check the parent issue: ${(error as Error).message}`)
    }
  }

  async teardown(ticket: Ticket): Promise<void> {
    await this.beforeLeave?.(ticket.id, 'The environment was torn down')
    if (ticket.slot === null) return
    const project = this.project(ticket)
    const affectedRepoIds = project.repos.filter((repo) => ticket.affectedRepos.includes(repo.name)).map((repo) => repo.id)
    await this.deps.workspaces.teardown(`ticket:${ticket.id}`, project, { key: ticket.key, title: ticket.title, slot: ticket.slot, branch: ticket.branch ?? '', affectedRepoIds }, { log: (kind, message) => this.deps.tickets.log(ticket.id, kind, message) })
    this.deps.workspaces.forget(`ticket:${ticket.id}`)
    this.update(ticket.id, { slot: null }, 'Environment torn down')
    await this.wakeWaiting(ticket.projectId)
  }

  /** Starts tickets that were waiting for a slot, now that one is free. */
  private async wakeWaiting(projectId: number): Promise<void> {
    for (const ticket of this.deps.tickets.list(projectId).filter((item) => item.waitingFor === 'slot')) {
      const stage = this.stage(ticket)
      if (stage) void this.serial(ticket.id, () => this.enter(this.deps.tickets.get(ticket.id), stage))
    }
  }

  // ---------- Environments ----------

  private environmentKey(ticket: Ticket): string {
    return `ticket:${ticket.id}`
  }

  /** Makes sure the ticket has a slot and a ready environment. Returns null when it has to wait or setup failed. */
  /**
   * Pulls what's been pushed to each ticket branch on GitHub since Eregion last pushed (CI's linter fixing
   * style, say), so an agent starts from it and a push isn't rejected. Returns why it couldn't, or null.
   */
  async pullFromOrigin(ticket: Ticket, repos: { name: string; path: string; branch: string | null }[]): Promise<string | null> {
    const runner = this.runner(this.project(ticket))
    for (const repo of repos) {
      if (repo.branch === null) continue
      try {
        const outcome = await syncWithOrigin(runner, repo.path, repo.branch)
        if (outcome) this.deps.tickets.log(ticket.id, 'git', `${repo.name}: ${outcome}`)
      } catch (error) {
        return `Couldn't bring ${repo.name} up to date with GitHub: ${(error as Error).message}`
      }
    }
    return null
  }

  async ensureEnvironment(ticket: Ticket): Promise<Environment | null> {
    const project = this.project(ticket)
    const key = this.environmentKey(ticket)
    let slot = ticket.slot
    if (slot === null) {
      const used = [...this.deps.tickets.usedSlots(project.id), ...this.deps.workspaces.liveSlots(project.id).filter((_, index) => this.deps.workspaces.list(project.id)[index]?.key !== key)]
      slot = nextFreeSlot(used, project.liveSlots)
      if (slot === null) {
        this.update(ticket.id, { status: 'idle', waitingFor: 'slot' }, `Waiting for a free slot (all ${project.liveSlots} in use)`)
        return null
      }
      ticket = this.update(ticket.id, { slot }, `Took slot ${slot}`)
    }
    const affectedRepoIds = project.repos.filter((repo) => ticket.affectedRepos.includes(repo.name)).map((repo) => repo.id)
    const existing = this.deps.workspaces.get(key)
    const sameRepos = existing?.repos.every((repo) => (repo.branch !== null) === affectedRepoIds.includes(repo.repoId))
    if (existing && existing.phase === 'ready' && sameRepos) return existing
    const environment = await this.deps.workspaces.create(key, project, this.workspaceTicket(ticket, slot, affectedRepoIds), this.workspaceOptions(ticket.id))
    if (environment.phase !== 'ready') {
      this.stop(this.deps.tickets.get(ticket.id), 'setup_failed', environment.error ?? 'Setup failed')
      return null
    }
    return environment
  }

  /** What the workspace needs to set a ticket's worktrees up: its branch, and for a sub-issue its parent's branch. */
  private workspaceTicket(ticket: Ticket, slot: number, affectedRepoIds: number[]): WorkspaceTicket {
    const parent = ticket.linear.parent
    return {
      key: ticket.key,
      title: ticket.title,
      description: ticket.description,
      slot,
      branch: ticket.branch ?? branchName(ticket.key, ticket.title),
      affectedRepoIds,
      baseBranches: ticket.baseBranches,
      parent: parent ? { branch: parentBranchName(parent), mine: parent.mine } : null
    }
  }

  /** Logs with the ticket, and keeps a base other than the default branch on it once chosen. */
  private workspaceOptions(ticketId: number): WorkspaceOptions {
    return {
      log: (kind, message) => this.deps.tickets.log(ticketId, kind, message),
      onBase: (repoName, branch) => {
        const current = this.deps.tickets.get(ticketId)
        this.deps.tickets.update(ticketId, { baseBranches: { ...current.baseBranches, [repoName]: branch } })
      }
    }
  }

  worktreePaths(environment: Environment): Record<string, string> {
    return Object.fromEntries(environment.repos.map((repo) => [repo.name, repo.path]))
  }

  // ---------- Plan ----------

  private async runPlan(ticket: Ticket, stage: StageConfig, note?: string): Promise<void> {
    const project = this.project(ticket)
    const crew = this.crewFor(stage)
    const checkout = await this.deps.workspaces.refreshPlanCheckout(project)
    const paths = Object.fromEntries(checkout.repos.map((repo) => [repo.name, repo.path]))
    const base = Object.fromEntries(checkout.repos.map((repo) => [repo.name, repo.base]))
    const prompt = await this.promptFor(ticket, stage, crew, {
      'workspace.repos': this.repoLines(project, paths, (repo) => `read-only plan checkout of ${base[repo.name]}`)
    })
    await this.startRun(ticket, stage, { cwd: checkout.path, prompt, profile: 'plan', crew, note, repoPaths: paths }, async (current, runId) => {
      // Out of usage, the planner can't answer you: stop and say so rather than wait for a reply.
      const limit = this.limitReached(runId)
      if (limit) throw new Error(usageLimitDetail(limit))
      const markdown = await this.readOutput(current, 'plan.md')
      if (markdown === null) {
        this.needsYou(current, 'answers', `${crew.name} is waiting for you`)
        return
      }
      const plan = this.plan(current, markdown)
      // You closed the ticket as no change needed, and the planner has now finished the plan that says so.
      if (this.closing.delete(current.id)) {
        const blockers = noChangeBlockers(plan)
        if (blockers.length === 0) await this.finishNoChange(current, plan)
        else this.needsYou(current, 'approval', `Not closed yet: ${blockers[0]}`)
        return
      }
      const open = plan.questions.filter((question) => !question.answered).length
      // Questions are data too (questions.json), so the conversation can show them as cards. A file that's
      // still wrong after one fix never blocks planning: the questions show as plain text instead.
      const questions = await this.readOutput(current, QUESTIONS_FILE)
      if (open > 0 || questions !== null) {
        const problems = questionsFileProblems(questions, plan.questions)
        if (problems.length > 0 && this.requestFix(runId, QUESTIONS_FILE, problems)) return
      }
      if (open > 0) this.needsYou(current, 'answers', `${open} ${open === 1 ? 'question' : 'questions'} waiting for you`)
      else if (plan.noChange && noChangeBlockers(plan).length === 0) this.needsYou(current, 'approval', 'The plan says nothing needs changing. Close the ticket, or ask for a plan')
      else {
        const blockers = await this.approvalBlockers(current, plan)
        const what = writesSpec(this.stages(current)) ? 'The plan and spec are' : 'The plan is'
        this.needsYou(current, 'approval', blockers.length === 0 ? `${what} ready for your approval` : `Not ready for approval yet: ${blockers[0]}`)
      }
    })
  }

  approvePlan(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      let ticket = this.deps.tickets.get(ticketId)
      const stage = this.stage(ticket)
      if (stage?.kind !== 'plan') throw new Error(`${ticket.key} isn't in Plan`)
      const markdown = await this.readOutput(ticket, 'plan.md')
      if (markdown === null) throw new Error("There's no plan.md yet")
      const plan = this.plan(ticket, markdown)
      const blockers = await this.approvalBlockers(ticket, plan)
      if (blockers.length > 0) throw new Error(blockers.join('. '))
      const spec = writesSpec(this.stages(ticket)) ? await this.readOutput(ticket, 'spec.md') : null
      ticket = this.endRun(ticket)
      ticket = this.update(
        ticketId,
        { affectedRepos: plan.repos.filter((repo) => repo.changes).map((repo) => repo.name), planApprovedAt: new Date().toISOString(), status: 'running', waitingFor: null },
        `Plan approved. Changes: ${plan.repos.filter((repo) => repo.changes).map((repo) => repo.name).join(', ')}`
      )
      await this.keepHistory(ticket, 'plan.md', `plan-approved-${ticket.loop}.md`)
      if (spec !== null) await this.keepHistory(ticket, 'spec.md', `spec-approved-${ticket.loop}.md`)
      if (writesChecks(this.stages(ticket))) await this.keepHistory(ticket, CHECKS_FILE, `checks-approved-${ticket.loop}.md`)
      // What goes back to Linear is the project's choice (setup step 6).
      try {
        await this.deps.integrations?.planApproved?.(ticket, markdown, this.project(ticket))
        if (spec !== null) await this.deps.integrations?.specApproved?.(ticket, spec, this.project(ticket))
      } catch (error) {
        this.deps.tickets.log(ticketId, 'warning', `Couldn't post the plan to Linear: ${(error as Error).message}`)
      }
      await this.advance(ticket)
    })
  }

  /**
   * Records your answers to the planner's questions in questions.json. Once no card is left open, the planner gets
   * them together in one message ("Q1: … Q2: …"), which saves it a turn per question. Changing an answer it has
   * already had tells it straight away.
   */
  answerQuestions(ticketId: number, answers: { id: string; options: string[]; text: string | null }[]): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      if (this.stage(ticket)?.kind !== 'plan') throw new Error(`${ticket.key} isn't in Plan`)
      const source = await this.readOutput(ticket, QUESTIONS_FILE)
      const cards = source === null ? [] : parseQuestions(source).questions
      const changed: Record<string, QuestionAnswer> = {}
      let revised = false
      for (const answer of answers) {
        const card = cards.find((item) => item.id === answer.id)
        if (!card) throw new Error(`There's no question ${answer.id} to answer`)
        const options = answer.options.filter((id) => card.options.some((option) => option.id === id))
        const text = answer.text?.trim() || null
        if (options.length === 0 && !text) throw new Error('Choose an option or write an answer first')
        if (card.kind === 'single' && options.length > 1) throw new Error(`${card.title} takes one answer`)
        if (card.answer?.sent) revised = true
        changed[card.id] = { options, text, sent: false }
      }
      await this.writeQuestions(ticket, source as string, changed)
      const markdown = await this.readOutput(ticket, 'plan.md')
      const planQuestions = markdown === null ? [] : this.plan(ticket, markdown).questions
      const now = cards.map((card) => (card.id in changed ? { ...card, answer: changed[card.id] } : card))
      const unsent = now.filter((card) => card.answer !== null && !card.answer.sent)
      if (now.some((card) => isOpen(card, planQuestions)) || unsent.length === 0) {
        this.deps.onTicketChanged(ticket)
        return
      }
      // Marked as sent before the planner hears, so its own edit of the file can't be overwritten afterwards.
      const mark = (sent: boolean): Record<string, QuestionAnswer> => Object.fromEntries(unsent.map((card) => [card.id, { ...(card.answer as QuestionAnswer), sent }]))
      const saved = (await this.readOutput(ticket, QUESTIONS_FILE)) as string
      await this.writeQuestions(ticket, saved, mark(true))
      try {
        await this.carryOn(ticketId, `${revised ? 'I changed my answer. ' : ''}${answersMessage(unsent)}`)
      } catch (error) {
        await this.writeQuestions(ticket, saved, mark(false))
        this.deps.onTicketChanged(ticket)
        throw error
      }
      this.deps.onTicketChanged(this.deps.tickets.get(ticketId))
    })
  }

  private async writeQuestions(ticket: Ticket, source: string, answers: Record<string, QuestionAnswer>): Promise<void> {
    const next = withAnswers(source, answers)
    if (next === null) throw new Error("questions.json can't be read, so the answer wasn't saved. Answer in the conversation instead")
    const runner = this.runner(this.project(ticket))
    await runner.writeFile(runner.join(await this.outputsDir(ticket), QUESTIONS_FILE), next)
  }

  /**
   * Closes a ticket in Plan because nothing needs changing: the planner's findings go to the tracker, the issue
   * gets the project's status for it, and the ticket is Done without a worktree, a slot or a build.
   * With `pick` (the option you chose on a question card), or when plan.md doesn't say so yet, the planner is first
   * asked to finish the plan with every repo marked "none"; the ticket closes when that turn ends.
   */
  closeNoChange(ticketId: number, pick?: { questionId: string; optionId: string }): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      if (this.stage(ticket)?.kind !== 'plan') throw new Error(`${ticket.key} isn't in Plan`)
      let chosen = ''
      if (pick) {
        const source = await this.readOutput(ticket, QUESTIONS_FILE)
        const card = source === null ? undefined : parseQuestions(source).questions.find((item) => item.id === pick.questionId)
        const option = card?.options.find((item) => item.id === pick.optionId)
        if (!card || !option) throw new Error("That question isn't in questions.json any more")
        if (option.outcome !== 'no-change') throw new Error(`"${option.label}" doesn't close the ticket`)
        await this.writeQuestions(ticket, source as string, { [card.id]: { options: [option.id], text: null, sent: true } })
        chosen = `Q${questionNumber(card.id)}: ${option.label}. `
      }
      const markdown = await this.readOutput(ticket, 'plan.md')
      const plan = markdown === null ? null : this.plan(ticket, markdown)
      if (plan && noChangeBlockers(plan).length === 0) {
        await this.finishNoChange(ticket, plan)
        return
      }
      this.closing.add(ticketId)
      try {
        await this.carryOn(ticketId, `${chosen}${NO_CHANGE_MESSAGE}`)
      } catch (error) {
        this.closing.delete(ticketId)
        throw error
      }
    })
  }

  /** The planner's proposed split, when this ticket can be split and slices.json is there. */
  async proposedSlices(ticket: Ticket): Promise<ReturnType<typeof parseSlices> | null> {
    if (!canSplit(ticket)) return null
    const text = await this.readOutput(ticket, SLICES_FILE)
    return text === null ? null : parseSlices(text)
  }

  /**
   * Splits a ticket in Plan into the sub-issues the planner proposed: each is created in Linear under this issue,
   * assigned to you, with its part of the plan, and imported into the Backlog. The whole plan goes to the tracker
   * as an approved plan would, and this ticket is Done as split: its sub-issues carry the work.
   */
  splitPlan(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      let ticket = this.deps.tickets.get(ticketId)
      if (this.stage(ticket)?.kind !== 'plan') throw new Error(`${ticket.key} isn't in Plan`)
      const proposed = await this.proposedSlices(ticket)
      if (!proposed) throw new Error(`There's no split proposed for ${ticket.key}`)
      if (proposed.problems.length > 0) throw new Error(proposed.problems.join('. '))
      const split = this.deps.integrations?.splitTicket
      if (!split) throw new Error("This project's tracker can't make sub-issues")
      ticket = this.endRun(ticket)
      const keys = await split(ticket, proposed.slices, this.project(ticket))
      await this.keepHistory(ticket, SLICES_FILE, `slices-approved-${ticket.loop}.json`)
      const markdown = await this.readOutput(ticket, 'plan.md')
      if (markdown !== null) {
        await this.keepHistory(ticket, 'plan.md', `plan-approved-${ticket.loop}.md`)
        try {
          await this.deps.integrations?.planApproved?.(ticket, markdown, this.project(ticket))
        } catch (error) {
          this.deps.tickets.log(ticketId, 'warning', `Couldn't post the plan to Linear: ${(error as Error).message}`)
        }
      }
      await this.teardown(ticket)
      this.update(ticketId, { stage: 'done', status: 'done', outcome: 'split', affectedRepos: [], waitingFor: null, stopReason: null, stopDetail: null, currentRunId: null }, `Split into ${keys.length} sub-issues: ${keys.join(', ')}`)
    })
  }

  private async finishNoChange(ticket: Ticket, plan: ParsedPlan): Promise<void> {
    ticket = this.endRun(ticket)
    await this.keepHistory(ticket, 'plan.md', `plan-no-change-${ticket.loop}.md`)
    try {
      await this.deps.integrations?.closedNoChange?.(ticket, noChangeFindings(plan), this.project(ticket))
    } catch (error) {
      this.deps.tickets.log(ticket.id, 'warning', `Couldn't update the tracker: ${(error as Error).message}`)
    }
    await this.teardown(ticket)
    this.update(ticket.id, { stage: 'done', status: 'done', outcome: 'no-change', affectedRepos: [], waitingFor: null, stopReason: null, stopDetail: null, currentRunId: null }, 'Closed: no change needed')
  }

  // ---------- Generic stages ----------

  /** The stage whose failed work this one has to answer: the ticket came back here from it. */
  private failedVerdict(ticket: Ticket, stage: StageConfig): StageConfig | null {
    const from = ticket.returnedFrom ? stageById(this.stages(ticket), ticket.returnedFrom) : undefined
    return from && from.onFailure?.returnTo === stage.id && verdictFile(from) ? from : null
  }

  /** The issue ids of a failed verdict, which fixes.json has to answer. */
  private async verdictIssues(ticket: Ticket, verdictStage: StageConfig): Promise<{ text: string; issueIds: string[] } | null> {
    const file = verdictFile(verdictStage)
    const text = file ? await this.readOutput(ticket, file) : null
    if (!text) return null
    if (verdictStage.kind === 'prove') {
      const checks = parseChecks((await this.readOutput(ticket, CHECKS_FILE)) ?? '').checks
      const proof = parseProof(text, checks).proof
      if (!proof || proof.verdict !== 'fail') return null
      const issues = proofIssues(proof, checks)
      return { text: `The proof failed: these checks didn't pass against the running app. Treat each as a high issue, and use its check id as the issueId in fixes.json.\n${issues.map((issue) => `- ${issue.text}`).join('\n')}\n\nproof.json:\n${text}`, issueIds: issues.map((issue) => issue.id) }
    }
    try {
      const verdict = JSON.parse(text) as { verdict?: string; issues?: { id?: string }[] }
      if (verdict.verdict !== 'fail') return null
      return { text, issueIds: (verdict.issues ?? []).map((issue) => String(issue.id)) }
    } catch {
      return null
    }
  }

  /**
   * Runs any stage that isn't Plan, PR or Watch CI, entirely from its fields: where it works, whether it may
   * change files, what it must write, how it's done, and where it goes when its work fails. Output files are
   * read by name: build-notes.md can stop the ticket as Blocked and gives the commit its summary, the stage's
   * verdict file says pass or fail, and fixes.json answers the verdict that sent the work back here.
   */
  private async runStage(ticket: Ticket, stage: StageConfig, note?: string): Promise<void> {
    const project = this.project(ticket)
    const crew = this.crewFor(stage)
    const access = stageAccess(stage)
    let cwd: string
    let repoPaths: Record<string, string>
    let environment: Environment | null = null
    let repos: string
    if (stage.workspace === 'ticket-worktrees') {
      environment = await this.ensureEnvironment(ticket)
      if (!environment) return
      ticket = this.deps.tickets.get(ticket.id)
      const behind = await this.pullFromOrigin(ticket, environment.repos)
      if (behind) {
        this.stop(ticket, 'stuck', behind)
        return
      }
      // A sub-issue on its parent's branch catches up with the slices merged there at the start of each pass that
      // changes code, never mid-run. Other tickets merge their base only when resolving conflicts.
      const resolving = this.pendingMerges.delete(ticket.id)
      if (access === 'changes' && (resolving || Object.keys(ticket.baseBranches).length > 0)) {
        const merged = await this.startBaseMerge(ticket, environment, resolving ? 'resolve' : 'catch-up')
        if (typeof merged === 'string') {
          this.stop(ticket, 'stuck', merged)
          return
        }
        // Catching up with nothing new on the parent's branch says nothing to the agent.
        if (resolving || merged.length > 0) {
          this.merging.set(ticket.id, merged)
          note = [note, mergeNote(merged)].filter(Boolean).join('\n\n')
        }
      }
      cwd = await this.deps.workspaces.ticketFolder(project, project.repos[0], ticket.key)
      repoPaths = this.worktreePaths(environment)
      repos = this.repoLines(project, repoPaths, (repo) =>
        access === 'changes' && ticket.affectedRepos.includes(repo.name) ? `changes, on a branch from ${ticketBase(ticket, repo)}` : ticket.affectedRepos.includes(repo.name) ? 'read-only' : `read-only, detached at ${repo.defaultBranch}`
      )
    } else {
      const checkout = await this.deps.workspaces.refreshPlanCheckout(project)
      cwd = checkout.path
      repoPaths = Object.fromEntries(checkout.repos.map((repo) => [repo.name, repo.path]))
      repos = this.repoLines(project, repoPaths, () => 'read-only')
    }

    const proveChecks = stage.kind === 'prove' ? await this.readOutput(ticket, CHECKS_FILE) : null
    if (stage.kind === 'prove' && proveChecks === null) {
      this.stop(ticket, 'stuck', "There's no checks.md to prove. This ticket's plan was approved without checks: take it back to Plan so the planner writes them, or remove the Prove stage.")
      return
    }
    const answering = this.failedVerdict(ticket, stage)
    const previous = answering ? await this.verdictIssues(ticket, answering) : null
    const ownVerdict = verdictFile(stage)
    const recheck = ownVerdict !== null && (ticket.loops[stage.id]?.failures ?? 0) > 0
    const firstAffected = project.repos.find((repo) => ticket.affectedRepos.includes(repo.name)) ?? project.repos[0]
    const prompt = await this.promptFor(ticket, stage, crew, {
      'workspace.repos': repos,
      'base.ref': `origin/${ticketBase(ticket, firstAffected)}`,
      'env.summary': this.envSummary(environment ?? undefined),
      'outputs.plan': (await this.readOutput(ticket, 'plan.md')) ?? '',
      'outputs.build_notes': (await this.readOutput(ticket, 'build-notes.md')) ?? '',
      'outputs.review': (await this.readOutput(ticket, 'review.json')) ?? '',
      'review.previous': previous?.text ?? (recheck && ownVerdict ? ((await this.readOutput(ticket, ownVerdict)) ?? '') : ''),
      'fixes.current': recheck ? ((await this.readOutput(ticket, 'fixes.json')) ?? '') : ''
    })
    if (!this.isResuming(ticket.id)) {
      if (recheck && ownVerdict) await this.keepHistory(ticket, ownVerdict, historyName(ownVerdict, `before-${ticket.loop}`))
      for (const output of stage.outputs) await this.removeOutput(ticket, output)
      if (previous) await this.removeOutput(ticket, 'fixes.json')
      if (stage.kind === 'prove') await this.clearProof(ticket)
    }

    await this.startRun(ticket, stage, { cwd, prompt, profile: access === 'changes' ? 'build' : 'review', crew, note, repoPaths }, async (current, runId) => {
      const problems: { file: string; problems: string[] }[] = []
      let notes: ParsedBuildNotes | null = null
      let verdict: Review | null = null
      // A Prove stage's verdict: whether every check passed.
      let proved: boolean | null = null
      for (const output of stage.outputs) {
        const text = await this.readOutput(current, output)
        if (text === null) {
          problems.push({ file: output, problems: [`${output} wasn't written`] })
        } else if (output === 'build-notes.md') {
          notes = parseBuildNotes(text)
          if (notes.problems.length > 0) problems.push({ file: output, problems: notes.problems })
        } else if (output === ownVerdict && stage.kind === 'prove') {
          const parsed = parseProof(text, parseChecks(proveChecks ?? '').checks)
          const missing = parsed.proof ? await this.missingEvidence(current, evidenceFiles(parsed.proof)) : []
          if (!parsed.proof) problems.push({ file: output, problems: parsed.problems })
          else if (missing.length > 0) problems.push({ file: output, problems: missing.map((path) => `${path} is named as evidence but the file isn't there`) })
          else proved = parsed.proof.verdict === 'pass'
        } else if (output === ownVerdict) {
          // Review audits every behaviour in the ticket's spec, when it has one.
          const spec = stage.kind === 'review' ? await this.readOutput(current, 'spec.md') : null
          const specIds = spec === null ? [] : parseSpec(spec).behaviours.map((behaviour) => behaviour.id)
          const parsed = parseReview(text, project.repos.map((repo) => repo.name), specIds)
          verdict = parsed.review
          if (!parsed.review) problems.push({ file: output, problems: parsed.problems })
        } else if (output === REVIEWER_NOTES) {
          const parsed = parseReviewerNotes(text, project.repos.map((repo) => repo.name))
          if (!parsed.repos) problems.push({ file: output, problems: parsed.problems })
        }
      }
      if (notes?.blocked) {
        this.endRun(current)
        this.stop(this.deps.tickets.get(current.id), 'blocked', notes.blocked)
        return
      }
      // Repos that check commit messages get the subject the builder gave, once it passes their rules.
      const commits = environment && access === 'changes' && stage.after.some((action) => action.type === 'commit') && (!notes || notes.problems.length === 0) ? await this.commitSubjects(current, environment, notes) : null
      if (commits && commits.problems.length > 0) problems.push({ file: 'build-notes.md', problems: commits.problems })
      if (previous) {
        const fixesText = await this.readOutput(current, 'fixes.json')
        const fixes = fixesText === null ? ["fixes.json wasn't written"] : parseFixes(fixesText, previous.issueIds).problems
        if (fixes.length > 0) problems.push({ file: 'fixes.json', problems: fixes })
      }
      const merge = this.merging.get(current.id)
      if (merge) {
        const left = await this.conflictMarkersLeft(project, merge)
        if (left.length > 0) problems.push({ file: 'the merge', problems: left })
        else this.merging.delete(current.id)
      }
      if (problems.length > 0) {
        if (this.requestFix(runId, problems[0].file, problems[0].problems)) return
        this.endRun(current)
        this.stop(this.deps.tickets.get(current.id), 'stuck', `${problems[0].file} isn't valid after one fix request: ${problems[0].problems.join('; ')}`)
        return
      }
      if (stage.doneWhen === 'approval') {
        this.needsYou(current, 'approval', `${stage.name} is ready for your approval`)
        return
      }
      let ended = this.endRun(current)
      if (notes?.blockedNote) this.deps.tickets.log(ended.id, 'note', `${crew.name}: ${notes.blockedNote}`)
      for (const output of [...stage.outputs, ...(previous ? ['fixes.json'] : [])]) await this.keepHistory(ended, output, historyName(output, String(ended.loop)))

      if (environment && access === 'read-only') await this.discardStageChanges(ended, environment, crew)
      if (environment && access === 'changes' && !(await this.commitAndPush(ended, stage, notes?.summary ?? '', environment, commits?.subjects ?? {}))) return

      if (stage.doneWhen === 'command' && stage.doneCommand) {
        const runner = this.runner(project)
        const result = await runner.exec(runner.shell(stage.doneCommand), { cwd, timeoutMs: 15 * 60_000 })
        if (result.code !== 0) {
          await this.failed(ended, stage, `${stage.doneCommand} failed: ${(result.stderr || result.stdout).trim().slice(-500)}`)
          return
        }
      }
      if (readsVerdict(stage) && (stage.kind === 'prove' ? proved !== true : (verdict as Review | null)?.verdict !== 'pass')) {
        await this.failed(ended, stage, `${stage.name} failed`)
        return
      }
      if (ended.returnedFrom === stage.id) ended = this.update(ended.id, { returnedFrom: null })
      await this.runActions(ended, stage.after)
      if (stage.doneWhen === 'review-pass') {
        this.needsYou(ended, 'manual-review', `${stage.name} passed. Your turn to check it.`)
        return
      }
      await this.advance(this.deps.tickets.get(ended.id))
    })
  }

  /** Empties the proof folder for a fresh Prove pass, keeping what the builder recorded of the base branch (*-before.json). */
  private async clearProof(ticket: Ticket): Promise<void> {
    const runner = this.runner(this.project(ticket))
    const dir = runner.join(await this.outputsDir(ticket), PROOF_DIR)
    await runner.exec(['sh', '-c', 'mkdir -p "$1" && find "$1" -type f ! -name "*-before.json" -delete', 'sh', dir])
  }

  /** The evidence files a proof names that aren't on disk. */
  private async missingEvidence(ticket: Ticket, paths: string[]): Promise<string[]> {
    const runner = this.runner(this.project(ticket))
    const dir = await this.outputsDir(ticket)
    const missing: string[] = []
    for (const path of paths) {
      const found = await runner.exec(['test', '-s', runner.join(dir, path)])
      if (found.code !== 0) missing.push(path)
    }
    return missing
  }

  /** A read-only stage changed files: throw the changes away and say so. */
  private async discardStageChanges(ticket: Ticket, environment: Environment, crew: CrewMember): Promise<void> {
    const runner = this.runner(this.project(ticket))
    for (const repo of environment.repos) {
      const changed = await changedFiles(runner, repo.path)
      if (changed.length > 0) {
        await discardChanges(runner, repo.path)
        this.deps.tickets.log(ticket.id, 'warning', `${crew.name} changed files in ${repo.name} during ${this.stage(ticket)?.name ?? 'a read-only stage'}; Eregion discarded them: ${changed.map((line) => line.replace(/^.. /, '')).join(', ')}`)
      }
    }
  }

  /** Commits and pushes the stage's work when its after-actions say so. Returns false when the ticket stopped. */
  private async commitAndPush(ticket: Ticket, stage: StageConfig, summary: string, environment: Environment, subjects: Record<string, string> = {}): Promise<boolean> {
    const project = this.project(ticket)
    const runner = this.runner(project)
    if (stage.after.some((action) => action.type === 'commit')) {
      const commits: string[] = []
      for (const repo of environment.repos.filter((item) => item.branch !== null)) {
        // A repo that checks commit messages gets the builder's subject; a stage without build notes gets a plain chore one.
        const config = project.repos.find((item) => item.id === repo.repoId)
        const rules = config ? await commitRules(runner, config) : null
        const subject = rules?.conventional
          ? (subjects[repo.name] ?? conventionalSubject('chore', ticket.key, `${stage.name} pass ${ticket.loop}`))
          : `${ticket.key}: ${ticket.title} (${stage.name.toLowerCase()} pass ${ticket.loop})`
        const sha = await commitAll(runner, repo.path, subject, summary)
        if (sha) commits.push(`${repo.name} ${sha}`)
      }
      this.deps.tickets.log(ticket.id, 'git', commits.length ? `Committed ${commits.join(', ')}` : 'Nothing to commit')
    }
    // With an Interactive review still to come, nothing is pushed until you've walked through it: the PR stage pushes.
    if (stage.after.some((action) => action.type === 'push') && holdsPushes(this.stages(ticket), stage.id)) {
      this.deps.tickets.log(ticket.id, 'git', 'Not pushed yet: Interactive review comes first')
    } else if (stage.after.some((action) => action.type === 'push')) {
      for (const repo of environment.repos.filter((item) => item.branch !== null)) {
        if (!(await hasOrigin(runner, repo.path))) continue
        const behind = await this.pullFromOrigin(ticket, [repo])
        if (behind) {
          this.stop(ticket, 'stuck', behind)
          return false
        }
        try {
          await pushBranch(runner, repo.path, repo.branch as string)
          this.deps.tickets.log(ticket.id, 'git', `Pushed ${repo.branch} in ${repo.name}`)
        } catch (error) {
          this.stop(ticket, 'stuck', `Couldn't push ${repo.name}: ${(error as Error).message}`)
          return false
        }
      }
    }
    return true
  }

  /**
   * The stage's work failed (a fail verdict, or its done command failing). With an on-fail loop it goes back
   * to that stage until the limit, then stops at the loop limit; without one it stops and asks you.
   */
  private async failed(ticket: Ticket, stage: StageConfig, detail: string): Promise<void> {
    const returnTo = stage.onFailure ? stageById(this.stages(ticket), stage.onFailure.returnTo) : undefined
    if (!stage.onFailure || !returnTo) {
      this.stop(ticket, 'stuck', `${detail}. Fix it and start the stage again, or go back to Plan.`)
      return
    }
    const { failures, allowed } = stageLoops(ticket, stage.id, stage.onFailure.maxLoops)
    const loops = { ...ticket.loops, [stage.id]: { failures: failures + 1, extra: ticket.loops[stage.id]?.extra ?? 0 } }
    if (failures + 1 < allowed) {
      const next = this.update(ticket.id, { loops, returnedFrom: stage.id, loop: ticket.loop + 1 }, `${stage.name} failed (loop ${failures + 1} of ${allowed}). Back to ${returnTo.name}.`)
      await this.enter(next, returnTo)
    } else {
      const stopped = this.update(ticket.id, { loops, returnedFrom: stage.id })
      this.stop(stopped, 'loop_limit', `${stage.name} failed on loop ${failures + 1} of ${allowed}. Allow one more loop, or go back to Plan.`)
    }
  }

  async runActions(ticket: Ticket, actions: StageConfig['after']): Promise<void> {
    for (const action of actions) {
      if (action.type === 'notify') this.deps.integrations?.notify?.(`${ticket.key}: ${ticket.title}`, `${this.stage(ticket)?.name ?? 'Stage'} finished`)
      if (action.type === 'run') {
        const project = this.project(ticket)
        const runner = this.runner(project)
        const cwd = await this.deps.workspaces.ticketFolder(project, project.repos[0], ticket.key)
        const result = await runner.exec(runner.shell(action.command), { cwd, timeoutMs: 15 * 60_000 })
        this.deps.tickets.log(ticket.id, result.code === 0 ? 'action' : 'warning', `${action.command}: exit ${result.code}`)
      }
    }
  }

  /** You checked a stage whose verdict passed: carry on. */
  approveReview(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      if (ticket.waitingFor !== 'manual-review') throw new Error(`${ticket.key} isn't waiting for your check`)
      await this.advance(this.update(ticketId, { status: 'running', waitingFor: null }, `You approved ${this.stage(ticket)?.name ?? 'the stage'}`))
    })
  }

  /**
   * You checked a stage and want more work: back to where its failed work would go (or the nearest earlier
   * stage that changes files), with your note. It doesn't use up a loop.
   */
  /**
   * Sends the ticket back to the nearest earlier stage that changes files (Build), with your note: from a stage
   * waiting for your check, or from Pull requests or Watch CI, whose fix run stops. From there it comes back
   * through the stages, and the PR stage updates the PRs it already opened.
   */
  sendBack(ticketId: number, note: string): Promise<void> {
    return this.serial(ticketId, async () => {
      let ticket = this.deps.tickets.get(ticketId)
      const shipping = ['pr', 'ci'].includes(this.stage(ticket)?.kind ?? '')
      if (!shipping && ticket.waitingFor !== 'manual-review' && ticket.waitingFor !== 'approval' && ticket.waitingFor !== 'walkthrough') throw new Error(`${ticket.key} isn't waiting for you to check it`)
      await this.beforeLeave?.(ticketId, 'You sent it back')
      const target = sendBackTarget(this.stages(ticket), ticket.stage)
      if (!target) throw new Error('There is no earlier stage that changes files')
      if (shipping && ticket.currentRunId !== null) {
        const runId = ticket.currentRunId
        ticket = this.deps.tickets.update(ticketId, { currentRunId: null })
        await this.deps.agents.stop(runId)
      }
      const next = this.update(this.endRun(ticket).id, { loop: ticket.loop + 1 }, `You sent it back to ${target.name}`)
      await this.enter(next, target, note.trim() || undefined)
    })
  }

  /**
   * Sends the ticket back to Build to resolve merge conflicts with its base. When Build starts, Eregion merges the
   * base branch into each changing repo's worktree without committing, so the conflicts are there to resolve, and
   * Build is told which files they're in. Its work can't be committed while a conflict marker is left, and the
   * commit that follows is the merge commit. Nothing is rebased or force-pushed.
   */
  async resolveConflicts(ticketId: number): Promise<void> {
    this.pendingMerges.add(ticketId)
    try {
      await this.sendBack(ticketId, 'Resolve the merge conflicts between this branch and its base branch.')
    } catch (error) {
      this.pendingMerges.delete(ticketId)
      throw error
    }
  }

  /**
   * Starts merging each changing repo's base into its worktree, without committing. A message when it can't. When
   * only catching a sub-issue up with its parent's branch, a repo with uncommitted changes is left for the next pass.
   */
  private async startBaseMerge(ticket: Ticket, environment: Environment, mode: 'resolve' | 'catch-up' = 'resolve'): Promise<BaseMerge[] | string> {
    const project = this.project(ticket)
    const merges: BaseMerge[] = []
    for (const state of environment.repos) {
      const repo = project.repos.find((item) => item.id === state.repoId)
      if (!repo || !ticket.affectedRepos.includes(repo.name) || !state.branch) continue
      const runner = this.runnerFor(repo.runtime, project)
      const dirty = await runner.exec(['git', 'status', '--porcelain', '--untracked-files=no'], { cwd: state.path, timeoutMs: 60_000 })
      if (dirty.stdout.trim() && mode === 'catch-up') {
        this.deps.tickets.log(ticket.id, 'git', `${repo.name} has uncommitted changes, so ${ticketBase(ticket, repo)} wasn't merged in this pass`)
        continue
      }
      if (dirty.stdout.trim()) return `${repo.name} has uncommitted changes, so the base branch can't be merged in. Commit or discard them, then resolve the conflicts again.`
      await runner.exec(['git', 'fetch', '--no-tags', 'origin', ticketBase(ticket, repo)], { cwd: state.path, timeoutMs: 120_000 })
      const base = `origin/${ticketBase(ticket, repo)}`
      const behind = Number((await runner.exec(['git', 'rev-list', '--count', `HEAD..${base}`], { cwd: state.path, timeoutMs: 60_000 })).stdout.trim() || '0')
      if (behind === 0) continue
      const result = await runner.exec(['git', 'merge', '--no-ff', '--no-commit', base], { cwd: state.path, timeoutMs: 120_000 })
      const conflicted = (await runner.exec(['git', 'diff', '--name-only', '--diff-filter=U'], { cwd: state.path, timeoutMs: 60_000 })).stdout.split('\n').filter(Boolean)
      if (result.code !== 0 && conflicted.length === 0) {
        await runner.exec(['git', 'merge', '--abort'], { cwd: state.path, timeoutMs: 60_000 })
        return `Merging ${base} into ${repo.name} failed: ${(result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')}`
      }
      merges.push({ repo: repo.name, path: state.path, base, files: conflicted })
      this.deps.tickets.log(ticket.id, 'git', conflicted.length > 0 ? `Merged ${base} into ${repo.name}: ${conflicted.length} file${conflicted.length === 1 ? '' : 's'} to resolve` : `Merged ${base} into ${repo.name} without conflicts`)
    }
    return merges
  }

  /** What's left of a merge being resolved: files still holding conflict markers, with where. */
  private async conflictMarkersLeft(project: Project, merges: BaseMerge[]): Promise<string[]> {
    const left: string[] = []
    for (const merge of merges) {
      if (merge.files.length === 0) continue
      const repo = project.repos.find((item) => item.name === merge.repo)
      if (!repo) continue
      const runner = this.runnerFor(repo.runtime, project)
      const found = await runner.exec(['git', 'grep', '-n', '--no-index', '-E', '^(<<<<<<<|>>>>>>>)( |$)', '--', ...merge.files], { cwd: merge.path, timeoutMs: 60_000 })
      for (const line of found.stdout.split('\n').filter(Boolean).slice(0, 10)) {
        const [file, number] = line.split(':')
        left.push(`${merge.repo}/${file} still has a conflict marker on line ${number}`)
      }
    }
    return left
  }

  /** Approves a stage that waits for your approval, then commits and pushes its work as its after-actions say. */
  approveStage(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      const stage = this.stage(ticket)
      if (ticket.waitingFor !== 'approval' || !stage || !isGenericStage(stage)) throw new Error('Nothing is waiting for approval')
      const ended = this.endRun(ticket)
      const environment = stage.workspace === 'ticket-worktrees' ? this.deps.workspaces.get(this.environmentKey(ended)) : undefined
      if (environment && stageAccess(stage) === 'read-only') await this.discardStageChanges(ended, environment, this.crewFor(stage))
      if (environment && stageAccess(stage) === 'changes') {
        const notes = stage.outputs.includes('build-notes.md') ? await this.readOutput(ended, 'build-notes.md') : null
        if (!(await this.commitAndPush(ended, stage, notes ? parseBuildNotes(notes).summary : '', environment))) return
      }
      await this.runActions(ended, stage.after)
      await this.advance(this.update(ticketId, { status: 'running', waitingFor: null }, `You approved ${stage.name}`))
    })
  }

  // ---------- When a ticket stops ----------

  /** Starts the current stage again with a fresh run. */
  retry(ticketId: number, note?: string): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      const stage = this.stage(ticket)
      if (!stage) throw new Error(`${ticket.key} isn't in a stage`)
      if (ticket.currentRunId !== null && this.deps.agents.liveState(ticket.currentRunId)) throw new Error('A run is still going')
      await this.enter(ticket, stage, note)
    })
  }

  backToPlan(ticketId: number, note: string): Promise<void> {
    return this.serial(ticketId, async () => {
      let ticket = this.deps.tickets.get(ticketId)
      if (ticket.currentRunId !== null) {
        const runId = ticket.currentRunId
        ticket = this.deps.tickets.update(ticketId, { currentRunId: null })
        await this.deps.agents.stop(runId)
      }
      const plan = this.stages(ticket).find((stage) => stage.kind === 'plan')
      if (!plan) throw new Error('This pipeline has no Plan stage')
      const reason = ticket.stopReason === 'blocked' && ticket.stopDetail ? `Build stopped because the plan doesn't cover this:\n${ticket.stopDetail}` : ''
      const message = [reason, note.trim()].filter(Boolean).join('\n\n') || 'Please revise the plan.'
      await this.enter(this.update(ticketId, { loop: ticket.loop + 1, planApprovedAt: null }, 'Back to Plan'), plan, message)
    })
  }

  allowOneMoreLoop(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      if (ticket.stopReason !== 'loop_limit') throw new Error(`${ticket.key} hasn't hit the loop limit`)
      const stage = this.stage(ticket)
      const returnTo = stage?.onFailure ? stageById(this.stages(ticket), stage.onFailure.returnTo) : undefined
      if (!stage || !returnTo) throw new Error(`${stage?.name ?? 'This stage'} has nowhere to go back to`)
      const entry = ticket.loops[stage.id] ?? { failures: 0, extra: 0 }
      const loops = { ...ticket.loops, [stage.id]: { ...entry, extra: entry.extra + 1 } }
      await this.enter(this.update(ticketId, { loops, loop: ticket.loop + 1 }, 'You allowed one more loop'), returnTo)
    })
  }

  releaseSlot(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      await this.teardown(ticket)
      this.update(ticketId, { stopDetail: `${ticket.stopDetail ?? 'Stopped'} The slot was released; retry setup when you're ready.` })
    })
  }

  /**
   * Merges the latest base branch into the ticket's worktrees and sets the environment up again,
   * for when a fix lands on main after the ticket's branch was cut.
   */
  updateFromBase(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      if (ticket.slot === null) throw new Error(`${ticket.key} doesn't have an environment yet`)
      if (ticket.currentRunId !== null && this.deps.agents.liveState(ticket.currentRunId)) throw new Error('An agent is working in the worktree. Stop the run first.')
      const project = this.project(ticket)
      const affectedRepoIds = project.repos.filter((repo) => ticket.affectedRepos.includes(repo.name)).map((repo) => repo.id)
      const environment = await this.deps.workspaces.updateFromBase(this.environmentKey(ticket), project, this.workspaceTicket(ticket, ticket.slot, affectedRepoIds), this.workspaceOptions(ticketId))
      const current = this.deps.tickets.get(ticketId)
      if (environment.phase !== 'ready') {
        this.stop(current, 'setup_failed', environment.error ?? 'Setup failed')
      } else if (current.stopReason === 'setup_failed') {
        this.update(ticketId, { stopDetail: 'Updated from the base branch and set up again. Start again to carry on.' }, 'Environment ready after updating from the base branch')
      } else {
        this.update(ticketId, {}, 'Environment ready after updating from the base branch')
      }
    })
  }

  /**
   * Pauses the running stage: the agent stops, but its conversation and what it wrote are kept, so Resume
   * carries on where it was. The environment keeps running.
   */
  pause(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      const stage = this.stage(ticket)
      if (ticket.currentRunId === null || !this.deps.agents.liveState(ticket.currentRunId) || !stage) throw new Error(`Nothing is running on ${ticket.key}`)
      const runId = ticket.currentRunId
      this.update(ticketId, { currentRunId: null, status: 'stopped', waitingFor: null, stopReason: null, stopDetail: null }, `Paused ${stage.name}`)
      await this.deps.agents.stop(runId)
    })
  }

  /**
   * Carries on a paused stage in the same conversation, when its agent can carry one on (otherwise the stage
   * starts again). Plan and the stages that run from their fields resume; PR and Watch CI start again.
   */
  resume(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      const ticket = this.deps.tickets.get(ticketId)
      const stage = this.stage(ticket)
      if (ticket.status !== 'stopped' || !stage) throw new Error(`${ticket.key} isn't paused`)
      const session = stage.kind === 'plan' || isGenericStage(stage) ? this.deps.agents.resumable(ticketId, stage.id) : null
      if (!session) {
        await this.enter(this.update(ticketId, {}, `Starting ${stage.name} again: its conversation can't be carried on`), stage)
        return
      }
      this.resuming.set(ticketId, session.sessionId)
      await this.runHandler(this.update(ticketId, { status: 'running', stopDetail: null }, `Resuming ${stage.name}`), stage)
    })
  }

  /**
   * Carries on the ticket's latest conversation with your message, once its run has ended. In Plan and the stages
   * that run from their fields, when the run is the current stage's, the stage itself picks up again in the same
   * conversation and checks its output as usual when the turn ends (the plan waits for approval again, a verdict is
   * read again). Anywhere else (PR, Watch CI, a finished ticket) it's a read-only talk with whoever ran it: the
   * ticket carries on as it was, and nothing is committed or pushed. Earlier runs can't be carried on.
   */
  continueConversation(ticketId: number, text: string, dictated = false): Promise<void> {
    return this.serial(ticketId, () => this.carryOn(ticketId, text, dictated))
  }

  /** continueConversation's work, for callers that already hold the ticket's lock. */
  private async carryOn(ticketId: number, text: string, dictated = false): Promise<void> {
    {
      const message = text.trim()
      if (!message) throw new Error('Write something first')
      const ticket = this.deps.tickets.get(ticketId)
      const latest = this.deps.agents.ticketRuns(ticketId).at(-1)?.run
      if (!latest) throw new Error(`${ticket.key} has no conversation to carry on yet`)
      if (this.deps.agents.liveState(latest.id)) {
        this.deps.agents.send(latest.id, message, 'now', dictated)
        return
      }
      if (ticket.status === 'running') throw new Error(`${ticket.key} is running: wait for it, or stop it first`)
      if (!latest.sessionId || !this.deps.agents.canFollowUp(latest.id)) throw new Error("This agent can't carry on the conversation")
      const stages = this.stages(ticket)
      const stage = this.stage(ticket)
      const project = this.project(ticket)
      if (stage && latest.stage === stage.id && (stage.kind === 'plan' || isGenericStage(stage))) {
        this.resuming.set(ticketId, latest.sessionId)
        const crew = this.crewFor(stage)
        await this.runHandler(this.update(ticketId, { status: 'running', waitingFor: null, stopReason: null, stopDetail: null }, `You carried on ${crew.name}'s conversation in ${stage.name}`), stage, message)
        return
      }
      const runStage = stageById(stages, latest.stage)
      const member = (latest.crewId !== null ? this.deps.crew.list().find((item) => item.id === latest.crewId) : undefined) ?? (runStage ? this.crewFor(runStage) : undefined)
      if (!member) throw new Error(`Nobody can carry on ${runStage?.name ?? latest.stage}: add a crew member first`)
      // The agent finds its saved conversation by the folder it ran in, so the talk starts in the same one.
      const inPlanCheckout = runStage?.kind === 'plan' || (runStage && isGenericStage(runStage) && runStage.workspace !== 'ticket-worktrees')
      const cwd = inPlanCheckout ? await this.deps.workspaces.planFolder(project) : await this.deps.workspaces.ticketFolder(project, project.repos[0], ticket.key)
      const runner = this.runner(project)
      await runner.exec(['mkdir', '-p', cwd])
      const environment = this.deps.workspaces.get(this.environmentKey(ticket))
      const outputs = await this.outputsDir(ticket)
      this.deps.agents.start({
        ticketId,
        stage: latest.stage,
        loop: latest.loop,
        crew: { ...member, adapter: latest.adapter, model: latest.model },
        runner,
        cwd,
        prompt: message,
        resume: latest.sessionId,
        profile: 'chat',
        addDirs: [outputs, ...(environment ? Object.values(this.worktreePaths(environment)) : [])],
        conversational: true,
        recordPrompt: true,
        promptDictated: dictated
      })
      this.deps.tickets.log(ticketId, 'pipeline', `You carried on ${member.name}'s conversation from ${runStage?.name ?? latest.stage} (read-only)`)
      this.deps.onTicketChanged(this.deps.tickets.get(ticketId))
    }
  }

  /** Whether the ticket's next run carries on a paused conversation (so the stage keeps what it already wrote). */
  isResuming(ticketId: number): boolean {
    return this.resuming.has(ticketId)
  }

  stopRun(ticketId: number): Promise<void> {
    const ticket = this.deps.tickets.get(ticketId)
    if (ticket.currentRunId === null) return Promise.resolve()
    return this.deps.agents.stop(ticket.currentRunId)
  }

  /** Puts a ticket back in the Backlog: stops its run, tears down its environment, keeps its branch. */
  discard(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      let ticket = this.deps.tickets.get(ticketId)
      if (ticket.currentRunId !== null) {
        const runId = ticket.currentRunId
        ticket = this.deps.tickets.update(ticketId, { currentRunId: null })
        await this.deps.agents.stop(runId)
      }
      await this.teardown(ticket)
      this.update(
        ticketId,
        { stage: 'backlog', status: 'idle', stopReason: null, stopDetail: null, waitingFor: null, loop: 1, loops: {}, returnedFrom: null, affectedRepos: [], planApprovedAt: null, pipelineVersion: null },
        'Moved back to Backlog'
      )
    })
  }

  /**
   * Takes a ticket back to Plan as if the plan had just been written: stops its run, tears down its environment
   * and deletes the ticket branch (on origin too, if it was pushed), takes every run after Plan off the ticket
   * (Costs still counts them), drops the log and output files since the plan was approved, and waits for you
   * to approve the plan again. The caller checks there are no PRs: those are for reviewers to see.
   */
  resetToPlan(ticketId: number): Promise<void> {
    return this.serial(ticketId, async () => {
      let ticket = this.deps.tickets.get(ticketId)
      const plan = this.stages(ticket).find((stage) => stage.kind === 'plan')
      if (!plan) throw new Error('This pipeline has no Plan stage')
      if (ticket.stage === 'backlog' || ticket.stage === 'done' || ticket.stage === plan.id) throw new Error(`${ticket.key} isn't past Plan`)
      if (ticket.currentRunId !== null) {
        const runId = ticket.currentRunId
        ticket = this.deps.tickets.update(ticketId, { currentRunId: null })
        await this.deps.agents.stop(runId)
      }
      await this.teardown(ticket)
      const project = this.project(ticket)
      if (ticket.branch) {
        const runner = this.runner(project)
        for (const repo of project.repos) {
          if (await branchExists(runner, repo.path, ticket.branch)) await gitIn(runner, repo.path, ['branch', '-D', ticket.branch])
          if ((await hasOrigin(runner, repo.path)) && (await gitOk(runner, repo.path, ['ls-remote', '--exit-code', '--heads', 'origin', ticket.branch]))) {
            await gitIn(runner, repo.path, ['push', '--quiet', 'origin', '--delete', ticket.branch], 180_000)
          }
        }
      }
      const runs = this.deps.agents.ticketRuns(ticketId).map((item) => item.run)
      const removed = runs.filter((run) => run.stage !== plan.id)
      this.deps.agents.markReset(removed.map((run) => run.id))
      this.deps.tickets.dropLogSincePlanApproved(ticketId)
      // Everything the later stages wrote goes; the plan and spec, and their earlier approved versions, stay.
      const runner = this.runner(project)
      await runner.exec(['sh', '-c', 'cd "$1" 2>/dev/null && find . -type f ! -path ./plan.md ! -path ./spec.md ! -path "./history/plan-*" ! -path "./history/spec-*" -delete; true', 'sh', await this.outputsDir(ticket)])
      const names = this.stages(ticket)
      const counts = [...new Set(removed.map((run) => run.stage))].map((id) => {
        const n = removed.filter((run) => run.stage === id).length
        return `${n} ${names.find((stage) => stage.id === id)?.name ?? id} ${n === 1 ? 'run' : 'runs'}`
      })
      const what = counts.length ? `removed ${counts.join(', ')} and their changes` : 'removed the changes'
      ticket = this.update(
        ticketId,
        { stage: plan.id, status: 'needs_you', waitingFor: 'approval', stopReason: null, stopDetail: null, loops: {}, returnedFrom: null, affectedRepos: [], planApprovedAt: null, currentRunId: null },
        `Reset to Plan: ${what}. Approve the plan to build again.`
      )
      try {
        await this.deps.integrations?.stageEntered?.(ticket, plan, project)
      } catch (error) {
        this.deps.tickets.log(ticketId, 'warning', `Couldn't update the tracker: ${(error as Error).message}`)
      }
    })
  }

  /** After a restart no agent run is live: tickets that were running need you to start them again. */
  recover(): void {
    for (const ticket of this.deps.tickets.active()) {
      if (ticket.status === 'running') this.stop(ticket, 'stuck', 'Eregion was closed while this was running. Start it again to carry on.')
    }
  }
}

/** A base branch merged into a ticket worktree for Build to resolve. */
interface BaseMerge {
  repo: string
  path: string
  base: string
  /** The files that conflicted. */
  files: string[]
}

/** What Build is told about a merge it's resolving. */
export function mergeNote(merges: BaseMerge[]): string {
  const conflicted = merges.filter((merge) => merge.files.length > 0)
  if (merges.length === 0) return '## Merge conflicts\nThe branch already has everything from its base branch, so there was nothing to merge. Check the work still runs and say so in build-notes.md.'
  const lines = [
    '## Merge conflicts',
    `Eregion has merged the base branch into the ticket branch without committing (${merges.map((merge) => `${merge.base} into ${merge.repo}`).join(', ')}).`,
    conflicted.length > 0
      ? 'Resolve every conflict in the files below. Keep the intent of both sides: what the ticket changed and what landed on the base branch since. Remove every conflict marker, then run the checks. Don\'t commit, abort the merge or rebase: Eregion commits the merge once you\'re done.'
      : 'It merged without conflicts. Run the checks to make sure the work still runs with what landed on the base branch. Don\'t commit: Eregion commits the merge.',
    ...conflicted.flatMap((merge) => merge.files.map((file) => `- ${merge.repo}/${file}`))
  ]
  return lines.join('\n')
}
