import type { EregionApi } from '@shared/api'
import { ticketBase } from '@shared/subIssues'
import { browseSubject, parseGitSubject, type BrowseRef, type ComparePr, type GitCompare, type GitRefs, type RepoFamily, type TicketGitCommit, type TicketGitRepo } from '@shared/git'
import type { Project, Repo } from '@shared/model'
import { defaultReleaseFamily, type SeenFamily } from '@shared/tags'
import { getSetting, setSetting, type Db } from '../db'
import type { DiffTarget } from '../diffs'
import { readRepoDiff } from '../diffs'
import type { PrStore } from '../pipeline/prs'
import type { TicketStore } from '../pipeline/stores'
import type { ProjectStore } from '../projects/store'
import type { ReviewStore } from '../reviews/store'
import type { Runner, RunnerFor } from '../runner/types'
import type { Workspaces } from '../workspace/workspaces'
import { gitIn } from '../workspace/git'
import { fetchOrigin, pullFastForward, readCheckout, switchBranch } from './checkout'
import { countCommits, EMPTY_TREE, hasOrigin, logRange, readCommit, readLog, readTag, resolveCommit, tagPlaces } from './log'
import { readRefs } from './refs'
import { checkTag, createTag, deleteTags, originTagNames, pushTag } from './tagging'
import { TagFamilyStore } from './tagFamilies'

export type GitApi = Pick<
  EregionApi,
  | 'getGitRefs'
  | 'listTagFamilies'
  | 'setTagFamilyColour'
  | 'setReleaseFamily'
  | 'getGitLog'
  | 'getGitCommit'
  | 'getGitTag'
  | 'getGitDiff'
  | 'getGitCompare'
  | 'getCheckoutStatus'
  | 'switchBranch'
  | 'fetchRepo'
  | 'pullRepo'
  | 'checkTag'
  | 'createTag'
  | 'pushTag'
  | 'getOriginTags'
  | 'deleteTags'
  | 'getTicketGit'
  | 'getReviewGitPlace'
  | 'getBrowseRef'
>

export interface GitDeps {
  db: Db
  projects: ProjectStore
  tickets: TicketStore
  prs?: PrStore
  reviews?: ReviewStore
  workspaces?: Workspaces
  runnerFor: RunnerFor
  /** A repo's branches, tags or checkout changed. */
  changed?: (repoId: number, projectId: number) => void
}

interface Place {
  project: Project
  repo: Repo
  runner: Runner
  path: string
}

function place(deps: Pick<GitDeps, 'projects' | 'runnerFor'>, repoId: number): Place {
  const repo = deps.projects.repo(repoId)
  const project = deps.projects.get(repo.projectId)
  return { project, repo, runner: deps.runnerFor(repo.runtime, project), path: repo.path }
}

/**
 * Diff targets for a commit (`commit:<repo>:<sha>`, against its first parent), a compare
 * (`compare:<repo>:<from>..<to>`) or the Files screen (`browse:<repo>:<sha>`). All read from the repo's own
 * checkout without touching it. A commit or compare can't be followed through a language server, since no worktree
 * holds those files; a browse can, when the checkout is on that commit.
 */
