import type { PrStore } from './pipeline/prs'
import { ticketBase } from '@shared/subIssues'
import type { EregionApi } from '@shared/api'
import { ticketCard } from '@shared/cards'
import { noChangeBlockers, parseBuildNotes, parseFixes, parsePlan, parseReview, parseSpec } from '@shared/outputs'
import { REVIEWER_NOTES } from '@shared/pipeline'
import { parseProgress, PROGRESS_FILE } from '@shared/progress'
import { CHECKS_FILE, EVIDENCE_MIME, evidenceKind, formatJson, isEvidencePath, parseChecks, parseProof, PROOF_FILE, type EvidenceFile } from '@shared/proof'
import { parseQuestions, questionsFileProblems } from '@shared/questions'
import { QUESTIONS_FILE } from './pipeline/engine'
import { reviewerNoteTags, ticketSubject } from '@shared/diffReview'
import type { DiffFile, RepoDiff, TicketOutputs } from '@shared/ticketDetail'
import type { Ticket, TicketCard } from '@shared/tickets'
import type { Db } from './db'
import type { CrewStore } from './agents/crew'
import type { AgentManager } from './agents/manager'
import type { RunStore } from './agents/runs'
import type { PipelineEngine } from './pipeline/engine'
import type { PipelineStore, TicketStore } from './pipeline/stores'
import type { ProjectStore } from './projects/store'
import { filesToReview } from './workspace/git'
import { readRepoDiff, type DiffTarget } from './diffs'
import type { Workspaces } from './workspace/workspaces'
import type { Editors } from './editors'
import type { Runner } from './runner/types'

export type TicketsApi = Pick<
  EregionApi,
  | 'listTickets'
  | 'getTicket'
  | 'getTicketOutputs'
  | 'getTicketDiff'
  | 'createTicket'
  | 'startTicket'
  | 'approvePlan'
  | 'answerQuestions'
  | 'closeNoChange'
  | 'splitPlan'
  | 'getProofFile'
  | 'approveReview'
  | 'approveStage'
  | 'sendBack'
  | 'backToPlan'
  | 'retryTicket'
  | 'allowOneMoreLoop'
  | 'releaseSlot'
  | 'stopTicketRun'
  | 'pauseTicket'
  | 'resumeTicket'
  | 'discardTicket'
  | 'resetToPlan'
  | 'continueTicketConversation'
  | 'startServices'
  | 'stopServices'
  | 'openInEditor'
  | 'getEditor'
  | 'setEditor'
  | 'listEditors'
  | 'updateFromBase'
  | 'getPipeline'
  | 'savePipeline'
  | 'listPipelineVersions'
  | 'getPipelineVersion'
  | 'restorePipelineVersion'
  | 'restorePipelineStage'
>

/** The largest video or screenshot the Proof tab shows in place, and the longest response. */
const PROOF_MEDIA_LIMIT = 40 * 1024 * 1024
const PROOF_TEXT_LIMIT = 2 * 1024 * 1024

export interface TicketsApiDeps {
  db: Db
  editors: Editors
  /** The runner for this machine's first runtime, where Settings looks for editors. */
  machineRunner: () => Runner
  projects: ProjectStore
  tickets: TicketStore
  pipelines: PipelineStore
  crew: CrewStore
  runs: RunStore
  agents: AgentManager
  workspaces: Workspaces
  engine: PipelineEngine
  /** The pull requests store, so cards can show Watch CI. */
  prs?: PrStore
  /** Called after work that started in the background fails, so the error is not lost. */
  onBackgroundError(ticketId: number, error: Error): void
}

/** Runs pipeline work in the background: screens follow it through ticket events. */
function background(deps: TicketsApiDeps, ticketId: number, task: () => Promise<void>): Promise<void> {
  void task().catch((error: Error) => deps.onBackgroundError(ticketId, error))
  return Promise.resolve()
}

