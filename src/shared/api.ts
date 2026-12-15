import type { WalkthroughView } from './walkthrough'
import type { GithubProjectConfig, LinearProjectConfig, Project, ProjectSummary, Repo, Service, Step, StepPhase, Variable } from './model'
import type { AgentEvent } from './agent'
import type { Environment } from './environment'
import type { CrewMember, RunView } from './runs'
import type { StageConfig } from './pipeline'
import type { PipelineVersionSummary } from './pipelineDiff'
import type { EvidenceFile } from './proof'
import type { DiffFileContents, RepoDiff, TicketDetail, TicketOutputs } from './ticketDetail'
import type { NavLocation, NavSettings, NavStatus, NavSymbol, NavTextMatch, NavWorkspaceSymbol } from './nav'
import type { InboxProject } from './inbox'
import type { AgentReview } from './agentReview'
import type { NewThread, PrCommentItem, RepoThreads, Review, ReviewEvent, ReviewRequest, ReviewSummary, StartReview } from './reviews'
import type { Ticket, TicketCard } from './tickets'
import type { AppInfo, ToolCheck } from './types'
import type { EditorChoice, EditorInfo, OpenedInEditor } from './editors'
import type { CostListing, CostPeriod, CostReport, UsageSummary } from './costs'
import type { AgentInfo, AgentTest, ModelOption } from './agents'
import type { AdapterId } from './agent'
import type { AgentConnector, CustomAgent } from './connectors'
import type { Connection, ConnectionInput, SourceStatus, TicketSourceConfig } from './sources'
import type { RuleFile } from './rules'
import type { McpServerInfo, McpServerSpec, SkillInfo } from './tooling'
import type { Chat, NewChat } from './forge'
import type { CrewStats } from './crew'
import type { CursorCostsStatus, GitHubAccount, GitHubSignIn, GitHubUser, ImportAssignees, LinearState, LinearStatus, LinearTeam, LinearUser, LinearViewer, PullRequest } from './integrations'
import type { CommitRules, CommitStyle } from './commits'
import type { BrowseRef, CheckoutStatus, CreatedTag, DeletedTags, GitCommit, GitCommitDetail, GitCompare, GitRefs, GitTagDetail, LogScope, NewTag, ReviewGitPlace, SwitchRequest, SwitchResult, TagCheck, TagFamily, TicketGitRepo } from './git'
import type { Palette } from './robot'
import type { QwenVoiceStatus } from './qwenVoice'

export interface RepoInput {
  name: string
  path: string
  runtime: string
  defaultBranch: string
  githubRepo?: string | null
  commitStyle?: CommitStyle
  commitTypes?: string[]
}

export type StepInput = Pick<Step, 'config' | 'options'>
export type ServiceInput = Pick<Service, 'name' | 'command' | 'readyCheck' | 'openUrl'>

export interface DetectedFact {
  label: string
  value: string
  source: string
}

export interface RepoDetection {
  path: string
  runtime: string
  name: string
  defaultBranch: string | null
  githubRepo: string | null
  facts: DetectedFact[]
  recipe: { variables: Variable[]; setup: StepInput[]; teardown: StepInput[]; services: ServiceInput[] }
  warnings: string[]
}

export interface RepoRecipe {
  repo: Repo
  setup: Step[]
  teardown: Step[]
  services: Service[]
}

export interface VariablePreview {
  sample: { key: string; title: string; slot: number; branch: string }
  values: Record<string, string>
  errors: Record<string, string>
}

export interface ProjectPatch {
  name?: string
  initials?: string
  color?: string
  variables?: Variable[]
  liveSlots?: number
  setupStep?: number
  setupInParallel?: boolean
  linear?: LinearProjectConfig
  github?: GithubProjectConfig
  source?: TicketSourceConfig
}

/** Everything the renderer can ask the main process to do. Each method is one IPC round trip. */
export interface EregionApi {
  appInfo(): Promise<AppInfo>
  checkTools(): Promise<ToolCheck[]>
  /** Whether Cursor runs' costs come from Cursor's Admin API. */
  getCursorCosts(): Promise<CursorCostsStatus>
  /** Checks and saves a Cursor Admin API key, then fills in costs. */
  saveCursorAdminKey(key: string): Promise<CursorCostsStatus>
  removeCursorAdminKey(): Promise<CursorCostsStatus>
  /** Fetches Cursor's usage now instead of waiting for the hourly check. */
  syncCursorCosts(): Promise<CursorCostsStatus>
  /** The GitHub accounts gh is signed in to on this machine. */
  listGitHubAccounts(): Promise<GitHubUser[]>
  /** Starts gh's browser sign-in for another account: enter the code it returns at the URL. */
  startGitHubSignIn(): Promise<GitHubSignIn>
  /** Resolves once the sign-in is approved in the browser, with the accounts gh now has. */
  finishGitHubSignIn(): Promise<GitHubUser[]>
  cancelGitHubSignIn(): Promise<void>
  signOutOfGitHub(login: string): Promise<GitHubUser[]>
  /** An account's name, organisations and the repos it can reach (gh's active account when none is given); null when gh isn't signed in. */
  getGitHubAccount(login?: string | null): Promise<GitHubAccount | null>

