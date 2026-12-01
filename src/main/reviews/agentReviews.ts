import { FINDINGS_FILE, findingComment, findingPlacement, parseFindings, type AgentReview, type AgentReviewBrief, type AgentReviewState, type FindingOutcome, type PostedFinding } from '@shared/agentReview'
import type { RepoDiff } from '@shared/ticketDetail'
import type { Project } from '@shared/model'
import { parseProgress, PROGRESS_FILE } from '@shared/progress'
import { AGENT_REVIEW_PROMPT, composePrompt, PROGRESS_EXAMPLES, progressPrompt } from '@shared/prompts'
import { parsePrLink, reviewSlug, type PrConversation, type Review } from '@shared/reviews'
import type { CrewMember } from '@shared/runs'
import { render } from '@shared/template'
import type { RunTooling } from '@shared/tooling'
import type { CrewStore } from '../agents/crew'
import type { AgentManager } from '../agents/manager'
import type { SessionOutcome } from '../agents/session'
import type { Db } from '../db'
import type { GitHubReviews } from '../integrations/githubReviews'
import type { ProjectStore } from '../projects/store'
import type { Runner, RunnerFor } from '../runner/types'
import type { Workspaces } from '../workspace/workspaces'
import type { ReviewStore } from './store'

interface Row {
  id: number
  review_id: number
  run_id: number | null
  crew_id: number | null
  head_sha: string
  state: AgentReviewState
  summary: string | null
  findings: string
  note: string | null
  created_at: string
  finished_at: string | null
}

export interface AgentReviewsDeps {
  db: Db
  reviews: ReviewStore
  projects: ProjectStore
  crew: CrewStore
  agents: AgentManager
  workspaces: Workspaces
  runnerFor: RunnerFor
  github: GitHubReviews
  userName(): string
  houseRules(project: Project): string
  tooling?(project: Project, repoPaths: Record<string, string>): Promise<RunTooling>
  /** The review's diff, as the Review screen shows it. */
  diff(reviewId: number): Promise<RepoDiff[]>
  /** `listed` is false for changes the review list doesn't show (each finding as it's added), so it isn't re-read. */
  changed(review: Review, listed?: boolean): void
}

/** The crew member who reviews when you don't pick one: the first Reviewer, or else the first member. */
export function defaultReviewer(crew: CrewMember[]): CrewMember | null {
  return crew.find((member) => member.role === 'Reviewer') ?? crew.find((member) => member.role !== 'Forge only') ?? crew[0] ?? null
}

/** The comments already on a PR, briefly, so the agent doesn't raise them again. */
function existingThreads(conversation: PrConversation): string {
  return conversation.threads
    .filter((thread) => !thread.resolved && thread.comments.length > 0)
    .slice(0, 40)
    .map((thread) => {
      const first = thread.comments[0]
      const where = thread.line !== null ? `${thread.path}:${thread.line}` : thread.path
      return `- ${where} (${first.author}): ${first.body.replace(/\s+/g, ' ').slice(0, 200)}`
    })
    .join('\n')
}

/**
 * Agent reviews: a crew member reads a review's PR in its worktree, read-only, keeping its steps in progress.json
 * and writing findings.json. When it finishes, each finding becomes a draft comment in your pending GitHub review:
 * on its line when GitHub takes it there, otherwise on its file. Nothing is submitted; that stays yours to do.
 */
export class AgentReviews {
  constructor(private readonly deps: AgentReviewsDeps) {
    // Runs don't outlive the app, so one left going by the last session has stopped.
    deps.db.prepare("UPDATE agent_reviews SET state = 'stopped', finished_at = datetime('now') WHERE state IN ('running', 'posting')").run()
  }

  private row(id: number): Row {
    const row = this.deps.db.prepare('SELECT * FROM agent_reviews WHERE id = ?').get(id) as Row | undefined
    if (!row) throw new Error(`No agent review ${id}`)
    return row
  }

