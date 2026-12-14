import { useMemo, useState, type ReactElement } from 'react'
import { compareSubject, type TagFamily } from '@shared/git'
import { layoutGraph } from '@shared/graph'
import { Graph } from '../../components/git/Graph'
import { TagChip, dateOf, plural } from '../../components/git/parts'
import { useQuery } from '../../hooks'
import { href, navigate } from '../../router'
import { GitDiff } from './GitScreen'

/**
 * From one branch, tag or commit to another: what's between them in words, the pull requests and tickets found in
 * the commits, the commits, and the diff. Opened from a tag on its previous tag.
 */
export function Compare({ projectId, repoId, from, to }: { projectId: number; repoId: number; from: string; to: string }): ReactElement {
  const compare = useQuery(() => window.eregion.getGitCompare(repoId, from, to), [repoId, from, to])
  const refs = useQuery(() => window.eregion.getGitRefs(repoId), [repoId])
  const [fromInput, setFromInput] = useState(from)
  const [toInput, setToInput] = useState(to)
  const [selected, setSelected] = useState<string | null>(null)
  const [tab, setTab] = useState<'commits' | 'files'>('commits')
  const colours = useMemo(() => new Map((refs.data?.families ?? []).map((family) => [family.family, family as TagFamily])), [refs.data])
  const tagNamed = (name: string): ReactElement => {
    const tag = refs.data?.tags.find((item) => item.name === name)
    return tag ? <TagChip name={name} family={tag.family} prerelease={tag.prerelease} colours={colours} /> : <span className="er-chip er-chip-mono">{name}</span>
  }
  const rows = useMemo(() => layoutGraph(compare.data?.commits ?? []).rows, [compare.data])
  const names = [...(refs.data?.tags.map((tag) => tag.name) ?? []), ...(refs.data?.branches.map((branch) => branch.name) ?? []), ...(refs.data?.remotes.map((branch) => branch.name) ?? [])]
  const data = compare.data
  const dates = data && data.commits.length > 0 ? [Math.min(...data.commits.map((commit) => commit.date)), Math.max(...data.commits.map((commit) => commit.date))] : null

  return (
    <main style={{ flex: 1, minWidth: 0, padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <header style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <a href={href({ name: 'git', projectId, repoId })} style={{ fontSize: 13 }}>
          ← Git
        </a>
        <h1 style={{ fontSize: 24, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {tagNamed(from)} → {tagNamed(to)}
        </h1>
        <form
          style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
          onSubmit={(event) => {
            event.preventDefault()
            if (fromInput.trim() && toInput.trim()) navigate({ name: 'git-compare', projectId, repoId, from: fromInput.trim(), to: toInput.trim() })
          }}
        >
          <datalist id="compare-refs">
            {names.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <label className="muted" htmlFor="compare-from" style={{ fontSize: 13 }}>
            From
          </label>
          <input id="compare-from" className="input mono" list="compare-refs" style={{ width: 200, minHeight: 32 }} value={fromInput} onChange={(event) => setFromInput(event.target.value)} />
          <label className="muted" htmlFor="compare-to" style={{ fontSize: 13 }}>
            to
          </label>
          <input id="compare-to" className="input mono" list="compare-refs" style={{ width: 200, minHeight: 32 }} value={toInput} onChange={(event) => setToInput(event.target.value)} />
          <button type="submit" className="er-btn er-btn-sm" disabled={fromInput === from && toInput === to}>
            Compare
          </button>
        </form>
      </header>

      {compare.error && <span className="error-text">{compare.error}</span>}
      {!data && !compare.error && <span className="muted">Reading what's between them…</span>}
      {data && (
        <>
          <span>
            {plural(data.commitCount, 'commit')}, {plural(data.pullRequests.length, 'pull request')}, {plural(data.filesChanged, 'file')} changed
            {dates ? `, between ${dateOf(dates[0]).split(',')[0]} and ${dateOf(dates[1]).split(',')[0]}` : ''}.
          </span>
          {data.commitCount === 0 && <span className="muted">{to} has nothing that {from} doesn't.</span>}

          {data.pullRequests.length > 0 && (
            <section className="panel" aria-label="Pull requests" style={{ gap: 6 }}>
              <h2 style={{ fontSize: 16 }}>Pull requests</h2>
              {data.githubError && <span className="muted" style={{ fontSize: 13 }}>Couldn't ask GitHub for their titles: {data.githubError}</span>}
              {data.pullRequests.map((pr) => (
                <div key={pr.number} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 14 }}>
                  {pr.url ? (
                    <a href={pr.url} onClick={(event) => (event.preventDefault(), void window.eregion.openExternal(pr.url!))} className="mono">
                      #{pr.number}
                    </a>
                  ) : (
                    <span className="mono">#{pr.number}</span>
                  )}
                  <span style={{ flex: 1 }}>{pr.title ?? <span className="muted">Title not known</span>}</span>
                  {pr.author && <span className="muted">{pr.author}</span>}
                  {pr.ticketId && pr.ticketKey && (
                    <a className="er-chip er-chip-info" href={href({ name: 'ticket', projectId, ticketId: pr.ticketId, tab: 'conversation' })}>
                      {pr.ticketKey}
                    </a>
                  )}
                </div>
              ))}
            </section>
          )}

          {data.tickets.length > 0 && (
            <section className="panel" aria-label="Tickets" style={{ gap: 6 }}>
              <h2 style={{ fontSize: 16 }}>Tickets</h2>
              {data.tickets.map((ticket) => (
                <a key={ticket.id} href={href({ name: 'ticket', projectId, ticketId: ticket.id, tab: 'conversation' })} style={{ fontSize: 14 }}>
                  <span className="mono">{ticket.key}</span> {ticket.title}
                </a>
              ))}
            </section>
          )}

          {data.commitCount > 0 && (
            <>
              <div role="tablist" aria-label="Compare" style={{ display: 'flex', gap: 4 }}>
                {(['commits', 'files'] as const).map((id) => (
                  <button key={id} type="button" role="tab" aria-selected={tab === id} className={`er-btn er-btn-sm${tab === id ? ' er-btn-primary' : ' er-btn-ghost'}`} onClick={() => setTab(id)}>
                    {id === 'commits' ? 'Commits' : 'Files'}
                  </button>
                ))}
              </div>
              {tab === 'commits' ? (
                <section className="panel" style={{ padding: 0, gap: 0 }} aria-label="Commits">
                  <Graph commits={data.commits} rows={rows} selected={selected} onSelect={setSelected} />
                  {data.truncated && (
                    <span className="muted" style={{ padding: 12, fontSize: 13 }}>
                      Showing the newest {data.commits.length} of {data.commitCount}.
                    </span>
                  )}
                </section>
              ) : (
                <GitDiff subject={compareSubject(repoId, from, to)} file={null} />
              )}
            </>
          )}
        </>
      )}
    </main>
  )
}
