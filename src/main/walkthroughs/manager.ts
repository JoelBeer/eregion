import { findingPlacement } from '@shared/agentReview'
import { ticketBase } from '@shared/subIssues'
import type { Environment } from '@shared/environment'
import type { Project, Repo } from '@shared/model'
import { stageById, type StageConfig } from '@shared/pipeline'
import { composePrompt } from '@shared/prompts'
import { parsePrLink, reviewSlug, type Review } from '@shared/reviews'
import type { CrewMember } from '@shared/runs'
import type { RepoDiff } from '@shared/ticketDetail'
import { render } from '@shared/template'
import type { Ticket } from '@shared/tickets'
import {
  CHANGE_REQUESTS_FILE,
  checkAgainstDiff,
  checkSources,
  diffHunks,
  estimatedMinutes,
  mergeChunk,
  parseChangeNotes,
  parseChangeRequests,
  parseChunk,
  parseWalkthrough,
  scratchBranch,
  stopsChangedBy,
  stopsToWrite,
  WALKTHROUGH_FILE,
  walkthroughSubject,
  type ChangeRequest,
  type ChangeState,
  type SourceFiles,
  type Walkthrough,
  type WalkthroughChange,
  type WalkthroughKind,
  type WalkthroughState,
  type WalkthroughStop,
  type WalkthroughView
} from '@shared/walkthrough'
import { WALKTHROUGH_CHANGE_PROMPT, WALKTHROUGH_CHUNK_PROMPT, WALKTHROUGH_CI_EXTRA, WALKTHROUGH_PR_PROMPT, WALKTHROUGH_SEND_BACK_EXTRA } from '@shared/walkthroughPrompts'
import type { AgentManager, RunNotice } from '../agents/manager'
import type { SessionOutcome } from '../agents/session'
import type { Db } from '../db'
import type { DiffTarget } from '../diffs'
import type { GitHubReviews } from '../integrations/githubReviews'
import type { PipelineEngine } from '../pipeline/engine'
import type { PrStore } from '../pipeline/prs'
import type { ReviewStore } from '../reviews/store'
import type { Runner, RunnerFor } from '../runner/types'
import { changedFiles, discardChanges, ensureWorktree, gitIn, mergeBase, pushBranch, removeWorktree } from '../workspace/git'
import { commitRules } from '../workspace/commitRules'

interface Row {
  id: number
  ticket_id: number | null
  review_id: number | null
  kind: WalkthroughKind
  stage_id: string | null
  guide_crew_id: number | null
  guide_run_id: number | null
  chunk_run_id: number | null
  writing: string
  from_shas: string
  to_shas: string
  final_shas: string | null
  state: WalkthroughState
  stop_id: string | null
  seen: string
  ci: string | null
  note: string | null
}

interface ChangeRow {
  id: number
  walkthrough_id: number
  request_id: string
  stop_id: string
  request: string
  state: ChangeState
  run_id: number | null
  checkpoints: string
  subject: string | null
  commits: string
  comment: string | null
  note: string | null
}

/** A CI fix held for its walkthrough: what Watch CI needs to push it, or to stop, at Finish. */
export interface HeldFix {
  prId: number
  pr: string
  repoId: number
  check: string
  attempt: number
  runId: number
  log: string
  notes: string
  /** The fix's own commit on the scratch branch, and the subject it gets on the ticket branch. */
  checkpoint: string
  subject: string
  body: string
}

/** One repo of a walkthrough: where its code is, and the range walked through. */
interface Place {
  repo: Repo
  runner: Runner
  /** The ticket's worktree (on the scratch branch while the walkthrough is open), or the review's. */
  path: string
  /** The ticket branch, for a ticket's walkthrough. */
  branch: string | null
  from: string
  to: string
}

export interface WalkthroughDeps {
  db: Db
  engine: PipelineEngine
  agents: AgentManager
  prs: PrStore
  reviews: ReviewStore
  runnerFor: RunnerFor
  github: GitHubReviews
  /** A review's diff as the Review screen shows it, for placing draft comments. */
  reviewDiff(reviewId: number): Promise<RepoDiff[]>
  /** An agent review's findings on a review, to mention in the stops they're on. */
  findings(reviewId: number): Promise<{ id: string; path: string; line: number | null; title: string }[]>
  changed(view: { id: number; ticketId: number | null; reviewId: number | null; projectId: number }): void
}