  listProjects(): Promise<ProjectSummary[]>
  getProject(id: number): Promise<Project>
  createProject(name: string): Promise<Project>
  updateProject(id: number, patch: ProjectPatch): Promise<Project>
  /**
   * Deletes a project: stops its runs, tears down its live environments (running their teardown steps), and
   * removes its tickets, chats, pipeline and Eregion's folder for it. Its repos and their branches stay.
   */
  deleteProject(id: number): Promise<void>
  exportProject(id: number): Promise<string | null>
  importProject(): Promise<Project | null>

  pickFolder(): Promise<string | null>
  detectRepo(hostPath: string): Promise<RepoDetection>
  suggestRecipe(repoId: number): Promise<RepoDetection>
  addRepo(projectId: number, input: RepoInput): Promise<Repo>
  updateRepo(id: number, patch: Partial<RepoInput>): Promise<Repo>
  /**
   * Points a repo at another folder (a fresh clone, or the repo moved on disk), keeping its name, setup and
   * teardown steps, services and settings. Not while any of the project's tickets has an environment.
   */
  moveRepo(repoId: number, hostPath: string): Promise<Repo>
  /** How a repo's commit messages and PR titles are written, worked out from its setting and commitlint config. */
  getCommitRules(repoId: number): Promise<CommitRules>
  removeRepo(id: number): Promise<void>
  reorderRepos(projectId: number, repoIds: number[]): Promise<Repo[]>

  getRecipe(projectId: number): Promise<RepoRecipe[]>
  saveSteps(repoId: number, phase: StepPhase, steps: StepInput[]): Promise<Step[]>
  saveServices(repoId: number, services: ServiceInput[]): Promise<Service[]>
  previewVariables(projectId: number, variables?: Variable[]): Promise<VariablePreview>

  startTestRun(projectId: number): Promise<Environment>
  /** Stops the test run's setup while it runs: the running step is killed and the services don't start. */
  stopTestRun(projectId: number): Promise<Environment | null>
  tearDownTestRun(projectId: number): Promise<Environment | null>
  getEnvironment(key: string): Promise<Environment | null>
  finishSetup(projectId: number): Promise<Project>

