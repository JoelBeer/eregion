import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { commitSubject, type CheckoutStatus, type GitCommit, type GitRefs, type LogScope, type TagFamily } from '@shared/git'
import { layoutGraph } from '@shared/graph'
import { TAG_COLOURS } from '@shared/tags'
import type { RepoDiff } from '@shared/ticketDetail'
import { BranchChip, TagChip, dateOf, paletteStyle, plural, short } from '../../components/git/parts'
import { BranchPicker } from '../../components/git/BranchPicker'
import { BranchSelect } from '../../components/git/BranchSelect'
import { Graph } from '../../components/git/Graph'
import { TagDialog } from '../../components/git/TagDialog'
import { DiffView } from '../../components/diff/DiffView'
import { errorMessage, useAction, useQuery } from '../../hooks'
import { navigate } from '../../router'
import { TagsView } from './TagsView'
import { DeleteTags } from '../../components/git/DeleteTags'

const PAGE = 200

type Selection = { kind: 'commit'; sha: string } | { kind: 'tag'; name: string } | null

/** Refs on each commit, for the graph's chips. */
function refsBySha(refs: GitRefs | undefined): Map<string, { branches: { name: string; kind: 'current' | 'local' | 'remote'; ticketKey: string | null }[]; tags: GitRefs['tags'] }> {
  const map = new Map<string, { branches: { name: string; kind: 'current' | 'local' | 'remote'; ticketKey: string | null }[]; tags: GitRefs['tags'] }>()
  if (!refs) return map
  const at = (sha: string): { branches: { name: string; kind: 'current' | 'local' | 'remote'; ticketKey: string | null }[]; tags: GitRefs['tags'] } => {
    const entry = map.get(sha) ?? { branches: [], tags: [] }
    map.set(sha, entry)
    return entry
  }
  for (const branch of refs.branches) at(branch.sha).branches.push({ name: branch.name, kind: branch.current ? 'current' : 'local', ticketKey: branch.ticketKey })
  for (const remote of refs.remotes) at(remote.sha).branches.push({ name: remote.name, kind: 'remote', ticketKey: null })
  for (const tag of refs.tags) at(tag.sha).tags.push(tag)
  return map
}

/** The branch last shown for a repo, or the current branch. */
function savedScope(repoId: number | null): LogScope {
  try {
    const saved = repoId ? localStorage.getItem(`eregion.git.scope.${repoId}`) : null
    const parsed = saved ? (JSON.parse(saved) as LogScope) : null
    if (parsed?.kind === 'ref' && typeof parsed.ref === 'string') return parsed
  } catch {
    /* Fall back to the current branch. */
  }
  return { kind: 'head' }
}