  private latestRow(reviewId: number): Row | null {
    return (this.deps.db.prepare('SELECT * FROM agent_reviews WHERE review_id = ? ORDER BY id DESC LIMIT 1').get(reviewId) as Row | undefined) ?? null
  }

  private update(id: number, changes: { state?: AgentReviewState; summary?: string | null; findings?: PostedFinding[]; note?: string | null; runId?: number; finished?: boolean }): void {
    const columns = { state: changes.state, summary: changes.summary, findings: changes.findings === undefined ? undefined : JSON.stringify(changes.findings), note: changes.note, run_id: changes.runId }
    const entries = Object.entries(columns).filter(([, value]) => value !== undefined) as [string, string | number | null][]
    const sets = entries.map(([column]) => `${column} = ?`)
    const values = entries.map(([, value]) => value)
    if (changes.finished) sets.push("finished_at = datetime('now')")
    if (sets.length > 0) this.deps.db.prepare(`UPDATE agent_reviews SET ${sets.join(', ')} WHERE id = ?`).run(...values, id)
  }

  private crewName(crewId: number | null): string {
    if (crewId === null) return 'The agent'
    try {
      return this.deps.crew.get(crewId).name
    } catch {
      return 'The agent'
    }
  }

  /** Where an agent review writes progress.json and findings.json: beside the review worktrees, never in one. */
  private async folder(review: Review, id: number): Promise<{ runner: Runner; worktree: string; outputs: string }> {
    const project = this.deps.projects.get(review.projectId)
    const repo = project.repos.find((item) => item.id === review.repoId)
    if (!repo) throw new Error(`Repo ${review.repoId} isn't in ${project.name}`)
    const runner = this.deps.runnerFor(repo.runtime, project)
    const slug = reviewSlug(repo.name, review.kind === 'pr' && review.prNumber !== null ? { prNumber: review.prNumber } : { branch: review.headRef })
    const worktree = await this.deps.workspaces.reviewWorktreePath(project, repo, slug)
    const outputs = await this.deps.workspaces.reviewWorktreePath(project, repo, runner.join('.agent', `${slug}-${id}`))
    return { runner, worktree, outputs }
  }

  /** For the review list: what the latest agent review is doing, and how many findings it has. */
  brief(reviewId: number): AgentReviewBrief | null {
    const row = this.latestRow(reviewId)
    return row ? { state: row.state, findings: (JSON.parse(row.findings) as unknown[]).length } : null
  }

  /** The review's latest agent review, with its steps read fresh from progress.json. */
  async get(reviewId: number): Promise<AgentReview | null> {
    const row = this.latestRow(reviewId)
    if (!row) return null
    let progress = null
    try {
      const { runner, outputs } = await this.folder(this.deps.reviews.get(reviewId), row.id)
      progress = parseProgress(await runner.readFile(runner.join(outputs, PROGRESS_FILE)))
    } catch {
      // Steps are only for watching: none to show if the folder's gone.
    }
    return {
      id: row.id,
      reviewId: row.review_id,
      runId: row.run_id,
      crewId: row.crew_id,
      crewName: this.crewName(row.crew_id),
      headSha: row.head_sha,
      state: row.state,
      summary: row.summary,
      findings: JSON.parse(row.findings) as PostedFinding[],
      progress,
      note: row.note,
      createdAt: row.created_at,
      finishedAt: row.finished_at
    }
  }