  listTickets(projectId: number): Promise<TicketCard[]>
  getTicket(ticketId: number): Promise<TicketDetail>
  getTicketOutputs(ticketId: number): Promise<TicketOutputs>
  getTicketDiff(ticketId: number): Promise<RepoDiff[]>
  /** A repo's branches, origin's branches and tags with their families, read from its checkout. Nothing is fetched. */
  getGitRefs(repoId: number): Promise<GitRefs>
  /** The project's tag families and their colours, the same in every repo. */
  listTagFamilies(projectId: number): Promise<TagFamily[]>
  /** Changes a family's colour for the whole project. */
  setTagFamilyColour(projectId: number, family: string, colour: Palette): Promise<void>
  /** The family a repo's "since" lines use; null goes back to the one with the most tags. */
  setReleaseFamily(repoId: number, family: string | null): Promise<void>
  /** A page of a repo's commits, newest first. */
  getGitLog(repoId: number, scope: LogScope, skip: number, limit: number): Promise<GitCommit[]>
  /** A commit's message, files and where it sits against each tag family. */
  getGitCommit(repoId: number, sha: string): Promise<GitCommitDetail>
  getGitTag(repoId: number, name: string): Promise<GitTagDetail>
  /** The diff for a commit or compare subject (`commit:<repo>:<sha>`, `compare:<repo>:<from>..<to>`). */
  getGitDiff(subject: string): Promise<RepoDiff[]>
  /** The commits, pull requests and tickets between two branches, tags or commits. */
  getGitCompare(repoId: number, from: string, to: string): Promise<GitCompare>
  /** A branch, tag or commit (null: your checkout's commit) resolved for the Files screen, with whether code navigation works there. */
  getBrowseRef(repoId: number, ref: string | null): Promise<BrowseRef>
  /** Your checkout: its branch, against its upstream, and what's changed. */
  getCheckoutStatus(repoId: number): Promise<CheckoutStatus>
  /** Switches your checkout's branch; with `stash`, changed files are stashed first. */
  switchBranch(repoId: number, request: SwitchRequest, stash: boolean): Promise<SwitchResult>
  /** Fetches origin's branches and tags. */
  fetchRepo(repoId: number): Promise<void>
  /** Fast-forwards your checkout's branch to its upstream. */
  pullRepo(repoId: number): Promise<string>
  /** What tagging this commit with this name means: name problems, previous tag, order, workflows it starts. */
  checkTag(repoId: number, sha: string, name: string): Promise<TagCheck>
  /** Makes an annotated tag, and pushes it (and makes a GitHub release) if asked. */
  createTag(repoId: number, tag: NewTag): Promise<CreatedTag>
  /** Pushes a tag that's only here. */
  pushTag(repoId: number, name: string): Promise<void>
  /** The tags origin has; null when the repo has no origin. */
  getOriginTags(repoId: number): Promise<string[] | null>
  /** Deletes tags here, and with `fromOrigin` on origin (GitHub) too, origin first. */
  deleteTags(repoId: number, names: string[], fromOrigin: boolean): Promise<DeletedTags>
  /** Where a ticket's branch sits in each repo it changes: branch point, last release, commits on each side. */
  getTicketGit(ticketId: number): Promise<TicketGitRepo[]>
  /** How far a review's PR is past the repo's last release; null when there's no release family. */
  getReviewGitPlace(reviewId: number): Promise<ReviewGitPlace | null>
  /** Open PRs on the project's repos where your review is requested. */
  listReviewRequests(projectId: number): Promise<ReviewRequest[]>
  /** The project's reviews, each checked on GitHub (or origin) for new commits and comments. */
  listReviews(projectId: number): Promise<ReviewSummary[]>
  /** Starts reviewing a PR (from its link) or a branch: fetches it into a detached worktree. An open review of it is returned as it is. */
  startReview(projectId: number, start: StartReview): Promise<Review>
  getReview(reviewId: number): Promise<Review>
  getReviewDiff(reviewId: number): Promise<RepoDiff[]>
  /** Checks GitHub (or origin) for new commits and the PR's state, without changing the worktree. */
  refreshReview(reviewId: number): Promise<ReviewSummary>
  /** Moves the review's worktree to the latest commits. */
  pullReview(reviewId: number): Promise<Review>
  /** Deletes the review's worktree; the PR itself isn't touched. */
  removeReview(reviewId: number): Promise<void>
  /** Has a crew member (the first Reviewer when null) review the PR; its findings become drafts in your pending review. */
  startAgentReview(reviewId: number, crewId: number | null): Promise<AgentReview>
  /** The review's latest agent review, with its steps and findings; null when it hasn't had one. */
  getAgentReview(reviewId: number): Promise<AgentReview | null>
  /** A ticket's or a review's latest walkthrough (Interactive review), or null. */
  getWalkthrough(subject: { ticketId: number } | { reviewId: number }): Promise<WalkthroughView | null>
  /** Starts a walkthrough of a colleague's PR or branch, with the crew member picked (the first Reviewer if none). An open one is returned as it is. */
  startReviewWalkthrough(reviewId: number, crewId: number | null): Promise<WalkthroughView>
  /** Something you said or typed to the guide; `where` says which stop and line you're at. */
  sayToGuide(walkthroughId: number, text: string, dictated: boolean, where: string): Promise<void>
  /** You moved to a stop: the one you left counts as heard, and the next stops are written if they aren't. */
  moveWalkthrough(walkthroughId: number, stopId: string): Promise<void>
  cancelWalkthroughChange(walkthroughId: number, changeId: string): Promise<void>
  approveWalkthroughChange(walkthroughId: number, changeId: string): Promise<void>
  /** Takes a change out of the scratch branch, so later changes are made without it. */
  rejectWalkthroughChange(walkthroughId: number, changeId: string): Promise<void>
  retryWalkthroughChange(walkthroughId: number, changeId: string, note: string): Promise<void>
  dropWalkthroughChange(walkthroughId: number, changeId: string): Promise<void>
  /** Commits each approved change and moves the ticket on (or pushes a CI fix); `dropFix` throws a CI fix away instead. */
  finishWalkthrough(walkthroughId: number, options: { dropFix?: boolean }): Promise<void>
  /** A walkthrough's diff: its range (`walkthrough:<id>`) or one change's (`walkthrough:<id>:<change>`). */
  getWalkthroughDiff(subject: string): Promise<RepoDiff[]>
  /** The GitHub PR threads of a diff (`ticket:<id>` or `review:<id>`), one entry per repo with a PR. With `markSeen`, comments after now won't count as new next time. */
  getThreads(subject: string, markSeen: boolean): Promise<RepoThreads[]>
  /** Adds a comment to your pending review: a draft only you see until you submit. */
  addReviewThread(subject: string, repo: string, thread: NewThread): Promise<void>
  /** Replies to a thread: a draft when you have a pending review, otherwise posted straight away. */
  replyToThread(subject: string, repo: string, threadId: string, body: string): Promise<void>
  editReviewComment(subject: string, repo: string, commentId: string, body: string): Promise<void>
  deleteReviewComment(subject: string, repo: string, commentId: string): Promise<void>
  resolveThread(subject: string, repo: string, threadId: string, resolved: boolean): Promise<void>
  /** Submits your pending review with a summary as Comment, Approve or Request changes. */
  submitReview(subject: string, repo: string, event: ReviewEvent, body: string): Promise<void>
  /** A comment on the PR's conversation, posted straight away. */
  addPrComment(subject: string, repo: string, body: string): Promise<void>
  /** Asks GitHub about a ticket's open PRs now (merge state included), and replies on comments Build has dealt with. */
  refreshPrs(ticketId: number): Promise<void>
  /** Sends the ticket back to Build to resolve its PRs' merge conflicts with their base. */
  resolveConflicts(ticketId: number): Promise<void>
  /** The ticket's PRs' open inline review comments (unresolved threads), for the picker. */
  listPrComments(ticketId: number): Promise<PrCommentItem[]>
  /** Sends the ticket back to Build to act on the chosen PR comments, with your note on top. */
  sendBackWithComments(ticketId: number, picks: { kind: 'thread'; id: string; repo: string }[], note: string): Promise<void>
  /** Clears a Home row GitHub doesn't track (an approval you've seen). */
  dismissInboxItem(key: string): Promise<void>
  /** Home: what's waiting on you, per project. */
  getInbox(): Promise<InboxProject[]>
  /** A repo's code navigation settings: on or off, which language server, and what runs before indexing. */
  getNavSettings(repoId: number): Promise<NavSettings>
  saveNavSettings(repoId: number, settings: Partial<NavSettings>): Promise<NavSettings>
  /** The language server's state for a diff's repo, without starting it. */
  navStatus(subject: string, repo: string): Promise<NavStatus>
  /** Starts the repo's language server for the diff's worktree if it isn't running. */
  navStart(subject: string, repo: string): Promise<NavStatus>
  /** Installs the repo's language server in its runtime (npm, or Phpactor's phar). Only on your click. */
  navInstall(subject: string, repo: string): Promise<void>
  /** Where the symbol at a position is defined. Lines and columns count from 1, as Monaco's do. */
  navDefinition(subject: string, repo: string, path: string, line: number, column: number): Promise<NavLocation[]>
  navReferences(subject: string, repo: string, path: string, line: number, column: number): Promise<NavLocation[]>
  /** The type and docblock at a position, as Markdown. */
  navHover(subject: string, repo: string, path: string, line: number, column: number): Promise<string | null>
  navDocumentSymbols(subject: string, repo: string, path: string): Promise<NavSymbol[]>
  navWorkspaceSymbols(subject: string, repo: string, query: string): Promise<NavWorkspaceSymbol[]>
  /** Every tracked file in the diff's worktree, for Go to file. */
  navFiles(subject: string, repo: string): Promise<string[]>
  /** A file in the worktree (or in the main checkout's vendor, when the server reads that), for the file view. */
  navReadFile(subject: string, repo: string, path: string): Promise<{ text: string; language: string }>
  /**
   * Where a name appears in the worktree's tracked files (vendor left out): the fallback when no server can answer.
   * `definition` finds only where it's declared (function, class, const and the like).
   */
  navTextSearch(subject: string, repo: string, word: string, mode?: 'word' | 'definition'): Promise<NavTextMatch[]>
  /** Both sides of one changed file: at the merge base (under `oldPath` for a rename) and on the branch. */
  getDiffFile(subject: string, repo: string, path: string, oldPath: string | null): Promise<DiffFileContents>
  /** Marks a file viewed as it is at `blob`, or clears the mark. */
  setDiffViewed(subject: string, repo: string, path: string, blob: string, viewed: boolean): Promise<void>
  createTicket(projectId: number, title: string, description: string): Promise<Ticket>
  startTicket(ticketId: number): Promise<void>
  approvePlan(ticketId: number): Promise<void>
  /**
   * Saves your answers to the planner's question cards (questions.json). Once no card is left open the planner
   * gets them together in one message.
   */
  answerQuestions(ticketId: number, answers: { id: string; options: string[]; text: string | null }[]): Promise<void>
  /**
   * Closes a ticket in Plan as no change needed: the planner's findings go to the tracker and the ticket is Done,
   * with nothing built. `pick` is the option chosen on a question card that ends the ticket this way.
   */
  closeNoChange(ticketId: number, pick?: { questionId: string; optionId: string }): Promise<void>
  /**
   * Splits a ticket in Plan into the sub-issues the planner proposed (slices.json): each is created in Linear under
   * this issue, assigned to you, with its part of the plan, and imported. The ticket is then Done as split.
   */
  splitPlan(ticketId: number): Promise<void>
  /** One piece of a ticket's proof (a saved response, a video or a screenshot), by its path under the outputs folder. */
  getProofFile(ticketId: number, path: string): Promise<EvidenceFile>
  approveReview(ticketId: number): Promise<void>
  approveStage(ticketId: number): Promise<void>
  sendBack(ticketId: number, note: string): Promise<void>
  backToPlan(ticketId: number, note: string): Promise<void>
  retryTicket(ticketId: number, note?: string): Promise<void>
  allowOneMoreLoop(ticketId: number): Promise<void>
  releaseSlot(ticketId: number): Promise<void>
  stopTicketRun(ticketId: number): Promise<void>
  /** Pauses the running stage, keeping its conversation; Resume carries on where it was. */
  pauseTicket(ticketId: number): Promise<void>
  resumeTicket(ticketId: number): Promise<void>
  discardTicket(ticketId: number): Promise<void>
  /**
   * Back to Plan as if the plan had just been written: the runs since (still counted in Costs), their log,
   * outputs, environment and branch go, and the plan waits for your approval. Not once PRs are open.
   */
  resetToPlan(ticketId: number): Promise<void>
  /**
   * Carries on the ticket's latest conversation once its run has ended: the stage picks up again in Plan and the
   * stages that run from their fields; elsewhere it's a read-only talk with whoever ran it.
   */
  continueTicketConversation(ticketId: number, text: string, dictated: boolean): Promise<void>
  startServices(ticketId: number): Promise<void>
  stopServices(ticketId: number): Promise<void>
  /**
   * Opens a repo's worktree for the ticket in the editor chosen in Settings › Editor, with files in it: the
   * ones given (paths in the repo), or with `changed` every file the ticket added or changed there.
   */
  openInEditor(ticketId: number, repoName: string, options?: { files?: string[]; changed?: boolean }): Promise<OpenedInEditor>
  getEditor(): Promise<EditorChoice>
  setEditor(choice: EditorChoice): Promise<EditorChoice>
  /** The editors Eregion knows, and which are on this machine. */
  listEditors(): Promise<EditorInfo[]>
  /** Merges the latest base branch into the ticket's worktrees and sets the environment up again. */
  updateFromBase(ticketId: number): Promise<void>