export function GitScreen({ projectId, repoId: routeRepoId }: { projectId: number; repoId: number | null }): ReactElement {
  const project = useQuery(() => window.eregion.getProject(projectId), [projectId], (event) => event.type === 'project-changed' && event.projectId === projectId)
  const repos = project.data?.repos ?? []
  const repo = repos.find((item) => item.id === routeRepoId) ?? repos[0] ?? null
  const repoId = repo?.id ?? null
  const refs = useQuery(
    () => (repoId ? window.eregion.getGitRefs(repoId) : Promise.resolve(undefined)),
    [repoId],
    (event) => event.type === 'git-changed' && event.repoId === repoId
  )
  const status = useQuery(
    () => (repoId ? window.eregion.getCheckoutStatus(repoId) : Promise.resolve(undefined)),
    [repoId],
    (event) => event.type === 'git-changed' && event.repoId === repoId
  )
  const [scope, setScopeState] = useState<LogScope>(() => savedScope(routeRepoId))
  // The branch you were looking at is kept per repo, in this window only.
  const setScope = (next: LogScope): void => {
    setScopeState(next)
    try {
      if (repoId) localStorage.setItem(`eregion.git.scope.${repoId}`, JSON.stringify(next))
    } catch {
      /* Not remembering it is fine. */
    }
  }
  const [commits, setCommits] = useState<GitCommit[]>([])
  const [more, setMore] = useState(true)
  const [logError, setLogError] = useState<string | null>(null)
  const [selection, setSelection] = useState<Selection>(null)
  const [reveal, setReveal] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [view, setView] = useState<'history' | 'tags'>('history')
  const [picker, setPicker] = useState<{ newFrom: { ref: string; label: string } | null } | null>(null)
  const [tagging, setTagging] = useState<GitCommit | null>(null)
  const [diff, setDiff] = useState<{ subject: string; title: string; file: string | null } | null>(null)

  const loadLog = useCallback(
    async (count: number, from = 0): Promise<void> => {
      if (!repoId) return
      try {
        const page = await window.eregion.getGitLog(repoId, scope, from, count)
        setCommits((list) => (from === 0 ? page : [...list, ...page]))
        setMore(page.length === count)
        setLogError(null)
      } catch (error) {
        setLogError(errorMessage(error))
      }
    },
    [repoId, scope]
  )
  useEffect(() => {
    setCommits([])
    setMore(true)
    void loadLog(PAGE)
  }, [loadLog])
  // Your branches change outside Eregion too (a terminal, your IDE): read again when the window comes back.
  useEffect(() => {
    const again = (): void => {
      void refs.reload()
      void status.reload()
      void loadLog(Math.max(PAGE, commits.length))
    }
    const off = window.eregion.onEvent((event) => {
      if (event.type === 'git-changed' && event.repoId === repoId) void loadLog(Math.max(PAGE, commits.length))
    })
    window.addEventListener('focus', again)
    return () => {
      window.removeEventListener('focus', again)
      off()
    }
  }, [refs, status, loadLog, commits.length, repoId])

  // The repo is only known once the project has loaded, so its remembered branch comes back then.
  useEffect(() => {
    if (repoId) setScopeState(savedScope(repoId))
  }, [repoId])
  // A remembered branch that's since been deleted falls back to the current branch.
  useEffect(() => {
    const data = refs.data
    if (!data || scope.kind !== 'ref') return
    const known = data.branches.some((branch) => branch.name === scope.ref) || data.remotes.some((branch) => branch.name === scope.ref) || data.tags.some((tag) => tag.name === scope.ref)
    if (!known) setScopeState({ kind: 'head' })
  }, [refs.data, scope])

  const { rows } = useMemo(() => layoutGraph(commits), [commits])
  const onCommit = useMemo(() => refsBySha(refs.data), [refs.data])
  const colours = useMemo(() => new Map((refs.data?.families ?? []).map((family) => [family.family, family as TagFamily])), [refs.data])
  const ticketBranches = useMemo(() => new Map((refs.data?.branches ?? []).flatMap((branch) => (branch.ticketKey ? [[branch.sha, branch.ticketKey] as const] : []))), [refs.data])

  const fetch = useAction(async () => {
    if (!repoId) return
    await window.eregion.fetchRepo(repoId)
    setNotice('Fetched origin')
  })
  const pull = useAction(async () => {
    if (!repoId) return
    setNotice(await window.eregion.pullRepo(repoId))
  })

  if (project.error) return <main style={{ padding: '24px 28px' }} className="error-text">{project.error}</main>
  if (!project.data) return <main style={{ padding: '24px 28px' }} className="muted">Loading…</main>
  if (!repo || !repoId) {
    return (
      <main style={{ padding: '24px 28px' }}>
        <h1 style={{ fontSize: 26 }}>Git</h1>
        <p className="muted">This project has no repos yet.</p>
      </main>
    )
  }

  const checkout = status.data
  const standing = (state: CheckoutStatus): string => {
    if (!state.upstream) return state.branch ? `${state.branch} doesn't track a branch on origin` : 'On no branch'
    if (state.ahead === 0 && state.behind === 0) return `Up to date with ${state.upstream}`
    if (state.ahead > 0 && state.behind > 0) return `${state.ahead} ahead, ${state.behind} behind ${state.upstream}`
    return state.ahead > 0 ? `${state.ahead} ahead of ${state.upstream}` : `${state.behind} behind ${state.upstream}`
  }

  const labels = (commit: GitCommit): ReactNode => {
    const here = onCommit.get(commit.sha)
    const key = ticketBranches.get(commit.sha)
    const hideRemote = new Set((here?.branches ?? []).filter((branch) => branch.kind !== 'remote').map((branch) => `origin/${branch.name}`))
    return (
      <>
        {here?.branches
          .filter((branch) => !(branch.kind === 'remote' && hideRemote.has(branch.name)))
          .map((branch) => <BranchChip key={`${branch.kind}:${branch.name}`} name={branch.name} kind={branch.kind} />)}
        {here?.tags.map((tag) => <TagChip key={tag.name} name={tag.name} family={tag.family} prerelease={tag.prerelease} colours={colours} onClick={() => setSelection({ kind: 'tag', name: tag.name })} />)}
        {key && <span className="er-chip er-chip-info">{key}</span>}
      </>
    )
  }


  return (
    <main style={{ flex: 1, minWidth: 0, height: '100%', padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 12, boxSizing: 'border-box' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ fontSize: 26 }}>Git</h1>
        {repos.length > 1 && (
          <div role="tablist" aria-label="Repos" style={{ display: 'flex', gap: 4 }}>
            {repos.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === repoId}
                className={`er-btn er-btn-sm${item.id === repoId ? ' er-btn-primary' : ' er-btn-ghost'}`}
                onClick={() => {
                  setSelection(null)
                  setDiff(null)
                  navigate({ name: 'git', projectId, repoId: item.id })
                }}
              >
                {item.name}
              </button>
            ))}
          </div>
        )}
        <div role="tablist" aria-label="Git views" style={{ display: 'flex', gap: 4 }}>
          {(
            [
              ['history', 'History'],
              ['tags', 'Tags']
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} className={`er-btn er-btn-sm${view === id ? ' er-btn-primary' : ' er-btn-ghost'}`} onClick={() => (setView(id), setDiff(null))}>
              {label}
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        {checkout && (
          <>
            <button type="button" className="er-btn" onClick={() => setPicker({ newFrom: null })} title="Switch your checkout's branch" disabled={!refs.data}>
              <span className="mono">{checkout.branch ?? `detached at ${short(checkout.head ?? '')}`}</span> ▾
            </button>
            <span className="muted" style={{ fontSize: 13 }}>
              {standing(checkout)}
              {checkout.changed > 0 ? ` · ${plural(checkout.changed, 'changed file')}` : ''}
              {checkout.operation ? ` · in the middle of a ${checkout.operation}` : ''}
            </span>
          </>
        )}
        <button type="button" className="er-btn er-btn-ghost" disabled={fetch.pending} onClick={() => void fetch.run()}>
          {fetch.pending ? 'Fetching…' : 'Fetch'}
        </button>
        {checkout && checkout.behind > 0 && checkout.ahead === 0 && (
          <button type="button" className="er-btn" disabled={pull.pending} onClick={() => void pull.run()} title="Fast-forward only">
            {pull.pending ? 'Pulling…' : 'Pull'}
          </button>
        )}
        <button
          type="button"
          className="er-btn er-btn-ghost"
          onClick={() => {
            void refs.reload()
            void status.reload()
            void loadLog(Math.max(PAGE, commits.length))
          }}
        >
          Refresh
        </button>
      </header>
      {(notice || fetch.error || pull.error || refs.error || status.error) && (
        <div role="status" style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
          {notice && <span>{notice}</span>}
          {[fetch.error, pull.error, refs.error, status.error].filter(Boolean).map((text) => (
            <span key={text} className="error-text">
              {text}
            </span>
          ))}
          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => (setNotice(null), fetch.clearError(), pull.clearError())}>
            Dismiss
          </button>
        </div>
      )}

      {view === 'tags' && refs.data ? (
        <TagsView
          projectId={projectId}
          repoId={repoId}
          repoName={repo.name}
          refs={refs.data}
          colours={colours}
          onChanged={() => void refs.reload()}
          onNotice={setNotice}
          onOpenCommit={(sha) => {
            setView('history')
            setSelection({ kind: 'commit', sha })
            setReveal(sha)
          }}
        />
      ) : diff ? (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <button type="button" className="er-btn er-btn-sm" onClick={() => setDiff(null)}>
              ← Back to the graph
            </button>
            <strong>{diff.title}</strong>
          </div>
          <GitDiff subject={diff.subject} file={diff.file} />
        </section>
      ) : (
        <div className="er-git-grid" style={{ flex: 1, minHeight: 0 }}>
          <section className="panel" style={{ padding: 0, gap: 0, minHeight: 0, overflow: 'hidden' }} aria-label="History">
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid var(--divider-100)', flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 13 }}>
                Show
              </span>
              {refs.data && <BranchSelect refs={refs.data} scope={scope} onChange={setScope} />}
            </div>
            <div style={{ overflowY: 'auto', flex: 1, minHeight: 0 }}>
              {logError && <p className="error-text" style={{ padding: 12 }}>{logError}</p>}
              {!logError && commits.length === 0 && !more && <p className="muted" style={{ padding: 12 }}>No commits yet.</p>}
              <Graph
                commits={commits}
                rows={rows}
                selected={selection?.kind === 'commit' ? selection.sha : null}
                onSelect={(sha) => setSelection({ kind: 'commit', sha })}
                labels={labels}
                onMore={more ? () => void loadLog(PAGE, commits.length) : undefined}
                reveal={reveal}
              />
            </div>
          </section>

          <aside className="panel er-git-details" style={{ minHeight: 0, overflowY: 'auto', gap: 10 }} aria-label="Details">
            {selection?.kind === 'commit' && refs.data && (
              <CommitDetails
                key={selection.sha}
                repoId={repoId}
                repoName={repo.name}
                sha={selection.sha}
                refs={refs.data}
                colours={colours}
                onSelect={(sha) => {
                  setSelection({ kind: 'commit', sha })
                  setReveal(sha)
                }}
                onDiff={(title, file) => setDiff({ subject: commitSubject(repoId, selection.sha), title, file })}
                onTag={(commit) => setTagging(commit)}
                onBranch={(sha) => setPicker({ newFrom: { ref: sha, label: `From commit ${short(sha)}` } })}
                onBrowse={(sha) => navigate({ name: 'files', projectId, repoId, ref: sha })}
                onOpenTag={(name) => setSelection({ kind: 'tag', name })}
              />
            )}
            {selection?.kind === 'tag' && (
              <TagDetails
                key={selection.name}
                repoId={repoId}
                repoName={repo.name}
                projectId={projectId}
                name={selection.name}
                colours={colours}
                family={refs.data?.tags.find((tag) => tag.name === selection.name)}
                refs={refs.data}
                onChanged={() => void refs.reload()}
                onCommit={(sha) => {
                  setSelection({ kind: 'commit', sha })
                  setReveal(sha)
                }}
                onBranch={(name) => setPicker({ newFrom: { ref: name, label: `From tag ${name}` } })}
                onDone={(message) => {
                  setNotice(message)
                  if (message.startsWith('Deleted')) setSelection(null)
                }}
              />
            )}
            {!selection && <span className="muted">Pick a commit, or click a tag on one, to see it here.</span>}
          </aside>
        </div>
      )}

      {picker && refs.data && checkout && (
        <BranchPicker
          refs={refs.data}
          status={checkout}
          repoName={repo.name}
          newFrom={picker.newFrom}
          onClose={() => setPicker(null)}
          onSwitched={(message) => {
            setPicker(null)
            setNotice(message)
          }}
        />
      )}
      {tagging && refs.data && (
        <TagDialog
          refs={refs.data}
          sha={tagging.sha}
          subject={tagging.subject}
          onClose={() => setTagging(null)}
          onDone={(message) => {
            setTagging(null)
            setNotice(message)
          }}
        />
      )}
    </main>
  )
}