  /** Starts an agent review of the review's code as it is in its worktree now. */
  async start(reviewId: number, crewId: number | null): Promise<AgentReview> {
    const review = this.deps.reviews.get(reviewId)
    if (review.state !== 'open') throw new Error(`This ${review.kind === 'pr' ? 'PR' : 'branch'} is ${review.state}, so there's nothing to review`)
    const latest = this.latestRow(reviewId)
    if (latest && (latest.state === 'running' || latest.state === 'posting')) throw new Error('An agent is already reviewing this')
    const member = crewId !== null ? this.deps.crew.get(crewId) : defaultReviewer(this.deps.crew.list())
    if (!member) throw new Error('Add a crew member first (Crew), to have one review this')
    const project = this.deps.projects.get(review.projectId)

    // The PR as GitHub has it: its description, and the comments already on it.
    let conversation: PrConversation | null = null
    const link = review.prUrl ? parsePrLink(review.prUrl) : null
    if (link) {
      const repo = project.repos.find((item) => item.id === review.repoId)
      if (repo) conversation = await this.deps.github.conversation(this.deps.runnerFor(repo.runtime, project), repo.path, link.githubRepo, link.number)
    }

    const id = Number(this.deps.db.prepare('INSERT INTO agent_reviews (review_id, crew_id, head_sha) VALUES (?, ?, ?)').run(reviewId, member.id > 0 ? member.id : null, review.headSha).lastInsertRowid)
    try {
      const { runner, worktree, outputs } = await this.folder(review, id)
      await runner.exec(['mkdir', '-p', outputs])
      const values: Record<string, string> = {
        'crew.name': member.name,
        'user.name': this.deps.userName(),
        'pr.repo': review.repo,
        'pr.ref': review.kind === 'pr' ? `#${review.prNumber}` : review.headRef,
        'pr.title': review.title,
        'pr.url': review.prUrl ?? '',
        'pr.author': review.author ?? '',
        'pr.head': review.headRef,
        'pr.base': review.baseRef,
        'pr.body': conversation?.body.trim() ?? '',
        'pr.threads': conversation ? existingThreads(conversation) : '',
        'base.ref': `origin/${review.baseRef}`,
        'workspace.path': worktree,
        'outputs.dir': outputs
      }
      const text = composePrompt(`${AGENT_REVIEW_PROMPT}\n\n${progressPrompt(PROGRESS_EXAMPLES.prReview)}`, this.deps.houseRules(project), false)
      const prompt = render(text, (name) => values[name] ?? '').text
      const tooling = this.deps.tooling ? await this.deps.tooling(project, { [review.repo]: worktree }) : null
      const { runId, done } = this.deps.agents.start({
        reviewId,
        stage: 'agent-review',
        crew: member,
        runner,
        cwd: worktree,
        prompt,
        profile: 'review',
        addDirs: [outputs],
        recordPrompt: `Review ${review.repo} ${values['pr.ref']}: ${review.title}`,
        mcpConfig: tooling?.mcpConfig,
        allowedTools: tooling?.allowedTools,
        deniedTools: tooling?.deniedTools,
        settings: tooling?.settings
      })
      this.update(id, { runId })
      void done.then(
        (outcome) => this.finish(id, outcome),
        (error: unknown) => this.fail(id, (error as Error).message)
      )
    } catch (error) {
      this.fail(id, (error as Error).message)
      throw error
    }
    this.deps.changed(review)
    return (await this.get(reviewId)) as AgentReview
  }

  private fail(id: number, note: string, state: AgentReviewState = 'failed'): void {
    this.update(id, { state, note, finished: true })
    this.deps.changed(this.deps.reviews.get(this.row(id).review_id))
  }

  /** When the run ends: put back anything it changed, read its findings, and add them to your review. */
  async finish(id: number, outcome: SessionOutcome): Promise<void> {
    const row = this.row(id)
    const review = this.deps.reviews.get(row.review_id)
    let putBack: string | null = null
    try {
      const { runner, worktree, outputs } = await this.folder(review, id)
      putBack = await this.putBack(runner, worktree, row.head_sha)
      if (outcome.state !== 'done') {
        this.fail(id, [outcome.state === 'stopped' ? 'Stopped before it finished.' : `It failed: ${outcome.error ?? 'the agent ended with an error'}.`, putBack].filter(Boolean).join(' '), outcome.state === 'stopped' ? 'stopped' : 'failed')
        return
      }
      const { summary, findings, problems } = parseFindings(await runner.readFile(runner.join(outputs, FINDINGS_FILE)))
      if (findings.length === 0 && problems.length > 0) {
        this.fail(id, [`${problems.join('. ')}.`, putBack].filter(Boolean).join(' '))
        return
      }
      const note = [problems.length ? `Left out: ${problems.join('; ')}.` : null, putBack].filter(Boolean).join(' ') || null
      const posted: PostedFinding[] = findings.map((finding) => ({ ...finding, outcome: null }))
      this.update(id, { state: 'posting', summary, findings: posted, note })
      this.deps.changed(review)
      await this.post(review, row.head_sha, posted, (findingsSoFar) => {
        this.update(id, { findings: findingsSoFar })
        this.deps.changed(review, false)
      })
      this.update(id, { state: 'done', findings: posted, finished: true })
      this.deps.changed(review)
    } catch (error) {
      this.fail(id, [(error as Error).message, putBack].filter(Boolean).join(' '))
    }
  }