  getPipeline(projectId: number): Promise<{ version: number; stages: StageConfig[]; olderVersions: { version: number; tickets: number }[] }>
  savePipeline(projectId: number, stages: StageConfig[]): Promise<number>
  listPipelineVersions(projectId: number): Promise<PipelineVersionSummary[]>
  getPipelineVersion(projectId: number, version: number): Promise<{ version: number; stages: StageConfig[]; createdAt: string }>
  /** Saves an older version as the newest one; returns the new version number. */
  restorePipelineVersion(projectId: number, version: number): Promise<number>
  /** Brings back one stage's settings from an older version, saved as a new version. */
  restorePipelineStage(projectId: number, version: number, stageId: string): Promise<number>

  getSetting<T>(key: string, fallback: T): Promise<T>
  setSetting(key: string, value: unknown): Promise<void>

  listCrew(): Promise<CrewMember[]>
  crewStats(): Promise<CrewStats[]>
  createCrew(member: Omit<CrewMember, 'id'>): Promise<CrewMember>
  updateCrew(id: number, patch: Partial<Omit<CrewMember, 'id'>>): Promise<CrewMember>
  deleteCrew(id: number): Promise<void>
  getRun(runId: number): Promise<RunView>
  sendToRun(runId: number, text: string, delivery: 'now' | 'queue', dictated: boolean): Promise<'delivered' | 'queued'>
  stopRun(runId: number): Promise<void>