function CommitDetails({
  repoId,
  repoName,
  sha,
  refs,
  colours,
  onSelect,
  onDiff,
  onTag,
  onBranch,
  onBrowse,
  onOpenTag
}: {
  repoId: number
  repoName: string
  sha: string
  refs: GitRefs
  colours: Map<string, TagFamily>
  onOpenTag: (name: string) => void
  onSelect: (sha: string) => void
  onDiff: (title: string, file: string | null) => void
  onTag: (commit: GitCommit) => void
  onBranch: (sha: string) => void
  onBrowse: (sha: string) => void
}): ReactElement {
  const detail = useQuery(() => window.eregion.getGitCommit(repoId, sha), [repoId, sha], (event) => event.type === 'git-changed' && event.repoId === repoId)
  const [copied, setCopied] = useState(false)
  if (detail.error) return <span className="error-text">{detail.error}</span>
  if (!detail.data) return <span className="muted">Loading…</span>
  const commit = detail.data
  // Every tag on this commit, whatever its family; then, when the release family hasn't tagged it, where it sits.
  const here = refs.tags.filter((tag) => tag.sha === commit.sha)
  const release = commit.places[0]
  const taggedInRelease = here.some((tag) => tag.family === release?.family)
  const tag = (name: string, family: string): ReactNode => <TagChip name={name} family={family} prerelease={null} colours={colours} />
  const releaseLine = (place: NonNullable<typeof release>): ReactNode => {
    if (!place.since && !place.firstIn) return <span>Not in a {place.family} tag yet</span>
    return (
      <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {place.since && (
          <>
            Since {tag(place.since, place.family)}
            {place.sinceCount ? <span className="muted">({plural(place.sinceCount, 'commit')} after)</span> : null}
          </>
        )}
        {place.since && <span className="muted">·</span>}
        {place.firstIn ? <>first in {tag(place.firstIn, place.family)}</> : <span className="muted">not in a {place.family} tag yet</span>}
      </span>
    )
  }
  return (
    <>
      <h2 style={{ fontSize: 16, lineHeight: 1.35 }}>{commit.subject}</h2>
      {commit.message.trim() !== commit.subject && (
        <pre style={{ whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'inherit', fontSize: 13, color: 'var(--ink-600)' }}>{commit.message.split('\n').slice(1).join('\n').trim()}</pre>
      )}
      <span style={{ fontSize: 13 }}>
        {commit.author} <span className="muted">· {dateOf(commit.date)}</span>
        {commit.committer !== commit.author && <span className="muted"> · committed by {commit.committer}</span>}
      </span>
      <span style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="er-btn er-btn-sm er-btn-ghost mono"
          title="Copy the full sha"
          onClick={() =>
            void navigator.clipboard.writeText(commit.sha).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            })
          }
        >
          {copied ? 'Copied' : short(commit.sha)}
        </button>
        {commit.parents.length > 0 && <span className="muted">{commit.parents.length > 1 ? 'Parents' : 'Parent'}</span>}
        {commit.parents.map((parent) => (
          <button key={parent} type="button" className="er-btn er-btn-sm er-btn-ghost mono" onClick={() => onSelect(parent)}>
            {short(parent)}
          </button>
        ))}
      </span>
      {here.length > 0 && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
          <span>{here.length === 1 ? 'Tagged' : 'Tags'}</span>
          {here.map((item) => (
            <TagChip key={item.name} name={item.name} family={item.family} prerelease={item.prerelease} colours={colours} onClick={() => onOpenTag(item.name)} />
          ))}
        </div>
      )}
      {release && !taggedInRelease && <div style={{ fontSize: 13 }}>{releaseLine(release)}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="er-btn er-btn-sm" onClick={() => onTag(commit)}>
          Tag this commit…
        </button>
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => onBranch(commit.sha)}>
          New branch from here…
        </button>
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => onBrowse(commit.sha)} title="Every file as it is at this commit, on the Files screen">
          Browse files
        </button>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 13 }}>{plural(commit.files.length, 'file')} changed</strong>
          {commit.files.length > 0 && (
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => onDiff(`${repoName} ${short(commit.sha)}: ${commit.subject}`, null)}>
              Show diff
            </button>
          )}
        </div>
        {commit.files.slice(0, 300).map((file) => (
          <button
            key={file.path}
            type="button"
            onClick={() => onDiff(`${repoName} ${short(commit.sha)}: ${commit.subject}`, file.path)}
            style={{ display: 'flex', gap: 8, border: 'none', background: 'none', padding: '2px 0', cursor: 'pointer', font: 'inherit', fontSize: 12.5, textAlign: 'left' }}
            title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          >
            <span className="mono" style={{ width: 14, color: file.status === 'A' ? 'var(--crew-moss-accent)' : file.status === 'D' ? 'var(--red-700)' : 'var(--ink-600)' }}>
              {file.status}
            </span>
            <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left' }}>
              {file.path}
            </span>
          </button>
        ))}
      </div>
    </>
  )
}