  /** The agent shouldn't change the worktree; if it did, it goes back to the commit it reviewed. */
  private async putBack(runner: Runner, worktree: string, sha: string): Promise<string | null> {
    const status = await runner.exec(['git', 'status', '--porcelain'], { cwd: worktree, timeoutMs: 60_000 })
    if (status.code !== 0 || !status.stdout.trim()) return null
    await runner.exec(['git', 'checkout', '--detach', '--force', sha], { cwd: worktree, timeoutMs: 60_000 })
    await runner.exec(['git', 'clean', '-fdq'], { cwd: worktree, timeoutMs: 60_000 })
    return 'It changed files in the worktree, which Eregion put back.'
  }

  /**
   * Adds each finding to your pending review as a draft, one at a time, saving each outcome as it goes. A branch
   * has no PR, so its findings stay in Eregion.
   */
  private async post(review: Review, reviewedSha: string, findings: PostedFinding[], progress: (findings: PostedFinding[]) => void): Promise<void> {
    const link = review.prUrl ? parsePrLink(review.prUrl) : null
    if (review.kind !== 'pr' || !link) {
      for (const finding of findings) finding.outcome = { kind: 'kept', reason: 'A branch has no PR to comment on' }
      progress(findings)
      return
    }
    const project = this.deps.projects.get(review.projectId)
    const repo = project.repos.find((item) => item.id === review.repoId)
    if (!repo) throw new Error(`Repo ${review.repoId} isn't in ${project.name}`)
    const runner = this.deps.runnerFor(repo.runtime, project)
    const [diff] = await this.deps.diff(review.id)
    const patches = new Map((diff?.files ?? []).map((file) => [file.path, file.patch]))
    let conversation: Pick<PrConversation, 'prId' | 'pendingReviewId' | 'headSha'> = await this.deps.github.conversation(runner, repo.path, link.githubRepo, link.number)
    // Line numbers only match GitHub's when the worktree, what was reviewed and the PR are on the same commit.
    const sameHead = conversation.headSha === reviewedSha && diff?.head === reviewedSha
    for (const finding of findings) {
      let placement = findingPlacement(finding, patches.get(finding.path), sameHead)
      let outcome: FindingOutcome
      if (placement.kind === 'kept') outcome = placement
      else {
        try {
          const thread = placement.kind === 'line'
            ? { path: finding.path, body: findingComment(finding, placement), line: placement.line, startLine: placement.startLine, side: 'RIGHT' as const }
            : { path: finding.path, body: findingComment(finding, placement), file: true as const }
          let added
          try {
            added = await this.deps.github.addThread(runner, repo.path, conversation, thread)
          } catch (error) {
            // GitHub refused the line: it goes on the file instead, naming its line.
            if (placement.kind !== 'line') throw error
            placement = { kind: 'file' }
            added = await this.deps.github.addThread(runner, repo.path, conversation, { path: finding.path, body: findingComment(finding, placement), file: true })
          }
          conversation = { ...conversation, pendingReviewId: added.reviewId }
          outcome = placement.kind === 'line' ? { kind: 'line', line: placement.line, threadId: added.threadId } : { kind: 'file', threadId: added.threadId }
        } catch (error) {
          outcome = { kind: 'failed', reason: (error as Error).message }
        }
      }
      finding.outcome = outcome
      progress(findings)
    }
  }
}