export function gitDiffTargets(deps: Pick<GitDeps, 'projects' | 'runnerFor'>): (subject: string) => Promise<DiffTarget[]> {
  return async (subject) => {
    const parsed = parseGitSubject(subject)
    if (!parsed) throw new Error(`Unknown diff subject "${subject}"`)
    const { repo, runner, path } = place(deps, parsed.repoId)
    if (parsed.kind === 'browse') {
      const head = (await runner.exec(['git', 'rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: path })).stdout.trim()
      return [{ repo: repo.name, repoId: repo.id, mainPath: repo.path, runner, path, base: parsed.sha, head: parsed.sha, branch: null, navigable: head === parsed.sha, at: parsed.sha }]
    }
    // Short shas and the names as given, since the file tree shows them as "base … branch".
    if (parsed.kind === 'commit') {
      const head = await resolveCommit(runner, path, parsed.sha)
      const parent = (await gitIn(runner, path, ['rev-list', '--parents', '-n', '1', head])).split(' ')[1]
      return [{ repo: repo.name, repoId: repo.id, mainPath: repo.path, runner, path, base: parent ? parent.slice(0, 12) : EMPTY_TREE, head: head.slice(0, 12), branch: head.slice(0, 7), navigable: false }]
    }
    await Promise.all([resolveCommit(runner, path, parsed.from), resolveCommit(runner, path, parsed.to)])
    return [{ repo: repo.name, repoId: repo.id, mainPath: repo.path, runner, path, base: parsed.from, head: parsed.to, branch: parsed.to, navigable: false }]
  }
}

/** "(build pass 2)" or "(ci attempt 1)" at the end of Eregion's commit subjects, as the stage that made it. */
export function stageOf(subject: string): string | null {
  const build = subject.match(/\(build pass (\d+)\)\s*$/i)
  if (build) return `Build pass ${build[1]}`
  const ci = subject.match(/\(ci attempt (\d+)\)\s*$/i)
  if (ci) return `CI fix ${ci[1]}`
  return null
}

/** PR numbers in merge and squash subjects: "Merge pull request #12 from …", "Add invoices (#12)". */
export function prNumbers(subjects: string[]): number[] {
  const numbers = new Set<number>()
  for (const subject of subjects) {
    const merge = subject.match(/^Merge pull request #(\d+)\b/)
    const squash = subject.match(/\(#(\d+)\)\s*$/)
    if (merge) numbers.add(Number(merge[1]))
    else if (squash) numbers.add(Number(squash[1]))
  }
  return [...numbers].sort((a, b) => b - a)
}

/** What a PR's commit says about it, for when GitHub can't be asked: the squash subject, or the merged branch. */
export function prFallbackTitles(subjects: string[]): Map<number, string> {
  const titles = new Map<number, string>()
  for (const subject of subjects) {
    const merge = subject.match(/^Merge pull request #(\d+) from (\S+)/)
    const squash = subject.match(/^(.*?)\s*\(#(\d+)\)\s*$/)
    if (merge && !titles.has(Number(merge[1]))) titles.set(Number(merge[1]), `Merged from ${merge[2]}`)
    else if (squash && !titles.has(Number(squash[2]))) titles.set(Number(squash[2]), squash[1])
  }
  return titles
}

/** Ticket-key-shaped words (PP-123, or pp-123 in a branch name), upper-cased. */
export function keysIn(text: string): string[] {
  return [...text.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{0,9}-\d+)(?![0-9])/g)].map((match) => match[1].toUpperCase())
}

/** Titles, authors and links of PRs, in one GitHub GraphQL call through gh. */
export async function prTitles(runner: Runner, path: string, githubRepo: string, numbers: number[]): Promise<Map<number, { title: string; author: string | null; url: string }>> {
  const [owner, name] = githubRepo.split('/')
  const fields = numbers.map((number) => `p${number}: pullRequest(number: ${number}) { title url author { login } }`).join(' ')
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`
  const result = await runner.exec(['gh', 'api', 'graphql', '-f', `query=${query}`, '-F', `owner=${owner}`, '-F', `name=${name}`], { cwd: path, timeoutMs: 60_000 })
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || 'gh failed')
  const data = JSON.parse(result.stdout) as { data?: { repository?: Record<string, { title: string; url: string; author: { login: string } | null } | null> } }
  const found = new Map<number, { title: string; author: string | null; url: string }>()
  for (const [key, pr] of Object.entries(data.data?.repository ?? {})) {
    if (pr) found.set(Number(key.slice(1)), { title: pr.title, author: pr.author?.login ?? null, url: pr.url })
  }
  return found
}

const RECENT_LIMIT = 5

/** The Git screen's reads and actions (plan 6). Every command goes through the repo's own runner. */
export function createGitApi(deps: GitDeps): GitApi {
  const families = new TagFamilyStore(deps.db)
  const at = (repoId: number): Place => place(deps, repoId)
  const changed = (where: Place): void => deps.changed?.(where.repo.id, where.project.id)
  const releaseFamily = async (where: Place): Promise<string | null> => {
    const chosen = families.releaseFamily(where.repo.id)
    if (chosen) return chosen
    return defaultReleaseFamily((await gitIn(where.runner, where.path, ['tag', '--list'])).split('\n').filter(Boolean))
  }
  // One switch, fetch, pull or tag at a time per repo.
  const locks = new Map<number, Promise<unknown>>()
  const locked = <T>(repoId: number, work: () => Promise<T>): Promise<T> => {
    const previous = locks.get(repoId) ?? Promise.resolve()
    const next = previous.then(work, work)
    locks.set(
      repoId,
      next.catch(() => undefined)
    )
    return next
  }
  const diffTargets = gitDiffTargets(deps)

  /** What else reads a checkout's files, to say before switching its branch. */
  const readers = async (where: Place): Promise<string[]> => {
    const found: string[] = []
    const script = 'for f in .claude/skills .mcp.json .cursor/rules .cursor/mcp.json; do [ -e "$f" ] && echo "$f"; done; true'
    const files = (await where.runner.exec(['sh', '-c', script], { cwd: where.path })).stdout.split('\n').filter(Boolean)
    if (files.length > 0) found.push(`Agents read skills, MCP servers and rules from this checkout (${files.join(', ')}), so new runs get this branch's. Running agents keep what they started with.`)
    const recipe = deps.db
      .prepare('SELECT s.config AS text FROM steps s JOIN repos r ON r.id = s.repo_id WHERE r.project_id = ? UNION ALL SELECT v.command FROM services v JOIN repos r ON r.id = v.repo_id WHERE r.project_id = ?')
      .all(where.project.id, where.project.id) as { text: string }[]
    if (recipe.some((row) => /repo\.main_path/.test(row.text))) {
      const live = (deps.workspaces?.list(where.project.id) ?? []).filter((environment) => environment.phase !== 'torn-down').map((environment) => environment.ticketKey)
      found.push(
        live.length > 0
          ? `${live.join(', ')}'s environment${live.length === 1 ? '' : 's'} read${live.length === 1 ? 's' : ''} from this checkout ({{repo.main_path}} in the setup).`
          : "This project's setup reads from this checkout ({{repo.main_path}}), so environments started after the switch get this branch's files."
      )
    }
    return found
  }

  return {
    getGitRefs: async (repoId) => {
      const where = at(repoId)
      const refs = await readRefs(where.runner, where.path)

      // Families seen in this read, each with its oldest tag, so older families take colours first.
      const seen = new Map<string, SeenFamily & { count: number }>()
      for (const tag of refs.tags) {
        const family = seen.get(tag.family)
        if (!family) seen.set(tag.family, { family: tag.family, oldest: tag.date, count: 1 })
        else {
          family.oldest = Math.min(family.oldest, tag.date)
          family.count++
        }
      }
      const colours = new Map(families.ensure(where.project.id, [...seen.values()]).map((family) => [family.family, family]))
      const repoFamilies: RepoFamily[] = [...seen.values()]
        .map(({ family, count }) => ({ ...colours.get(family)!, count }))
        .sort((a, b) => b.count - a.count || (a.family < b.family ? -1 : 1))

      const ticketBranches = new Map(deps.tickets.list(where.project.id).flatMap((ticket) => (ticket.branch ? [[ticket.branch, ticket.key] as const] : [])))
      const chosen = families.releaseFamily(repoId)
      const result: GitRefs = {
        repoId,
        branch: refs.branch,
        head: refs.head,
        branches: refs.branches.map((branch) => ({ ...branch, ticketKey: ticketBranches.get(branch.name) ?? null })),
        remotes: refs.remotes,
        tags: refs.tags,
        families: repoFamilies,
        releaseFamily: chosen ?? defaultReleaseFamily(refs.tags.map((tag) => tag.name)),
        releaseFamilyChosen: chosen !== null
      }
      return result
    },
    listTagFamilies: async (projectId) => families.list(projectId),
    setTagFamilyColour: async (projectId, family, colour) => families.setColour(projectId, family, colour),
    setReleaseFamily: async (repoId, family) => {
      const where = at(repoId)
      families.setReleaseFamily(repoId, family)
      changed(where)
    },

    getGitLog: async (repoId, scope, skip, limit) => {
      const where = at(repoId)
      return readLog(where.runner, where.path, scope, Math.max(0, skip), Math.min(Math.max(1, limit), 1000))
    },
    getGitCommit: async (repoId, sha) => {
      const where = at(repoId)
      const commit = await readCommit(where.runner, where.path, sha)
      return { ...commit, places: await tagPlaces(where.runner, where.path, commit.sha, await releaseFamily(where), true) }
    },
    getGitTag: async (repoId, name) => {
      const where = at(repoId)
      const names = (await gitIn(where.runner, where.path, ['tag', '--list'])).split('\n').filter(Boolean)
      return readTag(where.runner, where.path, name, names, await hasOrigin(where.runner, where.path))
    },
    getGitDiff: async (subject) => Promise.all((await diffTargets(subject)).map((target) => readRepoDiff(deps.db, subject, target))),

    getGitCompare: async (repoId, from, to) => {
      const where = at(repoId)
      const { runner, path, project, repo } = where
      const [fromSha, toSha] = await Promise.all([resolveCommit(runner, path, from), resolveCommit(runner, path, to)])
      const limit = 500
      const [commits, commitCount, files] = await Promise.all([
        logRange(runner, path, [toSha, `^${fromSha}`], limit),
        countCommits(runner, path, `${fromSha}..${toSha}`),
        gitIn(runner, path, ['diff', '--name-only', `${fromSha}...${toSha}`], 60_000)
      ])
      const subjects = commits.map((commit) => commit.subject)
      const projectTickets = deps.tickets.list(project.id)
      const byKey = new Map(projectTickets.map((ticket) => [ticket.key.toUpperCase(), ticket]))
      // PRs Eregion opened, by number, so a PR links to its ticket.
      const eregionPrs = new Map<number, { id: number; key: string }>()
      for (const ticket of projectTickets) {
        for (const pr of deps.prs?.forTicket(ticket.id) ?? []) if (pr.repoId === repo.id) eregionPrs.set(pr.number, { id: ticket.id, key: ticket.key })
      }
      const numbers = prNumbers(subjects)
      let titles = new Map<number, { title: string; author: string | null; url: string }>()
      let githubError: string | null = null
      if (numbers.length > 0 && repo.githubRepo) {
        try {
          titles = await prTitles(runner, path, repo.githubRepo, numbers.slice(0, 100))
        } catch (error) {
          githubError = (error as Error).message
        }
      }
      const fallbacks = prFallbackTitles(subjects)
      const pullRequests: ComparePr[] = numbers.map((number) => ({
        number,
        title: titles.get(number)?.title ?? fallbacks.get(number) ?? null,
        author: titles.get(number)?.author ?? null,
        url: titles.get(number)?.url ?? (repo.githubRepo ? `https://github.com/${repo.githubRepo}/pull/${number}` : null),
        ticketId: eregionPrs.get(number)?.id ?? null,
        ticketKey: eregionPrs.get(number)?.key ?? null
      }))
      const keys = new Set([...subjects.flatMap(keysIn), ...pullRequests.flatMap((pr) => (pr.ticketKey ? [pr.ticketKey] : []))])
      const tickets = [...keys].flatMap((key) => {
        const ticket = byKey.get(key)
        return ticket ? [{ id: ticket.id, key: ticket.key, title: ticket.title }] : []
      })
      const result: GitCompare = {
        repoId,
        from,
        to,
        fromSha,
        toSha,
        commits,
        truncated: commitCount > commits.length,
        commitCount,
        filesChanged: files.split('\n').filter(Boolean).length,
        pullRequests,
        tickets,
        githubError
      }
      return result
    },

    getCheckoutStatus: async (repoId) => {
      const where = at(repoId)
      const [state, found] = await Promise.all([readCheckout(where.runner, where.path), readers(where)])
      return { repoId, ...state, recent: getSetting<string[]>(deps.db, `git.recent.${repoId}`, []), readers: found }
    },
    switchBranch: (repoId, request, stash) =>
      locked(repoId, async () => {
        const where = at(repoId)
        const result = await switchBranch(where.runner, where.path, where.repo.name, request, stash)
        const recent = getSetting<string[]>(deps.db, `git.recent.${repoId}`, [])
        setSetting(deps.db, `git.recent.${repoId}`, [result.branch, ...recent.filter((name) => name !== result.branch)].slice(0, RECENT_LIMIT))
        changed(where)
        return result
      }),
    fetchRepo: (repoId) =>
      locked(repoId, async () => {
        const where = at(repoId)
        await fetchOrigin(where.runner, where.path)
        changed(where)
      }),
    pullRepo: (repoId) =>
      locked(repoId, async () => {
        const where = at(repoId)
        const message = await pullFastForward(where.runner, where.path)
        changed(where)
        return message
      }),

    checkTag: async (repoId, sha, name) => {
      const where = at(repoId)
      return checkTag(where.runner, where.path, sha, name)
    },
    createTag: (repoId, tag) =>
      locked(repoId, async () => {
        const where = at(repoId)
        const created = await createTag(where.runner, where.path, tag)
        changed(where)
        return created
      }),
    pushTag: (repoId, name) =>
      locked(repoId, async () => {
        const where = at(repoId)
        await pushTag(where.runner, where.path, name)
        changed(where)
      }),
    getOriginTags: async (repoId) => {
      const where = at(repoId)
      const names = await originTagNames(where.runner, where.path)
      return names ? [...names] : null
    },
    deleteTags: (repoId, names, fromOrigin) =>
      locked(repoId, async () => {
        const where = at(repoId)
        try {
          return await deleteTags(where.runner, where.path, names, fromOrigin)
        } finally {
          changed(where)
        }
      }),

    getTicketGit: async (ticketId) => {
      const ticket = deps.tickets.get(ticketId)
      const project = deps.projects.get(ticket.projectId)
      const result: TicketGitRepo[] = []
      for (const repo of project.repos) {
        if (!ticket.affectedRepos.includes(repo.name)) continue
        const where: Place = { project, repo, runner: deps.runnerFor(repo.runtime, project), path: repo.path }
        const { runner, path } = where
        const remoteBase = `origin/${ticketBase(ticket, repo)}`
        const base = (await runner.exec(['git', 'rev-parse', '--verify', '--quiet', `refs/remotes/${remoteBase}`], { cwd: path })).code === 0 ? remoteBase : ticketBase(ticket, repo)
        const entry: TicketGitRepo = { repo: repo.name, repoId: repo.id, base, branch: ticket.branch ?? '', error: null, branchPoint: null, since: null, baseAhead: 0, commits: [] }
        try {
          if (!ticket.branch || (await runner.exec(['git', 'rev-parse', '--verify', '--quiet', `refs/heads/${ticket.branch}`], { cwd: path })).code !== 0) {
            result.push({ ...entry, error: 'No branch yet' })
            continue
          }
          const branchPoint = await gitIn(runner, path, ['merge-base', base, `refs/heads/${ticket.branch}`])
          const [onBranch, log, baseAhead, places, point] = await Promise.all([
            gitIn(runner, path, ['rev-list', `${branchPoint}..refs/heads/${ticket.branch}`]).then((out) => new Set(out.split('\n').filter(Boolean))),
            logRange(runner, path, [`refs/heads/${ticket.branch}`, base, `^${branchPoint}`], 200),
            countCommits(runner, path, `${branchPoint}..${base}`),
            tagPlaces(runner, path, branchPoint, await releaseFamily(where)),
            logRange(runner, path, [branchPoint], 1)
          ])
          const commits: TicketGitCommit[] = [
            ...log.map((commit): TicketGitCommit => ({ ...commit, side: onBranch.has(commit.sha) ? 'branch' : 'base', stage: onBranch.has(commit.sha) ? stageOf(commit.subject) : null })),
            ...point.map((commit): TicketGitCommit => ({ ...commit, side: 'point', stage: null }))
          ]
          result.push({ ...entry, branchPoint, since: places[0]?.since ?? null, baseAhead, commits })
        } catch (error) {
          result.push({ ...entry, error: (error as Error).message })
        }
      }
      return result
    },

    getReviewGitPlace: async (reviewId) => {
      const review = deps.reviews?.get(reviewId)
      if (!review) return null
      const where = at(review.repoId)
      try {
        const family = await releaseFamily(where)
        if (!family) return null
        const place = (await tagPlaces(where.runner, where.path, review.headSha, family)).find((item) => item.family === family)
        return { since: place?.since ?? null, count: place?.sinceCount ?? null }
      } catch {
        // The review's commits may not be fetched into the repo any more.
        return null
      }
    },

    getBrowseRef: async (repoId, ref) => {
      const { runner, path } = at(repoId)
      const [sha, checkout] = await Promise.all([resolveCommit(runner, path, ref ?? 'HEAD'), readCheckout(runner, path)])
      const result: BrowseRef = {
        repoId,
        ref,
        sha,
        subject: browseSubject(repoId, sha),
        navigable: checkout.head === sha,
        checkoutBranch: checkout.branch,
        checkoutSha: checkout.head,
        checkoutChanged: checkout.changed
      }
      return result
    }
  }
}