  openExternal(url: string): Promise<void>

  getLinearStatus(): Promise<LinearStatus>
  setLinearClientId(clientId: string): Promise<LinearStatus>
  /** Opens Linear's consent page and resolves once you've approved it in the browser. */
  signInToLinear(clientSecret?: string): Promise<LinearViewer>
  cancelLinearSignIn(): Promise<void>
  useLinearApiKey(key: string): Promise<LinearViewer>
  signOutOfLinear(): Promise<void>
  /** The teams in the main Linear account, or in a Linear connection's workspace. */
  listLinearTeams(connectionId?: string | null): Promise<LinearTeam[]>
  listLinearStates(teamId: string, connectionId?: string | null): Promise<LinearState[]>
  listLinearUsers(connectionId?: string | null): Promise<LinearUser[]>
  setLinearImportAssignees(value: ImportAssignees): Promise<LinearStatus>
  syncLinear(): Promise<LinearStatus>
  /** Where the project's tickets come from, and how its sync is doing. */
  getSourceStatus(projectId: number): Promise<SourceStatus>
  /** Syncs every project's tickets now. */
  syncTickets(): Promise<void>
  /** Brings one issue in from the project's tracker by its key (WM-12, GH-12, #12...). */
  importIssue(projectId: number, key: string): Promise<Ticket>
  /** Pulls a ticket's issue again from its tracker. */
  pullTicket(ticketId: number): Promise<Ticket>