function TagDetails({
  repoId,
  repoName,
  projectId,
  name,
  colours,
  family,
  refs,
  onChanged,
  onCommit,
  onBranch,
  onDone
}: {
  repoId: number
  repoName: string
  projectId: number
  name: string
  colours: Map<string, TagFamily>
  family: GitRefs['tags'][number] | undefined
  refs: GitRefs | undefined
  onChanged: () => void
  onCommit: (sha: string) => void
  onBranch: (name: string) => void
  onDone: (message: string) => void
}): ReactElement {
  const detail = useQuery(() => window.eregion.getGitTag(repoId, name), [repoId, name], (event) => event.type === 'git-changed' && event.repoId === repoId)
  const [deleting, setDeleting] = useState(false)
  const push = useAction(async () => {
    await window.eregion.pushTag(repoId, name)
    onDone(`Pushed ${name}`)
    await detail.reload()
  })
  const [recolouring, setRecolouring] = useState(false)
  if (detail.error) return <span className="error-text">{detail.error}</span>
  if (!detail.data) return <span className="muted">Loading…</span>
  const tag = detail.data
  const familyInfo = family ? refs?.families.find((item) => item.family === family.family) : undefined
  return (
    <>
      <div>{family ? <TagChip name={tag.name} family={family.family} prerelease={family.prerelease} colours={colours} /> : <strong className="mono">{tag.name}</strong>}</div>
      {tag.message && <pre style={{ whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'inherit', fontSize: 13 }}>{tag.message}</pre>}
      <span className="muted" style={{ fontSize: 13 }}>
        {tag.annotated ? `Tagged by ${tag.tagger ?? 'someone'}` : 'A lightweight tag'} · {dateOf(tag.date)}
      </span>
      <span style={{ fontSize: 13 }}>
        On commit{' '}
        <button type="button" className="er-btn er-btn-sm er-btn-ghost mono" onClick={() => onCommit(tag.sha)}>
          {short(tag.sha)}
        </button>
      </span>
      {tag.previous ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
          <span>
            Previous: <span className="mono">{tag.previous.name}</span> ({plural(tag.previous.count, 'commit')})
          </span>
          <span>
            <button type="button" className="er-btn er-btn-sm" onClick={() => navigate({ name: 'git-compare', projectId, repoId, from: tag.previous!.name, to: tag.name })}>
              Compare with {tag.previous.name}
            </button>
          </span>
        </div>
      ) : (
        <span className="muted" style={{ fontSize: 13 }}>
          The first of its family.
        </span>
      )}
      <span className="muted" style={{ fontSize: 13 }}>
        {tag.onOrigin === null ? 'This repo has no origin.' : tag.onOrigin ? 'On origin.' : 'Only here: origin doesn’t have it.'}
      </span>
      {familyInfo && refs && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, paddingTop: 6, borderTop: '1px solid var(--divider-100)' }}>
          <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            The <span className="mono">{familyInfo.family}</span> family · {plural(familyInfo.count, 'tag')}
            {refs.releaseFamily === familyInfo.family ? (
              <span className="muted" title={refs.releaseFamilyChosen ? 'You chose this family for "since" lines' : 'The family with the most tags'}>
                · used for "since"
              </span>
            ) : (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void window.eregion.setReleaseFamily(repoId, familyInfo.family)}>
                Use for "since"
              </button>
            )}
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" aria-expanded={recolouring} onClick={() => setRecolouring(!recolouring)}>
              Change colour
            </button>
          </span>
          {recolouring && (
            <div role="group" aria-label={`Colours for ${familyInfo.family}`} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {TAG_COLOURS.map((colour) => (
                <button
                  key={colour}
                  type="button"
                  aria-label={colour}
                  aria-pressed={colour === familyInfo.colour}
                  title={colour}
                  onClick={() => {
                    setRecolouring(false)
                    void window.eregion.setTagFamilyColour(projectId, familyInfo.family, colour).then(onChanged)
                  }}
                  style={{ ...paletteStyle(colour), width: 22, height: 22, borderRadius: 999, cursor: 'pointer', outline: colour === familyInfo.colour ? '2px solid var(--ink-900)' : 'none', outlineOffset: 1 }}
                />
              ))}
            </div>
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => onBranch(tag.name)}>
          New branch from {tag.name}…
        </button>
        {tag.onOrigin === false && (
          <button type="button" className="er-btn er-btn-sm" disabled={push.pending} onClick={() => void push.run()}>
            {push.pending ? 'Pushing…' : 'Push to GitHub'}
          </button>
        )}
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" style={{ color: 'var(--red-700)' }} onClick={() => setDeleting(true)}>
          Delete tag…
        </button>
      </div>
      {push.error && <span className="error-text">{push.error}</span>}
      {deleting && (
        <DeleteTags
          repoId={repoId}
          repoName={repoName}
          names={[tag.name]}
          onClose={() => setDeleting(false)}
          onDone={(message) => {
            setDeleting(false)
            onDone(message)
          }}
        />
      )}
    </>
  )
}

/** The plan 1 diff viewer for a commit or a compare, without following the code (there's no worktree for it). */
export function GitDiff({ subject, file }: { subject: string; file: string | null }): ReactElement {
  const [opened] = useState(() => Date.now())
  const repos = useQuery<RepoDiff[]>(() => window.eregion.getGitDiff(subject), [subject])
  if (repos.error) return <span className="error-text">{repos.error}</span>
  if (!repos.data) return <span className="muted">Loading the diff…</span>
  const repo = repos.data[0]?.repo
  return <DiffView subject={subject} repos={repos.data} navigation={false} openFile={file && repo ? { repo, path: file, at: opened } : null} />
}