const json = <T>(text: string | null | undefined, fallback: T): T => {
  if (!text) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

/**
 * Interactive review (plan 8). A guide agent prepares a walkthrough of a change in chunks (the outline and the
 * Start here stops first, the rest a stop or two ahead of you), then stays in the conversation. Changes you agree
 * are made one at a time by sub-agents on a scratch branch, each shown at the end as a stop of its own, and nothing
 * is committed to the ticket branch or pushed until you've approved or rejected every one and finished.
 */
export class WalkthroughManager {
  /** One thing at a time per walkthrough: turns, chunks, changes and your clicks don't overlap. */
  private readonly locks = new Map<number, Promise<unknown>>()
  /** Guide runs whose first turn (the outline) has been asked to fix its file once. */
  private readonly fixAsked = new Set<number>()
  /** Change requests already read from change-requests.json, per walkthrough. */
  private readonly listened = new Set<number>()

  constructor(private readonly deps: WalkthroughDeps) {
    const { db } = deps
    // Nothing a walkthrough starts outlives the app: chunks and sub-agents left going stopped with it.
    db.prepare("UPDATE walkthroughs SET chunk_run_id = NULL, writing = '[]' WHERE state IN ('preparing', 'ready')").run()
    db.prepare("UPDATE walkthrough_changes SET state = 'failed', note = 'Eregion was closed while this change was being made. Try it again, or drop it.' WHERE state IN ('running', 'checking')").run()
  }

  private serial<T>(id: number, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve()
    const next = previous.then(task, task)
    this.locks.set(
      id,
      next.catch(() => undefined)
    )
    return next
  }

  // ---------- Rows ----------

  private row(id: number): Row {
    const row = this.deps.db.prepare('SELECT * FROM walkthroughs WHERE id = ?').get(id) as Row | undefined
    if (!row) throw new Error(`No walkthrough ${id}`)
    return row
  }

  private update(id: number, patch: Partial<Omit<Row, 'id'>>, finished = false): void {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined)
    const sets = entries.map(([column]) => `${column} = ?`)
    if (finished) sets.push("finished_at = datetime('now')")
    if (sets.length === 0) return
    this.deps.db.prepare(`UPDATE walkthroughs SET ${sets.join(', ')} WHERE id = ?`).run(...entries.map(([, value]) => value as string | number | null), id)
  }

  private changeRows(id: number): ChangeRow[] {
    return this.deps.db.prepare('SELECT * FROM walkthrough_changes WHERE walkthrough_id = ? ORDER BY id').all(id) as ChangeRow[]
  }

  private changeRow(id: number, requestId: string): ChangeRow {
    const row = this.deps.db.prepare('SELECT * FROM walkthrough_changes WHERE walkthrough_id = ? AND request_id = ?').get(id, requestId) as ChangeRow | undefined
    if (!row) throw new Error(`No change ${requestId}`)
    return row
  }

  private updateChange(rowId: number, patch: Partial<Omit<ChangeRow, 'id' | 'walkthrough_id'>>): void {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined)
    if (entries.length === 0) return
    this.deps.db.prepare(`UPDATE walkthrough_changes SET ${entries.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, value]) => value as string | number | null), rowId)
  }

  /** The latest walkthrough of a ticket or a review. */
  private latest(subject: { ticketId: number } | { reviewId: number }): Row | null {
    const row = 'ticketId' in subject
      ? this.deps.db.prepare('SELECT * FROM walkthroughs WHERE ticket_id = ? ORDER BY id DESC LIMIT 1').get(subject.ticketId)
      : this.deps.db.prepare('SELECT * FROM walkthroughs WHERE review_id = ? ORDER BY id DESC LIMIT 1').get(subject.reviewId)
    return (row as Row | undefined) ?? null
  }

  /** The walkthrough still open on a ticket: preparing, ready or finishing. */
  openFor(ticketId: number): Row | null {
    return (this.deps.db.prepare("SELECT * FROM walkthroughs WHERE ticket_id = ? AND state IN ('preparing', 'ready', 'finishing') ORDER BY id DESC LIMIT 1").get(ticketId) as Row | undefined) ?? null
  }

  private projectOf(row: Row): Project {
    if (row.ticket_id !== null) return this.deps.engine.project(this.deps.engine.deps.tickets.get(row.ticket_id))
    return this.deps.engine.deps.projects.get(this.deps.reviews.get(row.review_id as number).projectId)
  }

  private emit(row: Row): void {
    this.deps.changed({ id: row.id, ticketId: row.ticket_id, reviewId: row.review_id, projectId: this.projectOf(row).id })
  }

  // ---------- Where things are ----------

  /** The folder a walkthrough's files are written to: beside the ticket's outputs, or beside the review worktrees. */
  async dir(row: Row): Promise<{ runner: Runner; path: string }> {
    const project = this.projectOf(row)
    if (row.ticket_id !== null) {
      const ticket = this.deps.engine.deps.tickets.get(row.ticket_id)
      const runner = this.deps.engine.runner(project)
      return { runner, path: runner.join(await this.deps.engine.outputsDir(ticket), 'walkthroughs', String(row.id)) }
    }
    const review = this.deps.reviews.get(row.review_id as number)
    const repo = this.repoOf(project, review.repoId)
    const runner = this.deps.runnerFor(repo.runtime, project)
    return { runner, path: await this.deps.engine.deps.workspaces.reviewWorktreePath(project, repo, runner.join('.agent', `${reviewSlug(repo.name, this.reviewTarget(review))}-walk-${row.id}`)) }
  }

  private repoOf(project: Project, repoId: number): Repo {
    const repo = project.repos.find((item) => item.id === repoId)
    if (!repo) throw new Error(`Repo ${repoId} isn't in ${project.name}`)
    return repo
  }

  private reviewTarget(review: Review): { prNumber: number } | { branch: string } {
    return review.kind === 'pr' && review.prNumber !== null ? { prNumber: review.prNumber } : { branch: review.headRef }
  }

  /** Each repo walked through: the ticket's worktrees (or the review's), and its range. */
  private async places(row: Row): Promise<Place[]> {
    const project = this.projectOf(row)
    const from = json<Record<string, string>>(row.from_shas, {})
    const to = json<Record<string, string>>(row.to_shas, {})
    if (row.review_id !== null) {
      const review = this.deps.reviews.get(row.review_id)
      const repo = this.repoOf(project, review.repoId)
      const path = await this.deps.engine.deps.workspaces.reviewWorktreePath(project, repo, reviewSlug(repo.name, this.reviewTarget(review)))
      return [{ repo, runner: this.deps.runnerFor(repo.runtime, project), path, branch: null, from: from[repo.name], to: to[repo.name] }]
    }
    const ticket = this.deps.engine.deps.tickets.get(row.ticket_id as number)
    const environment = this.deps.engine.deps.workspaces.get(`ticket:${ticket.id}`)
    const places: Place[] = []
    for (const name of Object.keys(to)) {
      const repo = project.repos.find((item) => item.name === name)
      if (!repo) continue
      const worktree = environment?.repos.find((item) => item.repoId === repo.id)
      const path = worktree?.path ?? (await this.deps.engine.deps.workspaces.worktreePath(project, repo, ticket.key))
      places.push({ repo, runner: this.deps.runnerFor(repo.runtime, project), path, branch: worktree?.branch ?? ticket.branch, from: from[name], to: to[name] })
    }
    return places
  }

  /** Where the guide reads a ticket's code: a detached worktree of its own at the range's end, so a sub-agent's half-done work never shows. */
  private async guidePath(row: Row, place: Place): Promise<string> {
    if (row.review_id !== null) return place.path
    const project = this.projectOf(row)
    const ticket = this.deps.engine.deps.tickets.get(row.ticket_id as number)
    const folder = await this.deps.engine.deps.workspaces.ticketFolder(project, place.repo, `${ticket.key}-walkthrough`)
    return place.runner.join(folder, place.repo.name)
  }

  /** The diff targets of `walkthrough:<id>` (the range) and `walkthrough:<id>:<change>` (one change's own commits). */
  async targets(id: number, change: string | null): Promise<DiffTarget[]> {
    const row = this.row(id)
    const places = await this.places(row)
    if (change) {
      const checkpoints = json<Record<string, string>>(this.changeRow(id, change).checkpoints, {})
      return places
        .filter((place) => checkpoints[place.repo.name])
        .map((place) => ({ repo: place.repo.name, repoId: place.repo.id, mainPath: place.repo.path, runner: place.runner, path: place.path, base: `${checkpoints[place.repo.name]}^`, head: checkpoints[place.repo.name], branch: place.branch, navigable: false }))
    }
    return places.filter((place) => place.from && place.to).map((place) => ({ repo: place.repo.name, repoId: place.repo.id, mainPath: place.repo.path, runner: place.runner, path: place.path, base: place.from, head: place.to, branch: place.branch, navigable: row.review_id !== null }))
  }

  // ---------- The view ----------

  private async readWalkthrough(row: Row): Promise<Walkthrough | null> {
    const { runner, path } = await this.dir(row)
    return json<Walkthrough | null>(await runner.readFile(runner.join(path, 'walkthrough.eregion.json')), null)
  }

  private async saveWalkthrough(row: Row, walkthrough: Walkthrough): Promise<void> {
    const { runner, path } = await this.dir(row)
    await runner.writeFile(runner.join(path, 'walkthrough.eregion.json'), JSON.stringify(walkthrough, null, 2))
  }

  private change(row: ChangeRow): WalkthroughChange {
    const request = json<ChangeRequest>(row.request, { id: row.request_id, stopId: row.stop_id, summary: '', instructions: '', files: [] })
    return {
      id: row.request_id,
      stopId: row.stop_id,
      summary: request.summary,
      instructions: request.instructions,
      specChange: request.specChange ?? [],
      state: row.state,
      runId: row.run_id,
      note: row.note,
      repos: Object.keys(json<Record<string, string>>(row.checkpoints, {})),
      comment: json<{ path: string; line: number | null } | null>(row.comment, null)
    }
  }

  async view(id: number): Promise<WalkthroughView> {
    const row = this.row(id)
    const walkthrough = await this.readWalkthrough(row)
    const changes = this.changeRows(id).map((item) => this.change(item))
    const seen = json<string[]>(row.seen, [])
    const changedBy: Record<string, string> = {}
    if (walkthrough) {
      for (const change of this.changeRows(id).filter((item) => item.state === 'ready' || item.state === 'approved')) {
        const files = walkthrough.stops.find((stop) => stop.change === change.request_id)?.ranges ?? []
        for (const stopId of stopsChangedBy(walkthrough.stops, files)) if (!seen.includes(stopId) && !changedBy[stopId]) changedBy[stopId] = change.request_id
      }
    }
    const ci = json<HeldFix | null>(row.ci, null)
    let sources: SourceFiles = {}
    try {
      sources = await this.sourceFiles(row)
    } catch {
      sources = {}
    }
    return {
      id,
      kind: row.kind,
      ticketId: row.ticket_id,
      reviewId: row.review_id,
      state: row.state,
      note: row.note,
      guideRunId: row.guide_run_id,
      guideName: this.guideCrew(row)?.name ?? 'The guide',
      chunkRunId: row.chunk_run_id,
      writing: json<string[]>(row.writing, []),
      walkthrough,
      stopId: row.stop_id,
      seen,
      changes,
      changedBy,
      subject: walkthroughSubject(id),
      sources,
      ciFix: ci ? { check: ci.check, pr: ci.pr } : null,
      minutes: walkthrough ? estimatedMinutes(walkthrough) : 0
    }
  }

  async get(subject: { ticketId: number } | { reviewId: number }): Promise<WalkthroughView | null> {
    const row = this.latest(subject)
    return row ? this.view(row.id) : null
  }

  private guideCrew(row: Row): CrewMember | null {
    if (row.guide_crew_id === null) return null
    try {
      return this.deps.engine.deps.crew.get(row.guide_crew_id)
    } catch {
      return null
    }
  }

  // ---------- Starting: a ticket's stage ----------

  /**
   * The Interactive review stage's handler: works out what's new since the last walkthrough, puts the ticket's
   * worktrees on the scratch branch, and starts the guide on the outline and the Start here stops. A walkthrough
   * already open (the stage started again after a restart) carries on instead.
   */
  async enterStage(ticket: Ticket, stage: StageConfig): Promise<void> {
    const { engine } = this.deps
    const open = this.openFor(ticket.id)
    if (open && open.kind === 'stage') {
      if (open.state === 'ready') {
        engine.needsYou(ticket, 'walkthrough', await this.readyMessage(open))
        return
      }
      await this.startGuide(open, stage)
      return
    }
    const environment = await engine.ensureEnvironment(ticket)
    if (!environment) return
    ticket = engine.deps.tickets.get(ticket.id)
    const project = engine.project(ticket)
    const last = this.deps.db.prepare("SELECT * FROM walkthroughs WHERE ticket_id = ? AND kind IN ('stage', 'ci-fix') AND state = 'finished' ORDER BY id DESC LIMIT 1").get(ticket.id) as Row | undefined
    const finals = json<Record<string, string>>(last?.final_shas, {})
    const from: Record<string, string> = {}
    const to: Record<string, string> = {}
    for (const worktree of environment.repos.filter((item) => item.branch !== null)) {
      const repo = this.repoOf(project, worktree.repoId)
      const runner = this.deps.runnerFor(repo.runtime, project)
      const head = await gitIn(runner, worktree.path, ['rev-parse', 'HEAD'])
      const start = finals[repo.name] ?? (await mergeBase(runner, worktree.path, `origin/${ticketBase(ticket, repo)}`, head).catch(() => mergeBase(runner, worktree.path, ticketBase(ticket, repo), head)))
      if (start !== head) {
        from[repo.name] = start
        to[repo.name] = head
      }
    }
    if (Object.keys(to).length === 0) {
      engine.deps.tickets.log(ticket.id, 'pipeline', 'Nothing new to walk through since the last walkthrough')
      await engine.advance(ticket)
      return
    }
    const guide = engine.crewFor(stage)
    const id = Number(
      this.deps.db
        .prepare("INSERT INTO walkthroughs (ticket_id, kind, stage_id, guide_crew_id, from_shas, to_shas, note) VALUES (?, 'stage', ?, ?, ?, ?, ?)")
        .run(ticket.id, stage.id, guide.id > 0 ? guide.id : null, JSON.stringify(from), JSON.stringify(to), last ? 'Only what changed since your last walkthrough.' : null).lastInsertRowid
    )
    const row = this.row(id)
    await this.toScratch(row)
    await this.startGuide(row, stage)
  }

  /** Puts the ticket's worktrees on the scratch branch, at where the ticket branch is: sub-agents' changes wait there. */
  private async toScratch(row: Row): Promise<void> {
    const ticket = this.deps.engine.deps.tickets.get(row.ticket_id as number)
    for (const place of await this.places(row)) {
      const current = await gitIn(place.runner, place.path, ['branch', '--show-current'])
      if (current === scratchBranch(ticket.key)) continue
      if ((await changedFiles(place.runner, place.path)).length > 0) await discardChanges(place.runner, place.path)
      await gitIn(place.runner, place.path, ['switch', '-C', scratchBranch(ticket.key)])
    }
  }

  /** Puts a Watch CI fix's worktree on the scratch branch before the fixer starts, so its work never lands on the ticket branch unseen. */
  async scratchForFix(ticket: Ticket, worktree: { path: string; repoId: number }): Promise<void> {
    const project = this.deps.engine.project(ticket)
    const repo = this.repoOf(project, worktree.repoId)
    const runner = this.deps.runnerFor(repo.runtime, project)
    await gitIn(runner, worktree.path, ['switch', '-C', scratchBranch(ticket.key)])
  }

  /** Puts a worktree back on its ticket branch and deletes the scratch branch, throwing away what's on it. */
  async leaveScratch(ticket: Ticket, worktree: { path: string; repoId: number; branch: string | null }): Promise<void> {
    const project = this.deps.engine.project(ticket)
    const repo = this.repoOf(project, worktree.repoId)
    const runner = this.deps.runnerFor(repo.runtime, project)
    if ((await changedFiles(runner, worktree.path)).length > 0) await discardChanges(runner, worktree.path)
    if (worktree.branch) await gitIn(runner, worktree.path, ['switch', worktree.branch])
    await runner.exec(['git', 'branch', '-D', scratchBranch(ticket.key)], { cwd: worktree.path })
  }

  /**
   * Watch CI's fix is on the scratch branch, as its own commit: walk through it before it's committed to the ticket
   * branch and pushed. The ticket waits for you meanwhile, and Watch CI starts no other fix.
   */
  async holdFix(ticket: Ticket, stage: StageConfig, fix: HeldFix): Promise<void> {
    const { engine } = this.deps
    const project = engine.project(ticket)
    const repo = this.repoOf(project, fix.repoId)
    const reviewStage = engine.stages(ticket).find((item) => item.kind === 'interactive-review')
    const guide = engine.crewFor(reviewStage ?? stage)
    const runner = this.deps.runnerFor(repo.runtime, project)
    const environment = engine.deps.workspaces.get(`ticket:${ticket.id}`)
    const worktree = environment?.repos.find((item) => item.repoId === repo.id)
    if (!worktree) throw new Error(`${repo.name} has no worktree`)
    const parent = await gitIn(runner, worktree.path, ['rev-parse', `${fix.checkpoint}^`])
    const id = Number(
      this.deps.db
        .prepare("INSERT INTO walkthroughs (ticket_id, kind, stage_id, guide_crew_id, from_shas, to_shas, ci) VALUES (?, 'ci-fix', ?, ?, ?, ?, ?)")
        .run(ticket.id, reviewStage?.id ?? stage.id, guide.id > 0 ? guide.id : null, JSON.stringify({ [repo.name]: parent }), JSON.stringify({ [repo.name]: fix.checkpoint }), JSON.stringify(fix)).lastInsertRowid
    )
    engine.update(ticket.id, { status: 'running', waitingFor: null }, `The fix for ${fix.check} on ${fix.pr} is held for your walkthrough before it's pushed`)
    await this.startGuide(this.row(id), reviewStage ?? stage)
  }

  // ---------- Starting: a colleague's PR ----------

  async startForReview(reviewId: number, crewId?: number): Promise<WalkthroughView> {
    const review = this.deps.reviews.get(reviewId)
    const open = this.latest({ reviewId })
    if (open && (open.state === 'preparing' || open.state === 'ready')) return this.view(open.id)
    const project = this.deps.engine.deps.projects.get(review.projectId)
    const repo = this.repoOf(project, review.repoId)
    const runner = this.deps.runnerFor(repo.runtime, project)
    const path = await this.deps.engine.deps.workspaces.reviewWorktreePath(project, repo, reviewSlug(repo.name, this.reviewTarget(review)))
    const crew = this.deps.engine.deps.crew.list()
    const guide = (crewId ? crew.find((member) => member.id === crewId) : undefined) ?? crew.find((member) => member.role === 'Reviewer') ?? crew.find((member) => member.role !== 'Forge only') ?? crew[0]
    if (!guide) throw new Error('There is no crew member to guide the walkthrough')
    const from = await mergeBase(runner, path, `origin/${review.baseRef}`, review.headSha)
    const id = Number(
      this.deps.db
        .prepare("INSERT INTO walkthroughs (review_id, kind, guide_crew_id, from_shas, to_shas) VALUES (?, 'pr', ?, ?, ?)")
        .run(reviewId, guide.id, JSON.stringify({ [repo.name]: from }), JSON.stringify({ [repo.name]: review.headSha })).lastInsertRowid
    )
    await this.startGuide(this.row(id), null)
    return this.view(id)
  }

  // ---------- The guide ----------

  private async diffText(place: Place, stat = false): Promise<string> {
    return gitIn(place.runner, place.path, ['diff', '--no-color', ...(stat ? ['--stat=200'] : ['--find-renames']), `${place.from}...${place.to}`], 120_000)
  }

  private async guidePrompt(row: Row, stage: StageConfig | null, folder: string, guidePaths: Record<string, string>, places: Place[]): Promise<string> {
    const { engine } = this.deps
    const userName = engine.deps.settings.userName()
    const files = (await Promise.all(places.map(async (place) => `${place.repo.name}:\n${await this.diffText(place, true)}`))).join('\n\n')
    if (row.review_id !== null) {
      const review = this.deps.reviews.get(row.review_id)
      const project = this.projectOf(row)
      const place = places[0]
      let body = ''
      const link = review.prUrl ? parsePrLink(review.prUrl) : null
      if (link) body = (await this.deps.github.conversation(place.runner, place.repo.path, link.githubRepo, link.number).catch(() => null))?.body ?? ''
      const commits = await gitIn(place.runner, place.path, ['log', '--format=%h %s', `${place.from}..${place.to}`]).catch(() => '')
      const findings = await this.deps.findings(review.id).catch(() => [])
      const values: Record<string, string> = {
        'crew.name': this.guideCrew(row)?.name ?? 'The guide',
        'user.name': userName,
        'pr.repo': review.repo,
        'pr.ref': review.kind === 'pr' && review.prNumber !== null ? `#${review.prNumber}` : review.headRef,
        'pr.title': review.title,
        'pr.author': review.author ?? '',
        'workspace.path': place.path,
        'base.ref': place.from,
        'walkthrough.files': files,
        'walkthrough.dir': folder,
        'pr.body': body,
        'pr.commits': commits,
        'pr.findings': findings.map((finding) => `- ${finding.id} ${finding.path}${finding.line ? `:${finding.line}` : ''}: ${finding.title}`).join('\n')
      }
      return render(composePrompt(WALKTHROUGH_PR_PROMPT, engine.deps.settings.houseRules(project), false), (name) => values[name] ?? '').text
    }
    const ticket = engine.deps.tickets.get(row.ticket_id as number)
    const ci = json<HeldFix | null>(row.ci, null)
    const previous = this.deps.db.prepare("SELECT id FROM walkthroughs WHERE ticket_id = ? AND state = 'finished' AND id < ? LIMIT 1").get(ticket.id, row.id)
    const extra = ci
      ? render(WALKTHROUGH_CI_EXTRA, (name) => ({ 'ci.check': ci.check, 'ci.pr': ci.pr, 'ci.attempt': String(ci.attempt), 'ci.notes': ci.notes, 'ci.log': ci.log.slice(-6000), 'user.name': userName })[name] ?? '').text
      : previous
        ? render(WALKTHROUGH_SEND_BACK_EXTRA, (name) => ({ 'user.name': userName, 'walkthrough.note': this.lastNote(ticket) })[name] ?? '').text
        : ''
    const reviewerNotes = await engine.readOutput(ticket, 'reviewer-notes.md')
    const values: Record<string, string> = {
      'walkthrough.what': ci ? `a fix Watch CI made to ${ticket.key} ("${ticket.title}")` : `ticket ${ticket.key}, "${ticket.title}"`,
      'walkthrough.scope': ci
        ? 'It covers one fix, not the whole ticket.'
        : previous
          ? 'It covers only what changed since the last walkthrough they finished, not the whole ticket.'
          : "It covers the whole ticket's change against its base branch.",
      'walkthrough.repos': places.map((place) => `- ${place.repo.name}: ${guidePaths[place.repo.name]} (compare with: git -C ${guidePaths[place.repo.name]} diff ${place.from}...${place.to})`).join('\n'),
      'walkthrough.files': files,
      'walkthrough.dir': folder,
      'walkthrough.ticket_dir': await engine.outputsDir(ticket),
      // The preamble's outputs folder is where the guide writes: the walkthrough's own folder.
      'outputs.dir': folder,
      'workspace.repos': places.map((place) => `- ${place.repo.name}: ${guidePaths[place.repo.name]} (read-only, detached at the commit being reviewed)`).join('\n'),
      'walkthrough.extra': extra,
      'walkthrough.first': reviewerNotes ? 'the stops for reviewer-notes.md\'s "Start here" items' : 'the first three stops',
      'walkthrough.more_sources': ci ? `{"kind":"ci","check":"${ci.check}","quote":"exact words from the log"}` : previous ? '{"kind":"pr-comment","thread":"its id"}' : ''
    }
    const goal = (stage ?? stageById(engine.stages(ticket), row.stage_id ?? ''))?.goal
    if (!goal) throw new Error('The Interactive review stage has no prompt')
    return engine.promptFor(ticket, { ...(stage ?? (stageById(engine.stages(ticket), row.stage_id ?? '') as StageConfig)), goal }, this.guideCrew(row) ?? engine.crewFor(stage as StageConfig), values)
  }

  /** The note a ticket was last sent back with, for a walkthrough of only the send-back's changes. */
  private lastNote(ticket: Ticket): string {
    const entry = this.deps.engine.deps.tickets
      .logEntries(ticket.id)
      .filter((item) => item.message.startsWith('You sent it back'))
      .at(-1)
    return entry?.message ?? '(none recorded)'
  }

  /** Starts the guide on the outline (or carries it on): its worktrees, its prompt, and listening for its turns. */
  private async startGuide(row: Row, stage: StageConfig | null): Promise<void> {
    const { engine, agents } = this.deps
    const places = await this.places(row)
    const { runner, path: folder } = await this.dir(row)
    await runner.exec(['mkdir', '-p', folder])
    const guidePaths: Record<string, string> = {}
    for (const place of places) {
      const path = await this.guidePath(row, place)
      if (row.review_id === null) {
        await ensureWorktree(place.runner, place.repo.path, path, place.to, null)
        await gitIn(place.runner, path, ['checkout', '--detach', '--force', place.to])
      }
      guidePaths[place.repo.name] = path
    }
    const crew = this.guideCrew(row)
    if (!crew) throw new Error('The guide has no crew member')
    const prompt = await this.guidePrompt(row, stage, folder, guidePaths, places)
    await runner.writeFile(runner.join(folder, 'prompt.md'), prompt)
    await runner.exec(['rm', '-f', runner.join(folder, WALKTHROUGH_FILE)])
    const ticket = row.ticket_id !== null ? engine.deps.tickets.get(row.ticket_id) : null
    const outputs = ticket ? await engine.outputsDir(ticket) : null
    const first = Object.values(guidePaths)[0]
    const cwd = row.review_id !== null ? first : first.replace(/[\\/][^\\/]+$/, '')
    const { runId, done } = agents.start({
      ticketId: row.ticket_id,
      reviewId: row.review_id,
      stage: row.stage_id ?? 'walkthrough',
      crew,
      runner,
      cwd,
      prompt,
      profile: 'review',
      addDirs: [folder, ...(outputs ? [outputs] : []), ...Object.values(guidePaths).filter((path) => path !== cwd)],
      recordPrompt: 'Prepare the walkthrough',
      conversational: true
    })
    this.update(row.id, { guide_run_id: runId, state: 'preparing', note: row.note })
    if (ticket) engine.update(ticket.id, { status: 'running', waitingFor: null, stopReason: null, stopDetail: null }, `${crew.name} is preparing the walkthrough (run ${runId})`)
    this.listen(row.id, runId, done)
    this.emit(this.row(row.id))
  }

  private listen(id: number, runId: number, done: Promise<SessionOutcome>): void {
    const unsubscribe = this.deps.agents.observe(runId, (notice: RunNotice) => {
      if (notice.type === 'run-state' && notice.state === 'waiting') void this.serial(id, () => this.guideTurn(id, runId)).catch((error: Error) => this.fail(id, error.message))
    })
    void done.then((outcome) =>
      this.serial(id, async () => {
        unsubscribe()
        const row = this.row(id)
        if (row.guide_run_id !== runId) return
        // A run that ends after its last turn (Cursor and Codex end each turn) is read like a turn.
        if (outcome.state === 'done') await this.guideTurn(id, runId)
        else if (row.state === 'preparing') await this.fail(id, outcome.state === 'stopped' ? 'The guide was stopped before the walkthrough was ready.' : `The guide stopped: ${outcome.error ?? 'no reason given'}`)
      })
    )
  }

  private async fail(id: number, note: string): Promise<void> {
    const row = this.row(id)
    if (row.state !== 'preparing') {
      this.update(id, { note })
      this.emit(row)
      return
    }
    this.update(id, { state: 'failed', note }, true)
    if (row.ticket_id !== null) {
      const ticket = this.deps.engine.deps.tickets.get(row.ticket_id)
      if (row.kind === 'stage') this.deps.engine.stop(ticket, 'stuck', `${note} Start the stage again to try once more.`)
      else if (row.kind === 'ci-fix') await this.dropFix(row, `The walkthrough of the fix couldn't be prepared: ${note}`)
    }
    this.emit(this.row(id))
  }

  /** After each of the guide's turns: the outline when it's preparing, then any change requests it wrote. */
  private async guideTurn(id: number, runId: number): Promise<void> {
    const row = this.row(id)
    if (row.guide_run_id !== runId) return
    if (row.state === 'preparing') await this.outlineWritten(row, runId)
    else if (row.state === 'ready') await this.readChangeRequests(row)
  }

  private async outlineWritten(row: Row, runId: number): Promise<void> {
    const { runner, path } = await this.dir(row)
    const text = await runner.readFile(runner.join(path, WALKTHROUGH_FILE))
    const parsed = text === null ? { walkthrough: null, problems: [`${WALKTHROUGH_FILE} wasn't written`] } : parseWalkthrough(text)
    if (!parsed.walkthrough) {
      if (!this.fixAsked.has(runId) && this.deps.agents.isLive(runId) && this.deps.agents.canFollowUp(runId)) {
        this.fixAsked.add(runId)
        this.deps.agents.send(runId, `${WALKTHROUGH_FILE} isn't valid: ${parsed.problems.join('; ')}. Fix the file and don't change anything else.`, 'now')
        return
      }
      await this.fail(row.id, `${WALKTHROUGH_FILE} isn't valid: ${parsed.problems.join('; ')}.`)
      return
    }
    const hunks = (await Promise.all((await this.places(row)).map(async (place) => diffHunks(place.repo.name, await this.diffText(place))))).flat()
    const ranged = checkAgainstDiff(parsed.walkthrough, hunks)
    const sourced = checkSources(ranged.walkthrough, await this.sourceFiles(row))
    await this.saveWalkthrough(row, sourced.walkthrough)
    const notes = [
      row.note,
      ranged.uncovered.length ? `Eregion added a last stop for ${ranged.uncovered.length} ${ranged.uncovered.length === 1 ? 'change' : 'changes'} the guide left out.` : null,
      sourced.dropped.length ? `${sourced.dropped.length} ${sourced.dropped.length === 1 ? 'reason' : 'reasons'} named a source that isn't in the ticket's files, so ${sourced.dropped.length === 1 ? 'it was' : 'they were'} dropped.` : null
    ].filter(Boolean)
    this.update(row.id, { state: 'ready', stop_id: sourced.walkthrough.stops[0]?.id ?? null, note: notes.join(' ') || null })
    const ready = this.row(row.id)
    if (ready.ticket_id !== null) {
      const ticket = this.deps.engine.deps.tickets.get(ready.ticket_id)
      this.deps.engine.needsYou(ticket, 'walkthrough', await this.readyMessage(ready))
      this.deps.engine.deps.integrations?.notify?.(`${ticket.key}: ${ticket.title}`, await this.readyMessage(ready))
    }
    this.listened.add(row.id)
    this.emit(ready)
    await this.writeAhead(row.id)
  }

  private async readyMessage(row: Row): Promise<string> {
    const walkthrough = await this.readWalkthrough(row)
    const stops = walkthrough?.stops.length ?? 0
    const what = row.kind === 'ci-fix' ? `CI fix ready for your walkthrough: ${json<HeldFix | null>(row.ci, null)?.check ?? 'a check'}` : 'Ready for your walkthrough'
    return `${what}: ${stops} ${stops === 1 ? 'stop' : 'stops'}, about ${walkthrough ? estimatedMinutes(walkthrough) : 1} ${walkthrough && estimatedMinutes(walkthrough) === 1 ? 'minute' : 'minutes'}`
  }

  /** What the guide's reasons are checked against. */
  async sourceFiles(row: Row): Promise<SourceFiles> {
    const { engine } = this.deps
    if (row.review_id !== null) {
      const review = this.deps.reviews.get(row.review_id)
      const [place] = await this.places(row)
      const commits = place ? (await gitIn(place.runner, place.path, ['log', '--format=%H', `${place.from}..${place.to}`]).catch(() => '')).split('\n').filter(Boolean) : []
      const link = review.prUrl ? parsePrLink(review.prUrl) : null
      const body = link && place ? ((await this.deps.github.conversation(place.runner, place.repo.path, link.githubRepo, link.number).catch(() => null))?.body ?? '') : ''
      const issues = [...new Set(`${review.title} ${review.headRef} ${body}`.match(/\b[A-Z][A-Z0-9]+-\d+\b|#\d+/g) ?? [])]
      const findings = (await this.deps.findings(review.id).catch(() => [])).map((finding) => finding.id)
      return { prDescription: body, commits, issues, findings }
    }
    const ticket = engine.deps.tickets.get(row.ticket_id as number)
    const read = async (name: string): Promise<string | undefined> => (await engine.readOutput(ticket, name)) ?? undefined
    const { runner } = await this.dir(row)
    const historyDir = runner.join(await engine.outputsDir(ticket), 'history')
    const listing = await runner.exec(['sh', '-c', 'ls "$1" 2>/dev/null', 'sh', historyDir])
    const historyFiles = listing.stdout.split('\n').filter(Boolean)
    const history = async (pattern: RegExp): Promise<string> =>
      (await Promise.all(historyFiles.filter((file) => pattern.test(file)).map((file) => runner.readFile(runner.join(historyDir, file))))).filter(Boolean).join('\n')
    const ci = json<HeldFix | null>(row.ci, null)
    return {
      spec: await read('spec.md'),
      plan: await read('plan.md'),
      buildNotes: [(await read('build-notes.md')) ?? '', await history(/^build-notes/)].join('\n'),
      reviewerNotes: await read('reviewer-notes.md'),
      reviews: [(await read('review.json')) ?? '', (await read('fixes.json')) ?? '', await history(/^(review|fixes)/)].join('\n'),
      ticket: ticket.description,
      ciLogs: ci ? { [ci.check]: ci.log } : undefined,
      threads: this.addressedThreads(ticket.id)
    }
  }

  /** PR threads a send-back addressed, from the PR feedback record. */
  private addressedThreads(ticketId: number): string[] {
    try {
      return (this.deps.db.prepare('SELECT github_id FROM pr_feedback WHERE ticket_id = ?').all(ticketId) as { github_id: string }[]).map((item) => item.github_id)
    } catch {
      return []
    }
  }

  // ---------- Writing ahead in chunks ----------

  /** Starts writing the next stops when you're within two of the last one written, in a fork of the guide's session. */
  private async writeAhead(id: number): Promise<void> {
    const row = this.row(id)
    if (row.state !== 'ready' || row.chunk_run_id !== null) return
    const walkthrough = await this.readWalkthrough(row)
    if (!walkthrough) return
    const at = Math.max(0, walkthrough.stops.findIndex((stop) => stop.id === row.stop_id))
    const wanted = stopsToWrite(walkthrough.stops, at)
    if (wanted.length === 0) return
    await this.startChunk(row, walkthrough, wanted)
  }

  private async startChunk(row: Row, walkthrough: Walkthrough, wanted: string[]): Promise<void> {
    const { agents, engine } = this.deps
    const crew = this.guideCrew(row)
    if (!crew) return
    const { runner, path: folder } = await this.dir(row)
    const file = runner.join(folder, `chunk-${wanted.join('-')}.json`)
    await runner.exec(['rm', '-f', file])
    const userName = engine.deps.settings.userName()
    const changes = this.changeRows(row.id)
    const changeStops = walkthrough.stops.filter((stop) => stop.change && wanted.includes(stop.id))
    const values: Record<string, string> = {
      'user.name': userName,
      'chunk.stops': wanted.join(', '),
      'chunk.since': this.since(row, walkthrough, changes),
      'chunk.changes': changeStops
        .map((stop) => {
          const change = changes.find((item) => item.request_id === stop.change)
          const request = json<ChangeRequest | null>(change?.request, null)
          return `- ${stop.id}: asked for "${request?.summary ?? ''}". Its diff: git -C <repo> show ${Object.values(json<Record<string, string>>(change?.checkpoints, {})).join(' ')}. Its builder's notes: ${runner.join(folder, `change-${stop.change}.md`)}.`
        })
        .join('\n'),
      'chunk.file': file,
      'walkthrough.dir': folder
    }
    const chunkPrompt = render(WALKTHROUGH_CHUNK_PROMPT, (name) => values[name] ?? '').text
    const guideRun = row.guide_run_id !== null ? engine.deps.agents.view(row.guide_run_id).run : null
    const fork = crew.adapter === 'claude-code' && guideRun?.sessionId
    const original = fork ? null : await runner.readFile(runner.join(folder, 'prompt.md'))
    const prompt = fork ? chunkPrompt : `You prepared a walkthrough earlier; its outline is in ${runner.join(folder, 'walkthrough.eregion.json')}. Your original instructions, for context (don't do the first part again):\n\n${original ?? ''}\n\n---\n\n${chunkPrompt}`
    const places = await this.places(row)
    const guidePaths = await Promise.all(places.map((place) => this.guidePath(row, place)))
    const ticket = row.ticket_id !== null ? engine.deps.tickets.get(row.ticket_id) : null
    const outputs = ticket ? await engine.outputsDir(ticket) : null
    const cwd = row.review_id !== null ? guidePaths[0] : guidePaths[0].replace(/[\\/][^\\/]+$/, '')
    const { runId, done } = agents.start({
      ticketId: row.ticket_id,
      reviewId: row.review_id,
      crew,
      runner,
      cwd,
      prompt,
      profile: 'review',
      addDirs: [folder, ...(outputs ? [outputs] : []), ...guidePaths.filter((path) => path !== cwd)],
      resume: fork ? (guideRun?.sessionId ?? undefined) : undefined,
      // Shown in History as writing the walkthrough's next stops, not as another try at the stage.
      stage: 'walkthrough-stops',
      forkSession: Boolean(fork),
      recordPrompt: `Write stops ${wanted.join(', ')}`
    })
    this.update(row.id, { chunk_run_id: runId, writing: JSON.stringify(wanted) })
    this.emit(this.row(row.id))
    void done.then((outcome) => this.serial(row.id, () => this.chunkWritten(row.id, runId, file, outcome)))
  }

  /** What's happened since the outline, for the next chunk: questions, changes and skips. */
  private since(row: Row, walkthrough: Walkthrough, changes: ChangeRow[]): string {
    const seen = json<string[]>(row.seen, [])
    const lines: string[] = []
    if (seen.length) lines.push(`Stops heard: ${seen.join(', ')}. They're at ${row.stop_id ?? 'the start'}.`)
    for (const change of changes) {
      const request = json<ChangeRequest | null>(change.request, null)
      lines.push(`Change ${change.request_id} (${change.state}): ${request?.summary ?? ''}`)
    }
    if (row.guide_run_id !== null) {
      const said = this.deps.agents
        .view(row.guide_run_id)
        .events.filter((event) => event.kind === 'user')
        .slice(1)
        .map((event) => (event.kind === 'user' ? `- ${event.text.replace(/\s+/g, ' ').slice(0, 300)}` : ''))
      if (said.length) lines.push(`What they've said to the guide:\n${said.join('\n')}`)
    }
    void walkthrough
    return lines.join('\n') || 'Nothing yet: they are at the start.'
  }

  private async chunkWritten(id: number, runId: number, file: string, outcome: SessionOutcome): Promise<void> {
    const row = this.row(id)
    if (row.chunk_run_id !== runId) return
    this.update(id, { chunk_run_id: null, writing: '[]' })
    const { runner } = await this.dir(row)
    const text = await runner.readFile(file)
    const walkthrough = await this.readWalkthrough(row)
    if (!walkthrough || text === null) {
      this.update(id, { note: outcome.state === 'done' ? "The guide didn't write the next stops. Moving to one tries again." : `Writing the next stops stopped: ${outcome.error ?? outcome.state}` })
      this.emit(this.row(id))
      return
    }
    const { stops } = parseChunk(text)
    const changeIds = new Set(walkthrough.stops.filter((stop) => stop.change).map((stop) => stop.id))
    let merged = mergeChunk(walkthrough, stops, new Set(json<string[]>(row.seen, [])))
    merged = {
      ...merged,
      stops: merged.stops.map((stop) => (changeIds.has(stop.id) && stop.why ? { ...stop, why: { text: stop.why.text, sources: [{ kind: 'change' as const, id: stop.change as string }] } } : stop))
    }
    const checked = checkSources({ ...merged, stops: merged.stops.filter((stop) => !stop.change) }, await this.sourceFiles(row))
    const byId = new Map(checked.walkthrough.stops.map((stop) => [stop.id, stop]))
    await this.saveWalkthrough(row, { ...merged, stops: merged.stops.map((stop) => byId.get(stop.id) ?? stop) })
    this.emit(this.row(id))
    if (outcome.state === 'done') await this.writeAhead(id)
  }

  // ---------- You ----------

  /** You moved to a stop: the one you left is heard, and the next stops are written if they aren't. */
  move(id: number, stopId: string): Promise<void> {
    return this.serial(id, async () => {
      const row = this.row(id)
      const seen = new Set(json<string[]>(row.seen, []))
      if (row.stop_id) seen.add(row.stop_id)
      this.update(id, { stop_id: stopId, seen: JSON.stringify([...seen]) })
      this.emit(this.row(id))
      await this.writeAhead(id)
    })
  }

  /** Something you said or typed that's for the guide, with where you are so "why this?" means this. */
  say(id: number, text: string, dictated: boolean, where: string): Promise<void> {
    return this.serial(id, async () => {
      const row = this.row(id)
      if (row.state !== 'ready') throw new Error('The walkthrough isn\'t ready to talk about yet')
      const message = `[${where}]\n${text}`
      if (row.guide_run_id !== null && this.deps.agents.isLive(row.guide_run_id)) {
        this.deps.agents.send(row.guide_run_id, message, 'now', dictated)
        return
      }
      // The guide's conversation ended (Eregion restarted): carry it on.
      const crew = this.guideCrew(row)
      const sessionId = row.guide_run_id !== null ? this.deps.agents.view(row.guide_run_id).run.sessionId : null
      if (!crew || !sessionId) throw new Error("The guide's conversation can't be carried on")
      const places = await this.places(row)
      const guidePaths = await Promise.all(places.map((place) => this.guidePath(row, place)))
      const { runner, path: folder } = await this.dir(row)
      const ticket = row.ticket_id !== null ? this.deps.engine.deps.tickets.get(row.ticket_id) : null
      const outputs = ticket ? await this.deps.engine.outputsDir(ticket) : null
      const cwd = row.review_id !== null ? guidePaths[0] : guidePaths[0].replace(/[\\/][^\\/]+$/, '')
      const { runId, done } = this.deps.agents.start({
        ticketId: row.ticket_id,
        reviewId: row.review_id,
        stage: row.stage_id ?? 'walkthrough',
        crew,
        runner,
        cwd,
        prompt: message,
        recordPrompt: text,
        promptDictated: dictated,
        profile: 'review',
        addDirs: [folder, ...(outputs ? [outputs] : []), ...guidePaths.filter((path) => path !== cwd)],
        resume: sessionId,
        conversational: true
      })
      this.update(id, { guide_run_id: runId })
      this.listen(id, runId, done)
      this.emit(this.row(id))
    })
  }

  // ---------- Changes ----------

  private async readChangeRequests(row: Row): Promise<void> {
    const { runner, path } = await this.dir(row)
    const text = await runner.readFile(runner.join(path, CHANGE_REQUESTS_FILE))
    if (text === null) return
    const { requests } = parseChangeRequests(text)
    const known = new Set(this.changeRows(row.id).map((item) => item.request_id))
    const fresh = requests.filter((request) => !known.has(request.id))
    if (fresh.length === 0) return
    for (const request of fresh) {
      this.deps.db.prepare('INSERT INTO walkthrough_changes (walkthrough_id, request_id, stop_id, request, state) VALUES (?, ?, ?, ?, ?)').run(row.id, request.id, request.stopId || row.stop_id || '', JSON.stringify(request), 'queued')
    }
    this.emit(row)
    if (row.review_id !== null) await this.postComments(row)
    else await this.pump(row.id)
  }

  /** Starts the next queued change when none is being made: one at a time, in the order you agreed them. */
  private async pump(id: number): Promise<void> {
    const changes = this.changeRows(id)
    if (changes.some((change) => change.state === 'running' || change.state === 'checking')) return
    const next = changes.find((change) => change.state === 'queued')
    if (next) await this.runChange(this.row(id), next)
  }

  private async runChange(row: Row, change: ChangeRow): Promise<void> {
    const { engine, agents } = this.deps
    const ticket = engine.deps.tickets.get(row.ticket_id as number)
    const project = engine.project(ticket)
    const stages = engine.stages(ticket)
    const build = stages.find((stage) => stage.kind === 'build') ?? stages.find((stage) => stage.access === 'changes')
    const crew = build ? engine.crewFor(build) : this.guideCrew(row)
    if (!crew) throw new Error('No crew member to make the change')
    const request = json<ChangeRequest>(change.request, { id: change.request_id, stopId: change.stop_id, summary: '', instructions: '', files: [] })
    const { runner, path: folder } = await this.dir(row)
    const places = await this.places(row)
    const notesFile = runner.join(folder, `change-${change.request_id}.md`)
    await runner.exec(['rm', '-f', notesFile])
    await runner.exec(['rm', '-f', runner.join(folder, `chunk-${change.request_id}.json`)])
    const rules = await Promise.all(places.map((place) => commitRules(place.runner, place.repo).catch(() => null)))
    const conventional = rules.some((item) => item?.conventional)
    const values: Record<string, string> = {
      'change.summary': request.summary,
      'change.instructions': request.instructions,
      'change.files': request.files.map((file) => `- ${file.repo}/${file.path}${file.line ? `:${file.line}` : ''}`).join('\n'),
      'change.spec': (request.specChange ?? []).map((item) => `${item.id} becomes: ${item.wording}`).join('; '),
      'change.conversation': this.conversationFor(row, change.stop_id),
      'change.file': notesFile,
      'change.subject_rule': conventional ? `in the form "fix(${ticket.key}): what changed", in lower case` : '',
      'workspace.repos': places.map((place) => `- ${place.repo.name}: ${place.path}`).join('\n')
    }
    // Given as Interactive review's own, so the build stage's extras (progress.json, commit rules, proof) aren't added: the change prompt says what it needs.
    const prompt = await engine.promptFor(ticket, { ...(build ?? (engine.stage(ticket) as StageConfig)), goal: WALKTHROUGH_CHANGE_PROMPT, kind: 'interactive-review', after: [], outputs: [] }, crew, values)
    const withNote = change.note && change.state === 'queued' && change.run_id !== null ? `${prompt}\n\nThis is another try. ${engine.deps.settings.userName()} said: ${change.note}` : prompt
    const environment = engine.deps.workspaces.get(`ticket:${ticket.id}`)
    const cwd = await engine.deps.workspaces.ticketFolder(project, project.repos[0], ticket.key)
    const { runId, done } = agents.start({
      ticketId: ticket.id,
      stage: 'walkthrough-change',
      loop: ticket.loop,
      crew,
      runner,
      cwd,
      prompt: withNote,
      profile: 'build',
      addDirs: [folder, await engine.outputsDir(ticket)],
      recordPrompt: `Change ${change.request_id.replace(/^c/, '')}: ${request.summary}`
    })
    void environment
    this.updateChange(change.id, { state: 'running', run_id: runId, note: null })
    engine.deps.tickets.log(ticket.id, 'pipeline', `${crew.name} started on change ${change.request_id.replace(/^c/, '')}: ${request.summary} (run ${runId})`)
    this.emit(row)
    void done.then((outcome) => this.serial(row.id, () => this.changeDone(row.id, change.id, runId, outcome)))
  }

  /** Your words and the guide's around a change, back to its stop, for the sub-agent. */
  private conversationFor(row: Row, stopId: string): string {
    if (row.guide_run_id === null) return '(none)'
    const events = this.deps.agents.view(row.guide_run_id).events
    const userName = this.deps.engine.deps.settings.userName()
    const lines = events
      .slice(1)
      .flatMap((event) => (event.kind === 'user' ? [`${userName}: ${event.text}`] : event.kind === 'text' ? [`Guide: ${event.text}`] : []))
    const from = lines.findIndex((line) => line.includes(stopId))
    return (from >= 0 ? lines.slice(from) : lines.slice(-8)).join('\n').slice(-6000) || '(none)'
  }

  private async changeDone(id: number, changeId: number, runId: number, outcome: SessionOutcome): Promise<void> {
    const row = this.row(id)
    const change = (this.deps.db.prepare('SELECT * FROM walkthrough_changes WHERE id = ?').get(changeId) as ChangeRow | undefined) ?? null
    if (!change || change.run_id !== runId) return
    const places = await this.places(row)
    const throwAway = async (): Promise<void> => {
      for (const place of places) if ((await changedFiles(place.runner, place.path)).length > 0) await discardChanges(place.runner, place.path)
    }
    if (change.state === 'cancelled') {
      await throwAway()
      this.emit(row)
      await this.pump(id)
      return
    }
    this.updateChange(changeId, { state: 'checking' })
    this.emit(row)
    const { runner, path: folder } = await this.dir(row)
    const parsed = parseChangeNotes((await runner.readFile(runner.join(folder, `change-${change.request_id}.md`))) ?? '')
    const failWith = async (note: string): Promise<void> => {
      await throwAway()
      this.updateChange(changeId, { note })
      await this.addChangeStop(row, { ...change, note }, true)
      this.updateChange(changeId, { state: 'failed' })
      this.emit(this.row(id))
      await this.pump(id)
    }
    if (outcome.state !== 'done') return failWith(outcome.state === 'stopped' ? 'It was stopped before it finished.' : `It failed: ${outcome.error ?? 'the agent ended with an error'}.`)
    if (!parsed.notes) return failWith(`Its notes aren't valid: ${parsed.problems.join('; ')}.`)
    if (!parsed.notes.done) return failWith(`Not done: ${parsed.notes.why ?? 'no reason given'}`)
    const ticket = this.deps.engine.deps.tickets.get(row.ticket_id as number)
    const checkpoints: Record<string, string> = {}
    for (const place of places) {
      if ((await changedFiles(place.runner, place.path)).length === 0) continue
      const markers = await place.runner.exec(['git', 'diff', '--check'], { cwd: place.path })
      if (/conflict marker/i.test(markers.stdout)) return failWith(`It left conflict markers in ${place.repo.name}.`)
      await gitIn(place.runner, place.path, ['add', '-A'])
      await gitIn(place.runner, place.path, ['commit', '--quiet', '--no-verify', '-m', `walkthrough ${change.request_id}: ${parsed.notes.subject ?? 'change'}`, '-m', parsed.notes.summary])
      checkpoints[place.repo.name] = await gitIn(place.runner, place.path, ['rev-parse', 'HEAD'])
    }
    if (Object.keys(checkpoints).length === 0) return failWith('It changed no files.')
    const request = json<ChangeRequest | null>(change.request, null)
    const subject = parsed.notes.subject ?? `${ticket.key}: ${request?.summary ?? 'walkthrough change'} (walkthrough change ${change.request_id.replace(/^c/, '')})`
    // Its stop goes in before it shows as ready, so a ready change always has its stop.
    this.updateChange(changeId, { checkpoints: JSON.stringify(checkpoints), subject, note: parsed.notes.summary })
    await this.addChangeStop(this.row(id), this.changeRow(id, change.request_id), false)
    if (request?.specChange?.length) await this.changeSpec(ticket, change.request_id, request.specChange)
    this.updateChange(changeId, { state: 'ready' })
    this.deps.engine.deps.tickets.log(ticket.id, 'pipeline', `Change ${change.request_id.replace(/^c/, '')} is ready for you, at the end of the walkthrough`)
    this.emit(this.row(id))
    await this.writeAhead(id)
    await this.pump(id)
  }

  /** A change's stop at the end of the walkthrough: its own diff (the checkpoints), to be written by the next chunk. */
  private async addChangeStop(row: Row, change: ChangeRow, failed: boolean): Promise<void> {
    const walkthrough = await this.readWalkthrough(row)
    if (!walkthrough) return
    const request = json<ChangeRequest | null>(change.request, null)
    const number = change.request_id.replace(/^c/, '')
    let stop: WalkthroughStop
    if (failed) {
      stop = {
        id: change.request_id,
        change: change.request_id,
        title: `Change ${number} failed: ${request?.summary ?? ''}`,
        ranges: [],
        beats: [{ text: `Change ${number} didn't work. ${change.note ?? ''} You can try it again with a note, or drop it.` }],
        why: { text: 'You asked for this.', sources: [{ kind: 'change', id: change.request_id }] }
      }
    } else {
      const checkpoints = json<Record<string, string>>(change.checkpoints, {})
      const places = await this.places(row)
      const ranges = (
        await Promise.all(
          places
            .filter((place) => checkpoints[place.repo.name])
            .map(async (place) => diffHunks(place.repo.name, await gitIn(place.runner, place.path, ['diff', '--no-color', `${checkpoints[place.repo.name]}^`, checkpoints[place.repo.name]])))
        )
      )
        .flat()
        .map((hunk) => ({ repo: hunk.repo, path: hunk.path, start: hunk.start, end: hunk.end }))
      stop = { id: change.request_id, change: change.request_id, title: `Change ${number}: ${request?.summary ?? ''}`, ranges }
    }
    const stops = walkthrough.stops.filter((item) => item.id !== change.request_id)
    await this.saveWalkthrough(row, { ...walkthrough, stops: [...stops, stop] })
  }

  /** A change that changes the spec: the new wording goes under "Changed in walkthrough". */
  private async changeSpec(ticket: Ticket, changeId: string, changes: { id: string; wording: string }[]): Promise<void> {
    const { engine } = this.deps
    const spec = await engine.readOutput(ticket, 'spec.md')
    if (spec === null) return
    const runner = engine.runner(engine.project(ticket))
    const heading = '## Changed in walkthrough'
    const lines = changes.map((item) => `- ${item.id} becomes: ${item.wording} (change ${changeId.replace(/^c/, '')})`).join('\n')
    const next = spec.includes(heading) ? `${spec.trimEnd()}\n${lines}\n` : `${spec.trimEnd()}\n\n${heading}\n\n${lines}\n`
    await runner.writeFile(runner.join(await engine.outputsDir(ticket), 'spec.md'), next)
  }

  cancelChange(id: number, requestId: string): Promise<void> {
    return this.serial(id, async () => {
      const change = this.changeRow(id, requestId)
      if (change.state === 'queued') this.updateChange(change.id, { state: 'cancelled' })
      else if (change.state === 'running' && change.run_id !== null) {
        this.updateChange(change.id, { state: 'cancelled' })
        await this.deps.agents.stop(change.run_id)
      } else throw new Error(`Change ${requestId.replace(/^c/, '')} can't be cancelled now`)
      this.emit(this.row(id))
    })
  }

  approveChange(id: number, requestId: string): Promise<void> {
    return this.serial(id, async () => {
      const change = this.changeRow(id, requestId)
      if (change.state !== 'ready' && change.state !== 'rejected') throw new Error(`Change ${requestId.replace(/^c/, '')} isn't ready to approve`)
      if (change.state === 'rejected') throw new Error('A rejected change has been taken out. Ask the guide for it again.')
      this.updateChange(change.id, { state: 'approved' })
      this.emit(this.row(id))
    })
  }

  /**
   * Takes a change out of the scratch branch (git revert), so later changes are made without it. When a later
   * change was built on it, the revert doesn't apply and it says so.
   */
  rejectChange(id: number, requestId: string): Promise<void> {
    return this.serial(id, async () => {
      const row = this.row(id)
      const change = this.changeRow(id, requestId)
      if (change.state !== 'ready' && change.state !== 'approved') throw new Error(`Change ${requestId.replace(/^c/, '')} can't be rejected now`)
      if (this.changeRows(id).some((item) => item.state === 'running' || item.state === 'checking')) throw new Error('Wait for the change being made to finish, then reject this one')
      const checkpoints = json<Record<string, string>>(change.checkpoints, {})
      for (const place of await this.places(row)) {
        const sha = checkpoints[place.repo.name]
        if (!sha) continue
        const result = await place.runner.exec(['git', 'revert', '--no-edit', sha], { cwd: place.path, timeoutMs: 60_000 })
        if (result.code !== 0) {
          await place.runner.exec(['git', 'revert', '--abort'], { cwd: place.path })
          const later = this.changeRows(id).filter((item) => item.id > change.id && (item.state === 'ready' || item.state === 'approved')).map((item) => `change ${item.request_id.replace(/^c/, '')}`)
          throw new Error(`${later.length ? `${later.join(' and ')} ${later.length === 1 ? 'was' : 'were'} built on change ${requestId.replace(/^c/, '')}` : `Change ${requestId.replace(/^c/, '')} can't be taken out cleanly`}. Reject ${later.length ? 'those first' : 'it by asking the guide for a change that undoes it'}, or ask the guide for a change that takes change ${requestId.replace(/^c/, '')} out and keeps the rest.`)
        }
      }
      this.updateChange(change.id, { state: 'rejected' })
      this.emit(row)
    })
  }

  retryChange(id: number, requestId: string, note: string): Promise<void> {
    return this.serial(id, async () => {
      const change = this.changeRow(id, requestId)
      if (change.state !== 'failed') throw new Error(`Change ${requestId.replace(/^c/, '')} hasn't failed`)
      this.updateChange(change.id, { state: 'queued', note: note.trim() || null })
      const row = this.row(id)
      const walkthrough = await this.readWalkthrough(row)
      if (walkthrough) await this.saveWalkthrough(row, { ...walkthrough, stops: walkthrough.stops.filter((stop) => stop.id !== requestId) })
      this.emit(row)
      await this.pump(id)
    })
  }

  dropChange(id: number, requestId: string): Promise<void> {
    return this.serial(id, async () => {
      const change = this.changeRow(id, requestId)
      if (change.state !== 'failed') throw new Error(`Change ${requestId.replace(/^c/, '')} hasn't failed`)
      this.updateChange(change.id, { state: 'dropped' })
      this.emit(this.row(id))
    })
  }

  // ---------- Colleagues' PRs: comments instead of changes ----------

  private async postComments(row: Row): Promise<void> {
    const review = this.deps.reviews.get(row.review_id as number)
    const link = review.prUrl ? parsePrLink(review.prUrl) : null
    const [place] = await this.places(row)
    const queued = this.changeRows(row.id).filter((change) => change.state === 'queued')
    if (!link || review.kind !== 'pr') {
      for (const change of queued) this.updateChange(change.id, { state: 'failed', note: 'A branch has no PR to comment on' })
      this.emit(row)
      return
    }
    const [diff] = await this.deps.reviewDiff(review.id)
    const patches = new Map((diff?.files ?? []).map((file) => [file.path, file.patch]))
    let conversation = await this.deps.github.conversation(place.runner, place.repo.path, link.githubRepo, link.number)
    const sameHead = conversation.headSha === review.headSha
    for (const change of queued) {
      const request = json<ChangeRequest | null>(change.request, null)
      const target = request?.files[0]
      if (!request || !target) {
        this.updateChange(change.id, { state: 'failed', note: 'It names no file to comment on' })
        continue
      }
      const placement = findingPlacement({ line: target.line ?? null, startLine: null }, patches.get(target.path), sameHead)
      try {
        const body = placement.kind === 'file' && target.line ? `Line ${target.line}: ${request.instructions}` : request.instructions
        const added =
          placement.kind === 'line'
            ? await this.deps.github.addThread(place.runner, place.repo.path, conversation, { path: target.path, body, line: placement.line, startLine: null, side: 'RIGHT' })
            : await this.deps.github.addThread(place.runner, place.repo.path, conversation, { path: target.path, body, file: true })
        conversation = { ...conversation, pendingReviewId: added.reviewId }
        this.updateChange(change.id, { state: 'posted', comment: JSON.stringify({ path: target.path, line: placement.kind === 'line' ? placement.line : null, threadId: added.threadId }) })
      } catch (error) {
        this.updateChange(change.id, { state: 'failed', note: `GitHub didn't take it: ${(error as Error).message}` })
      }
    }
    this.emit(row)
  }

  // ---------- Finishing ----------

  /**
   * Finish: only once every change is approved, rejected, cancelled or dropped. Then each approved change becomes
   * one commit on the ticket branch, the scratch branch goes, and the ticket moves on: to Pull requests from the
   * stage, or pushed and watched again for a CI fix. `dropFix` throws a CI fix away instead.
   */
  finish(id: number, options: { dropFix?: boolean } = {}): Promise<void> {
    const row = this.row(id)
    const run = (): Promise<void> =>
      this.serial(id, async () => {
        const current = this.row(id)
        if (current.state !== 'ready') throw new Error('The walkthrough isn\'t open')
        const changes = this.changeRows(id)
        const busy = changes.find((change) => ['queued', 'running', 'checking'].includes(change.state))
        if (busy) throw new Error(`Change ${busy.request_id.replace(/^c/, '')} is still ${busy.state === 'queued' ? 'queued' : 'being made'}. Wait for it, then finish.`)
        const waiting = changes.find((change) => change.state === 'ready' || change.state === 'failed')
        if (waiting) throw new Error(`Change ${waiting.request_id.replace(/^c/, '')} ${waiting.state === 'ready' ? 'needs approving or rejecting' : 'failed: try it again or drop it'} first.`)
        if (current.kind === 'pr') {
          this.endGuide(current)
          this.update(id, { state: 'finished' }, true)
          this.emit(this.row(id))
          return
        }
        this.update(id, { state: 'finishing' })
        this.emit(this.row(id))
        try {
          if (current.kind === 'ci-fix' && options.dropFix) await this.dropFix(current, 'You dropped the fix in its walkthrough.')
          else await this.commitApproved(current)
        } catch (error) {
          this.update(id, { state: 'ready', note: `Finishing failed: ${(error as Error).message}` })
          this.emit(this.row(id))
          throw error
        }
      })
    // A ticket's walkthrough finishes inside the ticket's own queue, as the engine's moves are.
    return row.ticket_id !== null ? this.deps.engine.serial(row.ticket_id, run) : run()
  }

  private endGuide(row: Row): void {
    if (row.guide_run_id !== null && this.deps.agents.isLive(row.guide_run_id)) this.deps.agents.end(row.guide_run_id)
    if (row.chunk_run_id !== null) void this.deps.agents.stop(row.chunk_run_id)
  }

  private async removeGuideWorktrees(row: Row): Promise<void> {
    if (row.review_id !== null) return
    for (const place of await this.places(row)) {
      const path = await this.guidePath(row, place)
      await this.deps.engine.deps.workspaces.beforeRemove?.(path).catch(() => undefined)
      await removeWorktree(place.runner, place.repo.path, path).catch(() => undefined)
    }
  }

  /** Each approved change as one commit on the ticket branch, in order; the scratch branch deleted. */
  private async commitApproved(row: Row): Promise<void> {
    const { engine } = this.deps
    const ticket = engine.deps.tickets.get(row.ticket_id as number)
    const approved = this.changeRows(row.id).filter((change) => change.state === 'approved')
    const ci = row.kind === 'ci-fix' ? json<HeldFix | null>(row.ci, null) : null
    const finals: Record<string, string> = {}
    const commits: string[] = []
    for (const place of await this.places(row)) {
      if (!place.branch) continue
      const scratch = await gitIn(place.runner, place.path, ['rev-parse', 'HEAD'])
      if ((await changedFiles(place.runner, place.path)).length > 0) await discardChanges(place.runner, place.path)
      await gitIn(place.runner, place.path, ['switch', place.branch])
      const start = await gitIn(place.runner, place.path, ['rev-parse', 'HEAD'])
      const picks: { sha: string; subject: string; body: string }[] = []
      if (ci && ci.checkpoint && json<Record<string, string>>(row.to_shas, {})[place.repo.name]) picks.push({ sha: ci.checkpoint, subject: ci.subject, body: ci.body })
      for (const change of approved) {
        const sha = json<Record<string, string>>(change.checkpoints, {})[place.repo.name]
        if (sha) picks.push({ sha, subject: change.subject ?? `walkthrough change ${change.request_id}`, body: change.note ?? '' })
      }
      let clean = true
      for (const pick of picks) {
        const applied = await place.runner.exec(['git', 'cherry-pick', '--no-commit', pick.sha], { cwd: place.path, timeoutMs: 60_000 })
        if (applied.code !== 0) {
          clean = false
          break
        }
        await gitIn(place.runner, place.path, ['commit', '--quiet', '--allow-empty', '-m', pick.subject, ...(pick.body.trim() ? ['-m', pick.body.trim()] : [])])
      }
      if (!clean) {
        // They don't come apart cleanly (one was built on a rejected one): one commit of the scratch branch's final state instead.
        await place.runner.exec(['git', 'cherry-pick', '--abort'], { cwd: place.path })
        await gitIn(place.runner, place.path, ['reset', '--hard', '--quiet', start])
        await gitIn(place.runner, place.path, ['restore', '--source', scratch, '--staged', '--worktree', '--', '.'])
        const names = [ci ? `the fix for ${ci.check}` : null, ...approved.map((change) => `change ${change.request_id.replace(/^c/, '')}`)].filter(Boolean).join(', ')
        await gitIn(place.runner, place.path, ['commit', '--quiet', '-m', ci ? ci.subject : `${ticket.key}: walkthrough changes`, '-m', `Made during the walkthrough: ${names}.`])
      }
      await place.runner.exec(['git', 'branch', '-D', scratchBranch(ticket.key)], { cwd: place.path })
      finals[place.repo.name] = await gitIn(place.runner, place.path, ['rev-parse', 'HEAD'])
      if (finals[place.repo.name] !== start) commits.push(`${place.repo.name} ${finals[place.repo.name].slice(0, 7)}`)
    }
    this.endGuide(row)
    await this.removeGuideWorktrees(row)
    this.update(row.id, { state: 'finished', final_shas: JSON.stringify(finals) }, true)
    engine.deps.tickets.log(ticket.id, 'git', commits.length ? `Walkthrough finished. Committed ${commits.join(', ')}` : 'Walkthrough finished with no changes')
    this.emit(this.row(row.id))
    const current = engine.deps.tickets.get(ticket.id)
    if (row.kind === 'stage') {
      await engine.advance(engine.update(current.id, { status: 'running', waitingFor: null }))
      return
    }
    if (ci) await this.pushFix(current, row, ci)
  }

  /** Pushes a CI fix after its walkthrough, and Watch CI carries on. */
  private async pushFix(ticket: Ticket, row: Row, ci: HeldFix): Promise<void> {
    const { engine, prs } = this.deps
    const [place] = (await this.places(row)).filter((item) => item.repo.id === ci.repoId)
    if (!place?.branch) return
    const behind = await engine.pullFromOrigin(ticket, [{ name: place.repo.name, path: place.path, branch: place.branch }])
    if (behind) {
      prs.finishAttempt(ci.prId, ci.attempt, 'needs-you', ci.runId)
      engine.stop(ticket, 'ci_needs_you', behind)
      return
    }
    try {
      await pushBranch(place.runner, place.path, place.branch)
    } catch (error) {
      prs.finishAttempt(ci.prId, ci.attempt, 'needs-you', ci.runId)
      engine.stop(ticket, 'ci_needs_you', `Couldn't push the fix to ${ci.pr}: ${(error as Error).message}`)
      return
    }
    prs.update(ci.prId, { pushedSha: await gitIn(place.runner, place.path, ['rev-parse', 'HEAD']) })
    prs.finishAttempt(ci.prId, ci.attempt, 'fixed', ci.runId)
    engine.update(ticket.id, { status: 'idle', waitingFor: null, stopReason: null, stopDetail: null }, `Pushed the fix for ${ci.check} to ${ci.pr} after your walkthrough. Watching CI again.`)
  }

  /** Throws a CI fix away: the worktree goes back to the ticket branch, and the ticket stops for you. */
  private async dropFix(row: Row, why: string): Promise<void> {
    const { engine, prs } = this.deps
    const ticket = engine.deps.tickets.get(row.ticket_id as number)
    const ci = json<HeldFix | null>(row.ci, null)
    for (const place of await this.places(row)) {
      if (place.branch) await this.leaveScratch(ticket, { path: place.path, repoId: place.repo.id, branch: place.branch }).catch(() => undefined)
    }
    this.endGuide(row)
    await this.removeGuideWorktrees(row)
    if (this.row(row.id).state !== 'failed') this.update(row.id, { state: 'finished', final_shas: null, note: why }, true)
    if (ci) prs.finishAttempt(ci.prId, ci.attempt, 'needs-you', ci.runId)
    engine.stop(engine.deps.tickets.get(ticket.id), 'ci_needs_you', `${why}${ci ? ` ${ci.check} on ${ci.pr} is still failing.` : ''}`)
    this.emit(this.row(row.id))
  }

  /**
   * Ends a ticket's open walkthrough without committing anything: before a send-back, a reset to Plan, a teardown
   * or moving it back to the Backlog. The scratch branch and everything on it go.
   */
  async abandon(ticketId: number, why: string): Promise<void> {
    const row = this.openFor(ticketId)
    if (!row) return
    await this.serial(row.id, async () => {
      for (const change of this.changeRows(row.id).filter((item) => item.state === 'running' && item.run_id !== null)) {
        this.updateChange(change.id, { state: 'cancelled' })
        await this.deps.agents.stop(change.run_id as number)
      }
      const ticket = this.deps.engine.deps.tickets.get(ticketId)
      for (const place of await this.places(row)) {
        if (place.branch) await this.leaveScratch(ticket, { path: place.path, repoId: place.repo.id, branch: place.branch }).catch(() => undefined)
      }
      this.endGuide(row)
      await this.removeGuideWorktrees(row)
      const ci = json<HeldFix | null>(row.ci, null)
      if (ci) this.deps.prs.finishAttempt(ci.prId, ci.attempt, 'needs-you', ci.runId)
      this.update(row.id, { state: 'failed', note: why }, true)
      this.deps.engine.deps.tickets.log(ticketId, 'pipeline', `Walkthrough ended without committing: ${why}`)
      this.emit(this.row(row.id))
    })
  }

  /** Whether a ticket has a walkthrough open: Watch CI starts no fix and nothing is pushed while one is. */
  isOpen(ticketId: number): boolean {
    return this.openFor(ticketId) !== null
  }

  /** The worktree paths of an environment, for tests and the engine. */
  static paths(environment: Environment): Record<string, string> {
    return Object.fromEntries(environment.repos.map((repo) => [repo.name, repo.path]))
  }
}