  getCosts(projectId: number, period: CostPeriod, listing?: CostListing): Promise<CostReport>
  /** Today's and this month's spend and tokens, for the sidebar. */
  getUsage(projectId: number): Promise<UsageSummary>

  listAgents(): Promise<AgentInfo[]>
  /** Sends a tiny prompt with the cheapest model in every runtime where the CLI is installed. */
  /** Your Jira and GitLab connections (Settings › Accounts), without their tokens. */
  listConnections(): Promise<Connection[]>
  /** Adds or edits a connection, then checks who it signs in as. */
  saveConnection(input: ConnectionInput): Promise<Connection>
  removeConnection(id: string): Promise<void>
  testConnection(id: string): Promise<Connection>
  /** The statuses a Jira project's issues can be in, for choosing one per stage. */
  listJiraStatuses(connectionId: string, projectKey: string): Promise<string[]>
  /** Every agent Eregion can run, built-in and yours, without checking what's installed (quick). */
  listConnectors(): Promise<AgentConnector[]>
  /** Adds or replaces an agent you set up with a command template. */
  saveCustomAgent(agent: CustomAgent): Promise<AgentConnector>
  removeCustomAgent(id: string): Promise<void>
  testAgent(adapter: AdapterId): Promise<AgentTest[]>
  listModels(adapter: AdapterId): Promise<ModelOption[]>
  addModel(adapter: AdapterId, id: string): Promise<void>
  removeModel(adapter: AdapterId, id: string): Promise<void>

  listRules(): Promise<RuleFile[]>
  /** Saves Eregion, project or machine rules in place. */
  saveRule(id: string, content: string): Promise<void>
  /** Opens a pull request with a repo rule file's new content; returns its URL. */
  proposeRuleChange(id: string, content: string, syncAgents: boolean): Promise<string>

  listSkills(): Promise<{ skills: SkillInfo[]; defaultForNew: 'on' | 'off' }>
  setSkillAllowed(name: string, allowed: boolean): Promise<void>
  setSkillDefault(value: 'on' | 'off'): Promise<void>
  /** Clears the New flag from every skill found so far. */
  markSkillsSeen(names: string[]): Promise<void>
  listMcpServers(): Promise<McpServerInfo[]>
  setMcpServerAllowed(key: string, allowed: boolean): Promise<void>
  addMcpServer(name: string, spec: McpServerSpec): Promise<void>
  removeMcpServer(name: string): Promise<void>

  listChats(projectId: number): Promise<Chat[]>
  createChat(projectId: number, chat: NewChat): Promise<Chat>
  updateChat(chatId: number, patch: { title?: string; repoIds?: number[] }): Promise<Chat>
  deleteChat(chatId: number): Promise<void>
  /** Deletes several chats at once (stopping any still running); returns how many were deleted. */
  deleteChats(chatIds: number[]): Promise<number>
  /** Sends to the chat's live session, or starts (or resumes) one. */
  sendToChat(chatId: number, text: string, dictated: boolean): Promise<{ runId: number }>