/** A ticket's changing repos for its diff: each worktree, compared with origin's default branch. */
export async function ticketDiffTargets(deps: Pick<TicketsApiDeps, 'projects' | 'workspaces' | 'engine'>, ticket: Ticket): Promise<DiffTarget[]> {
  const project = deps.projects.get(ticket.projectId)
  const environment = deps.workspaces.get(`ticket:${ticket.id}`)
  const runner = deps.engine.runner(project)
  const result: DiffTarget[] = []
  for (const repo of project.repos) {
    if (!ticket.affectedRepos.includes(repo.name)) continue
    const state = environment?.repos.find((item) => item.repoId === repo.id)
    const path = state?.path ?? (await deps.workspaces.worktreePath(project, repo, ticket.key))
    result.push({ repo: repo.name, repoId: repo.id, mainPath: repo.path, runner, path, base: `origin/${ticketBase(ticket, repo)}`, branch: ticket.branch })
  }
  return result
}

export function createTicketsApi(deps: TicketsApiDeps): TicketsApi {
  const { db, projects, tickets, pipelines, crew, runs, workspaces, engine } = deps

  const lastAgentText = (ticket: Ticket): string | null => {
    const runId = ticket.currentRunId ?? runs.forTicket(ticket.id).at(-1)?.id
    if (!runId) return null
    const events = runs.events(runId)
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index]
      if (event.kind === 'text') return event.text
    }
    return null
  }

  const prLinks = (ticket: Ticket): { label: string; url: string }[] =>
    (db.prepare('SELECT r.name AS repo, p.number, p.url FROM pull_requests p JOIN repos r ON r.id = p.repo_id WHERE p.ticket_id = ? ORDER BY r.position').all(ticket.id) as { repo: string; number: number; url: string }[]).map(
      (row) => ({ label: `${row.repo} #${row.number}`, url: row.url })
    )

  const openQuestions = async (ticket: Ticket): Promise<number> => {
    if (ticket.waitingFor !== 'answers') return 0
    try {
      const markdown = await engine.readOutput(ticket, 'plan.md')
      return markdown ? engine.plan(ticket, markdown).questions.filter((question) => !question.answered).length : 0
    } catch {
      return 0
    }
  }

  const card = async (ticket: Ticket): Promise<TicketCard> => {
    const stages = engine.stages(ticket)
    const stage = stages.find((item) => item.id === ticket.stage)
    let crewId: number | null = null
    try {
      crewId = stage ? engine.crewFor(stage).id : null
    } catch {
      crewId = null
    }
    return ticketCard({ ticket, stages, crewId, environment: workspaces.get(`ticket:${ticket.id}`), lastAgentText: lastAgentText(ticket), openQuestions: await openQuestions(ticket), prLinks: prLinks(ticket), prs: deps.prs?.forTicket(ticket.id) })
  }

  const readOutputs = async (ticket: Ticket): Promise<TicketOutputs> => {
    const project = projects.get(ticket.projectId)
    const repoNames = project.repos.map((repo) => repo.name)
    const dir = await engine.outputsDir(ticket)
    const read = (name: string): Promise<string | null> => engine.readOutput(ticket, name)
    const [planText, specText, notesText, reviewText, fixesText, reviewerNotes, buildLog, questionsText, progressText, checksText, proofText] = await Promise.all([
      read('plan.md'),
      read('spec.md'),
      read('build-notes.md'),
      read('review.json'),
      read('fixes.json'),
      read(REVIEWER_NOTES),
      read('build-log.md'),
      read(QUESTIONS_FILE),
      read(PROGRESS_FILE),
      read(CHECKS_FILE),
      read(PROOF_FILE)
    ])
    const plan = planText === null ? null : parsePlan(planText, repoNames)
    const spec = specText === null ? null : parseSpec(specText)
    const review = reviewText === null ? null : parseReview(reviewText, repoNames, spec?.behaviours.map((behaviour) => behaviour.id))
    const runner = engine.runner(project)
    const listing = await runner.exec(['sh', '-c', 'ls -1 "$1" 2>/dev/null; true', 'sh', runner.join(dir, 'history')])
    // fixes.json answers the review before its Build pass, which is kept in history once a newer review runs.
    const idsIn = (text: string | null): string[] => {
      try {
        return text ? ((JSON.parse(text) as { issues?: { id: string }[] }).issues ?? []).map((issue) => issue.id) : []
      } catch {
        return []
      }
    }
    let answered = reviewText
    try {
      const loop = fixesText ? Number((JSON.parse(fixesText) as { loop?: unknown }).loop) : NaN
      if (Number.isInteger(loop) && loop > 1) answered = (await read(`history/review-${loop - 1}.json`)) ?? reviewText
    } catch {
      answered = reviewText
    }
    const issueIds = idsIn(answered)
    const prDescriptions: Record<string, string> = {}
    for (const name of repoNames) {
      const text = await read(`pr-${name}.md`)
      if (text !== null) prDescriptions[name] = text
    }
    return {
      prDescriptions,
      reviewerNotes,
      buildLog,
      dir,
      plan: plan && planText !== null ? { markdown: planText, parsed: plan, blockers: await engine.approvalBlockers(ticket, plan), noChangeBlockers: noChangeBlockers(plan) } : null,
      slices: await engine.proposedSlices(ticket),
      progress: parseProgress(progressText),
      checks: checksText === null ? null : { markdown: checksText, parsed: parseChecks(checksText, spec ? spec.behaviours.map((behaviour) => behaviour.id) : null) },
      proof: proofText === null ? null : { text: proofText, ...parseProof(proofText, checksText === null ? [] : parseChecks(checksText).checks) },
      // Cards only from a file that's valid for this plan; otherwise the questions show as plain text.
      questions: questionsText !== null && plan && questionsFileProblems(questionsText, plan.questions).length === 0 ? parseQuestions(questionsText).questions : null,
      spec: spec && specText !== null ? { markdown: specText, parsed: spec } : null,
      buildNotes: notesText === null ? null : { markdown: notesText, parsed: parseBuildNotes(notesText) },
      review: reviewText === null || !review ? null : { text: reviewText, review: review.review, problems: review.problems },
      fixes: fixesText === null ? null : (() => {
        const parsed = parseFixes(fixesText, issueIds)
        return { text: fixesText, fixes: parsed.fixes, problems: parsed.problems }
      })(),
      history: listing.stdout.split('\n').filter(Boolean)
    }
  }

  return {
    listTickets: async (projectId) => Promise.all(tickets.list(projectId).map(card)),
    getTicket: async (ticketId) => {
      const ticket = tickets.get(ticketId)
      return {
        card: await card(ticket),
        stages: engine.stages(ticket),
        runs: runs.forTicket(ticketId),
        environment: workspaces.get(`ticket:${ticketId}`) ?? null,
        log: tickets.logEntries(ticketId)
      }
    },
    getTicketOutputs: async (ticketId) => readOutputs(tickets.get(ticketId)),
    getTicketDiff: async (ticketId) => {
      const ticket = tickets.get(ticketId)
      const outputs = await readOutputs(ticket).catch(() => null)
      const severities = new Map((outputs?.review?.review?.issues ?? []).map((issue) => [issue.id, issue.severity]))
      let previousIssues: Map<string, string> = severities
      try {
        const runner = engine.runner(projects.get(ticket.projectId))
        const history = outputs?.history.filter((name) => name.startsWith('review-')).sort() ?? []
        for (const name of history) {
          const text = await runner.readFile(runner.join(outputs?.dir ?? '', 'history', name))
          for (const issue of (JSON.parse(text ?? '{}') as { issues?: { id: string; severity: string }[] }).issues ?? []) previousIssues.set(issue.id, issue.severity)
        }
      } catch {
        previousIssues = severities
      }
      const subject = ticketSubject(ticketId)
      const result: RepoDiff[] = []
      for (const target of await ticketDiffTargets(deps, ticket)) {
        const notes = outputs?.reviewerNotes ? reviewerNoteTags(outputs.reviewerNotes, target.repo) : new Map<string, DiffFile['note']>()
        result.push(
          await readRepoDiff(db, subject, target, (file) => ({
            fixes: (outputs?.fixes?.fixes ?? [])
              .filter((fix) => fix.fixed && (fix.files.includes(`${target.repo}/${file.path}`) || fix.files.includes(file.path)))
              .map((fix) => ({ issueId: fix.issueId, severity: previousIssues.get(fix.issueId) ?? 'medium' })),
            note: notes.get(file.path) ?? null
          }))
        )
      }
      return result
    },
    createTicket: async (projectId, title, description) => {
      const project = projects.get(projectId)
      if (!title.trim()) throw new Error('Give the ticket a title')
      const count = (db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE project_id = ?').get(projectId) as { n: number }).n
      let number = count + 1
      while (tickets.findByKey(projectId, `${project.initials}-${number}`)) number++
      return tickets.create({ projectId, key: `${project.initials}-${number}`, title: title.trim(), description })
    },
    startTicket: (ticketId) => background(deps, ticketId, () => engine.start(ticketId)),
    approvePlan: (ticketId) => engine.approvePlan(ticketId),
    answerQuestions: (ticketId, answers) => engine.answerQuestions(ticketId, answers),
    closeNoChange: (ticketId, pick) => engine.closeNoChange(ticketId, pick),
    splitPlan: (ticketId) => engine.splitPlan(ticketId),
    getProofFile: async (ticketId, path): Promise<EvidenceFile> => {
      const ticket = tickets.get(ticketId)
      const clean = path.replace(/\\/g, '/')
      if (!isEvidencePath(clean)) throw new Error(`${path} isn't a proof file`)
      const runner = engine.runner(projects.get(ticket.projectId))
      const file = runner.join(await engine.outputsDir(ticket), clean)
      const size = await runner.exec(['sh', '-c', 'wc -c < "$1"', 'sh', file])
      if (size.code !== 0) return { path: clean, text: null, dataUrl: null, problem: "The file isn't there any more" }
      const bytes = Number(size.stdout.trim())
      const kind = evidenceKind(clean)
      if (kind === 'video' || kind === 'image') {
        if (bytes > PROOF_MEDIA_LIMIT) return { path: clean, text: null, dataUrl: null, problem: `It's ${Math.round(bytes / 1024 / 1024)} MB, too big to show here. It's in ${file}` }
        // No `-w 0`: macOS's base64 doesn't have it (GNU's wraps without it), so strip the line breaks instead.
        const encoded = await runner.exec(['sh', '-c', 'encoded=$(base64 < "$1") && printf %s "$encoded" | tr -d "\\n"', 'sh', file])
        if (encoded.code !== 0) return { path: clean, text: null, dataUrl: null, problem: "The file couldn't be read" }
        const mime = EVIDENCE_MIME[clean.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'application/octet-stream'
        return { path: clean, text: null, dataUrl: `data:${mime};base64,${encoded.stdout.trim()}`, problem: null }
      }
      if (kind === 'other') return { path: clean, text: null, dataUrl: null, problem: `This kind of file isn't shown here. It's in ${file}` }
      if (bytes > PROOF_TEXT_LIMIT) return { path: clean, text: null, dataUrl: null, problem: `It's ${Math.round(bytes / 1024)} KB, too long to show here. It's in ${file}` }
      const text = (await runner.readFile(file)) ?? ''
      return { path: clean, text: kind === 'json' ? formatJson(text) : text, dataUrl: null, problem: null }
    },
    approveReview: (ticketId) => background(deps, ticketId, () => engine.approveReview(ticketId)),
    approveStage: (ticketId) => background(deps, ticketId, () => engine.approveStage(ticketId)),
    sendBack: (ticketId, note) => background(deps, ticketId, () => engine.sendBack(ticketId, note)),
    backToPlan: (ticketId, note) => background(deps, ticketId, () => engine.backToPlan(ticketId, note)),
    retryTicket: (ticketId, note) => background(deps, ticketId, () => engine.retry(ticketId, note)),
    allowOneMoreLoop: (ticketId) => background(deps, ticketId, () => engine.allowOneMoreLoop(ticketId)),
    releaseSlot: (ticketId) => engine.releaseSlot(ticketId),
    stopTicketRun: (ticketId) => engine.stopRun(ticketId),
    pauseTicket: (ticketId) => engine.pause(ticketId),
    resumeTicket: (ticketId) => background(deps, ticketId, () => engine.resume(ticketId)),
    discardTicket: (ticketId) => engine.discard(ticketId),
    continueTicketConversation: (ticketId, text, dictated) => engine.continueConversation(ticketId, text, dictated),
    resetToPlan: async (ticketId) => {
      // Once PRs are open, reviewers can see the work, so it isn't Eregion's to take back.
      if (deps.prs?.forTicket(ticketId).length) throw new Error('This ticket has PRs, so it can no longer be reset to Plan')
      await engine.resetToPlan(ticketId)
    },
    startServices: async (ticketId) => {
      const ticket = tickets.get(ticketId)
      if (ticket.slot === null) throw new Error("This ticket doesn't have an environment")
      const project = projects.get(ticket.projectId)
      if (!workspaces.get(`ticket:${ticketId}`)) {
        await engine.ensureEnvironment(ticket)
        return
      }
      await workspaces.startServices(`ticket:${ticketId}`, project, { key: ticket.key, title: ticket.title, slot: ticket.slot, branch: ticket.branch ?? '' })
    },
    stopServices: (ticketId) => workspaces.stopServices(`ticket:${ticketId}`),
    updateFromBase: (ticketId) => engine.updateFromBase(ticketId),
    openInEditor: async (ticketId, repoName, options = {}) => {
      const ticket = tickets.get(ticketId)
      const project = projects.get(ticket.projectId)
      const repo = project.repos.find((item) => item.name === repoName)
      if (!repo) throw new Error(`No repo called ${repoName}`)
      const path = workspaces.get(`ticket:${ticketId}`)?.repos.find((item) => item.repoId === repo.id)?.path ?? (await workspaces.worktreePath(project, repo, ticket.key))
      const runner = engine.runner(project)
      const files = options.changed ? await filesToReview(runner, path, `origin/${ticketBase(ticket, repo)}`) : (options.files ?? [])
      const opened = await deps.editors.open(runner, path, files)
      return { opened, total: files.length }
    },
    getEditor: async () => deps.editors.choice(),
    setEditor: async (choice) => deps.editors.setChoice(choice),
    listEditors: () => deps.editors.list(deps.machineRunner()),
    getPipeline: async (projectId) => {
      const latest = pipelines.latest(projectId)
      return { version: latest.version, stages: latest.stages, olderVersions: pipelines.ticketsOnOlderVersions(projectId) }
    },
    savePipeline: async (projectId, stages) => {
      for (const stage of stages) {
        if (stage.crewId !== null) crew.get(stage.crewId)
      }
      return pipelines.save(projectId, stages).version
    },
    listPipelineVersions: async (projectId) => pipelines.versions(projectId),
    getPipelineVersion: async (projectId, version) => pipelines.get(projectId, version),
    restorePipelineVersion: async (projectId, version) => pipelines.restore(projectId, version).version,
    restorePipelineStage: async (projectId, version, stageId) => pipelines.restoreStage(projectId, version, stageId).version
  }
}

/** Keeps tickets stopped consistently when background work fails. */
export function backgroundErrorHandler(tickets: TicketStore, emit: (ticket: Ticket) => void, agents: AgentManager): (ticketId: number, error: Error) => void {
  return (ticketId, error) => {
    const ticket = tickets.get(ticketId)
    if (ticket.currentRunId !== null && agents.liveState(ticket.currentRunId)) return
    const updated = tickets.update(ticketId, { status: 'needs_you', stopReason: 'stuck', stopDetail: error.message, waitingFor: null })
    tickets.log(ticketId, 'error', error.message)
    emit(updated)
  }
}
