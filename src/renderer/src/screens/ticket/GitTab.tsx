import { useMemo, useState, type ReactElement } from 'react'
import { commitSubject, type TagFamily, type TicketGitRepo } from '@shared/git'
import { layoutGraph } from '@shared/graph'
import { Graph } from '../../components/git/Graph'
import { TagChip, plural, short } from '../../components/git/parts'
import { useQuery } from '../../hooks'
import { GitDiff } from '../git/GitScreen'

function RepoSection({ entry }: { entry: TicketGitRepo }): ReactElement {
  const refs = useQuery(() => window.eregion.getGitRefs(entry.repoId), [entry.repoId])
  const [selected, setSelected] = useState<string | null>(null)
  const rows = useMemo(() => layoutGraph(entry.commits).rows, [entry.commits])
  const colours = useMemo(() => new Map((refs.data?.families ?? []).map((family) => [family.family, family as TagFamily])), [refs.data])
  const since = entry.since ? refs.data?.tags.find((tag) => tag.name === entry.since) : undefined
  const base = entry.base.replace(/^origin\//, '')

  return (
    <section className="panel" aria-label={entry.repo} style={{ gap: 10 }}>
      <h2 style={{ fontSize: 16 }}>{entry.repo}</h2>
      {entry.error ? (
        <span className="muted">{entry.error}</span>
      ) : (
        <>
          <span style={{ fontSize: 14, lineHeight: '24px' }}>
            Branched from <span className="mono">{base}</span> at <span className="mono">{short(entry.branchPoint ?? '')}</span>
            {entry.since ? ', after ' : ''}
            {entry.since && (since ? <TagChip name={since.name} family={since.family} prerelease={since.prerelease} colours={colours} /> : <span className="mono">{entry.since}</span>)}
            {`. ${entry.baseAhead > 0 ? `${base} has ${plural(entry.baseAhead, 'commit')} since.` : `${base} hasn't moved since.`}`}
          </span>
          <div style={{ border: '1px solid var(--divider-100)', borderRadius: 8, overflow: 'hidden' }}>
            <Graph
              commits={entry.commits}
              rows={rows}
              selected={selected}
              onSelect={(sha) => setSelected(selected === sha ? null : sha)}
              dim={(commit) => entry.commits.find((item) => item.sha === commit.sha)?.side !== 'branch'}
              labels={(commit) => {
                const item = entry.commits.find((candidate) => candidate.sha === commit.sha)
                if (item?.side === 'point') return <span className="er-chip er-chip-neutral">branch point</span>
                if (item?.side === 'base') return <span className="er-chip er-chip-neutral">{base}</span>
                return item?.stage ? <span className="er-chip er-chip-info">{item.stage}</span> : null
              }}
            />
          </div>
          {selected && <GitDiff key={selected} subject={commitSubject(entry.repoId, selected)} file={null} />}
        </>
      )}
    </section>
  )
}

/** Where the ticket's branch sits in each repo it changes: its branch point, the last release, and both sides since. */
export function GitTab({ ticketId }: { ticketId: number }): ReactElement {
  const repos = useQuery(
    () => window.eregion.getTicketGit(ticketId),
    [ticketId],
    (event) => event.type === 'ticket-changed' && event.ticketId === ticketId
  )
  if (repos.error) return <span className="error-text">{repos.error}</span>
  if (!repos.data) return <span className="muted">Loading…</span>
  if (repos.data.length === 0) return <span className="muted">This ticket doesn't change any repo yet.</span>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {repos.data.map((entry) => (
        <RepoSection key={entry.repoId} entry={entry} />
      ))}
    </div>
  )
}