  /** Talk mode is on in a conversation: messages you speak go with a note asking for a spoken answer. */
  setTalking(on: boolean): Promise<void>
  /** The Qwen voice (Settings › Voice): whether it's installed, and running. */
  getQwenVoice(): Promise<QwenVoiceStatus>
  /** Starts installing it; its status events report each step. */
  installQwenVoice(): Promise<void>
  /** Deletes the install (or stops one part way). */
  removeQwenVoice(): Promise<void>
  /** Loads the model, so the first reply doesn't wait for it. */
  warmQwenVoice(): Promise<void>
  /** Says a sentence; its audio arrives on the voice channel under the same id. */
  speakQwen(id: number, text: string, voice: string, language: string): Promise<void>
  /** Drops every sentence up to this id, including the one being said. */
  clearQwen(id: number): Promise<void>
  /**
   * A Forge chat about the ticket's work, with the crew member of the run you're looking at (or of the ticket's
   * stage). It reads the ticket's code, outputs and PRs, and changes nothing.
   */
  sendTicketToForge(ticketId: number, runId: number | null): Promise<Chat>

  getTicketPrs(ticketId: number): Promise<PullRequest[]>
  markPrsReady(ticketId: number): Promise<void>
  updatePrDescription(ticketId: number, repo: string, markdown: string): Promise<void>
  setAutofix(ticketId: number, on: boolean): Promise<void>
  /** Checks CI now; on a ticket that stopped with CI needs you, carries on watching first. */
  checkCiNow(ticketId: number): Promise<void>
  /** Finishes a ticket in Watch CI now: frees its environment and slot, and moves it to done in the tracker. PRs are left as they are. */
  completeTicket(ticketId: number): Promise<void>
  /** Carries on watching CI after it stopped with CI needs you. */
  watchCiAgain(ticketId: number): Promise<void>
  /** Ignores a check for the ticket, or counts it again. */
  ignoreCheck(ticketId: number, check: string, ignore: boolean): Promise<void>
  /** Starts a CI fix attempt now on the first failing check, with your note as instructions. */
  fixCiNow(ticketId: number, note: string): Promise<void>
}

/** The method names, so the preload script can expose each one explicitly. */
export const API_METHODS = [
  'appInfo',
  'checkTools',
  'getCursorCosts',
  'saveCursorAdminKey',
  'removeCursorAdminKey',
  'syncCursorCosts',
  'listGitHubAccounts',
  'startGitHubSignIn',
  'finishGitHubSignIn',
  'cancelGitHubSignIn',
  'signOutOfGitHub',
  'getGitHubAccount',
  'listProjects',
  'getProject',
  'createProject',
  'updateProject',
  'deleteProject',
  'exportProject',
  'importProject',
  'pickFolder',
  'detectRepo',
  'suggestRecipe',
  'addRepo',
  'updateRepo',
  'moveRepo',
  'getCommitRules',
  'removeRepo',
  'reorderRepos',
  'getRecipe',
  'saveSteps',
  'saveServices',
  'previewVariables',
  'startTestRun',
  'stopTestRun',
  'tearDownTestRun',
  'getEnvironment',
  'finishSetup',
  'listTickets',
  'getTicket',
  'getTicketOutputs',
  'getTicketDiff',
  'getDiffFile',
  'setDiffViewed',
  'refreshPrs',
  'resolveConflicts',
  'listPrComments',
  'sendBackWithComments',
  'dismissInboxItem',
  'getInbox',
  'getNavSettings',
  'saveNavSettings',
  'navStatus',
  'navStart',
  'navInstall',
  'navDefinition',
  'navReferences',
  'navHover',
  'navDocumentSymbols',
  'navWorkspaceSymbols',
  'navFiles',
  'navReadFile',
  'navTextSearch',
  'getGitRefs',
  'getBrowseRef',
  'listTagFamilies',
  'setTagFamilyColour',
  'setReleaseFamily',
  'getGitLog',
  'getGitCommit',
  'getGitTag',
  'getGitDiff',
  'getGitCompare',
  'getCheckoutStatus',
  'switchBranch',
  'fetchRepo',
  'pullRepo',
  'checkTag',
  'createTag',
  'pushTag',
  'getOriginTags',
  'deleteTags',
  'getTicketGit',
  'getReviewGitPlace',
  'listReviewRequests',
  'listReviews',
  'startReview',
  'getReview',
  'getReviewDiff',
  'refreshReview',
  'pullReview',
  'removeReview',
  'startAgentReview',
  'getAgentReview',
  'getWalkthrough',
  'startReviewWalkthrough',
  'sayToGuide',
  'moveWalkthrough',
  'cancelWalkthroughChange',
  'approveWalkthroughChange',
  'rejectWalkthroughChange',
  'retryWalkthroughChange',
  'dropWalkthroughChange',
  'finishWalkthrough',
  'getWalkthroughDiff',
  'getThreads',
  'addReviewThread',
  'replyToThread',
  'editReviewComment',
  'deleteReviewComment',
  'resolveThread',
  'submitReview',
  'addPrComment',
  'createTicket',
  'startTicket',
  'approvePlan',
  'answerQuestions',
  'closeNoChange',
  'splitPlan',
  'getProofFile',
  'approveReview',
  'approveStage',
  'sendBack',
  'backToPlan',
  'retryTicket',
  'allowOneMoreLoop',
  'releaseSlot',
  'stopTicketRun',
  'pauseTicket',
  'resumeTicket',
  'discardTicket',
  'resetToPlan',
  'continueTicketConversation',
  'startServices',
  'stopServices',
  'openInEditor',
  'getEditor',
  'setEditor',
  'listEditors',
  'updateFromBase',
  'getPipeline',
  'savePipeline',
  'listPipelineVersions',
  'getPipelineVersion',
  'restorePipelineVersion',
  'restorePipelineStage',
  'getSetting',
  'setSetting',
  'listCrew',
  'crewStats',
  'createCrew',
  'updateCrew',
  'deleteCrew',
  'getRun',
  'sendToRun',
  'stopRun',
  'openExternal',
  'getLinearStatus',
  'setLinearClientId',
  'signInToLinear',
  'cancelLinearSignIn',
  'useLinearApiKey',
  'signOutOfLinear',
  'listLinearTeams',
  'listLinearStates',
  'listLinearUsers',
  'setLinearImportAssignees',
  'syncLinear',
  'getSourceStatus',
  'syncTickets',
  'importIssue',
  'pullTicket',
  'getCosts',
  'getUsage',
  'listAgents',
  'listConnections',
  'saveConnection',
  'removeConnection',
  'testConnection',
  'listJiraStatuses',
  'listConnectors',
  'saveCustomAgent',
  'removeCustomAgent',
  'testAgent',
  'listModels',
  'addModel',
  'removeModel',
  'listRules',
  'saveRule',
  'proposeRuleChange',
  'listSkills',
  'setSkillAllowed',
  'setSkillDefault',
  'markSkillsSeen',
  'listMcpServers',
  'setMcpServerAllowed',
  'addMcpServer',
  'removeMcpServer',
  'listChats',
  'createChat',
  'updateChat',
  'deleteChat',
  'deleteChats',
  'sendToChat',
  'setTalking',
  'getQwenVoice',
  'installQwenVoice',
  'removeQwenVoice',
  'warmQwenVoice',
  'speakQwen',
  'clearQwen',
  'sendTicketToForge',
  'getTicketPrs',
  'markPrsReady',
  'updatePrDescription',
  'setAutofix',
  'checkCiNow',
  'completeTicket',
  'watchCiAgain',
  'ignoreCheck',
  'fixCiNow'
] as const satisfies readonly (keyof EregionApi)[]

/** Pushed from the main process when something changes that screens should refresh for. */
export type EregionEvent = { type: 'projects-changed' } | { type: 'project-changed'; projectId: number } | { type: 'environment'; environment: Environment }
  | { type: 'run-event'; runId: number; event: AgentEvent }
  /** A piece of a reply as the agent writes it (Claude Code), for reading it aloud as it comes. `start` begins a new reply. */
  | { type: 'run-delta'; runId: number; text: string; start: boolean }
  | { type: 'run-state'; runId: number; state: RunView['state']; queued: number }
  | { type: 'crew-changed' }
  | { type: 'ticket-changed'; ticketId: number; projectId: number }
  | { type: 'linear-changed' }
  | { type: 'github-changed' }
  | { type: 'forge-changed'; projectId: number }
  | { type: 'reviews-changed'; projectId: number }
  | { type: 'agent-review-changed'; projectId: number; reviewId: number }
  | { type: 'walkthrough-changed'; walkthroughId: number; ticketId: number | null; reviewId: number | null; projectId: number }
  | { type: 'nav-changed' }
  | { type: 'inbox-changed' }
  | { type: 'git-changed'; repoId: number; projectId: number }
  | { type: 'notice'; title: string; body: string }
  | { type: 'qwen-voice'; status: QwenVoiceStatus }

export interface EregionBridge extends EregionApi {
  onEvent(listener: (event: EregionEvent) => void): () => void
}

/** The frameless window's own buttons, from the preload script (absent in the web preview). */
export interface WindowControls {
  minimize(): Promise<boolean>
  toggleMaximize(): Promise<boolean>
  close(): Promise<boolean>
  isMaximized(): Promise<boolean>
  onMaximizedChange(listener: (maximized: boolean) => void): () => void
}
