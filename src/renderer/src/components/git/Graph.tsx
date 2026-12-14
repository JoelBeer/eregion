import { useEffect, useRef, type ReactElement, type ReactNode } from 'react'
import type { GitCommit } from '@shared/git'
import type { GraphRow } from '@shared/graph'
import { TAG_COLOURS } from '@shared/tags'
import { agoFrom, short } from './parts'

const ROW = 28
const LANE = 14

function x(column: number): number {
  return LANE / 2 + 2 + column * LANE
}

function laneColour(lane: number): string {
  return `var(--tag-${TAG_COLOURS[lane % TAG_COLOURS.length]}-text)`
}

function Lines({ row, width }: { row: GraphRow; width: number }): ReactElement {
  const y = { top: 0, mid: ROW / 2, bottom: ROW }
  return (
    <svg width={width} height={ROW} style={{ flex: 'none', display: 'block' }} aria-hidden>
      {row.segments.map((segment, index) => {
        const [x1, y1, x2, y2] = [x(segment.from), y[segment.fromY], x(segment.to), y[segment.toY]]
        const middle = (y1 + y2) / 2
        const d = x1 === x2 ? `M${x1} ${y1}L${x2} ${y2}` : `M${x1} ${y1}C${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`
        return <path key={index} d={d} stroke={laneColour(segment.lane)} strokeWidth={2} fill="none" />
      })}
      <circle cx={x(row.column)} cy={ROW / 2} r={4} fill="var(--surface-0, #FFFFFF)" stroke={laneColour(row.column)} strokeWidth={2} />
    </svg>
  )
}

export interface GraphProps {
  commits: GitCommit[]
  rows: GraphRow[]
  selected: string | null
  onSelect: (sha: string) => void
  /** Chips and labels to show after a commit's dot (its branches, tags, ticket key). */
  labels?: (commit: GitCommit) => ReactNode
  /** Dims a commit (the base's, on a ticket). */
  dim?: (commit: GitCommit) => boolean
  /** Asked for when the list scrolls near its end; absent when there's no more. */
  onMore?: () => void
  /** The commit to scroll into view. */
  reveal?: string | null
}

/** The commit graph: lanes, then refs and the subject, author, when, and short sha. Arrow keys move. */
export function Graph({ commits, rows, selected, onSelect, labels, dim, onMore, reveal }: GraphProps): ReactElement {
  const width = Math.min(Math.max(1, ...rows.map((row) => row.width)), 12) * LANE + 4
  const end = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!onMore || !end.current) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onMore()
    })
    observer.observe(end.current)
    return () => observer.disconnect()
  }, [onMore, commits.length])

  useEffect(() => {
    if (!reveal) return
    list.current?.querySelector(`[data-sha="${reveal}"]`)?.scrollIntoView({ block: 'center' })
  }, [reveal, commits.length])

  const move = (step: number): void => {
    const index = commits.findIndex((commit) => commit.sha === selected)
    const next = commits[Math.min(commits.length - 1, Math.max(0, index + step))]
    if (next) {
      onSelect(next.sha)
      list.current?.querySelector(`[data-sha="${next.sha}"]`)?.scrollIntoView({ block: 'nearest' })
    }
  }

  return (
    <div
      ref={list}
      role="listbox"
      aria-label="Commits"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'j') move(1)
        else if (event.key === 'ArrowUp' || event.key === 'k') move(-1)
        else return
        event.preventDefault()
      }}
      className="er-graph"
      style={{ outline: 'none' }}
    >
      {commits.map((commit, index) => {
        const row = rows[index]
        const isSelected = commit.sha === selected
        return (
          <div
            key={commit.sha}
            data-sha={commit.sha}
            role="option"
            aria-selected={isSelected}
            onClick={() => onSelect(commit.sha)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              height: ROW,
              paddingRight: 10,
              cursor: 'pointer',
              background: isSelected ? 'var(--primary-50, #E4F1F8)' : undefined,
              opacity: dim?.(commit) ? 0.55 : 1,
              fontSize: 13
            }}
          >
            {row ? <Lines row={row} width={width} /> : <span style={{ width }} />}
            <span style={{ display: 'flex', gap: 4, flex: '0 1 auto', maxWidth: '40%', minWidth: 0, overflow: 'hidden' }}>{labels?.(commit)}</span>
            <span style={{ flex: '1 1 120px', minWidth: 80, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: isSelected ? 600 : 400 }} title={commit.subject}>
              {commit.subject}
            </span>
            <span className="muted er-graph-author" style={{ flex: 'none', width: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }} title={commit.email}>
              {commit.author}
            </span>
            <span className="muted er-graph-when" style={{ flex: 'none', width: 84, fontSize: 12, textAlign: 'right' }}>
              {agoFrom(commit.date)}
            </span>
            <span className="mono muted er-graph-sha" style={{ flex: 'none', width: 60, fontSize: 12 }}>
              {short(commit.sha)}
            </span>
          </div>
        )
      })}
      {onMore && <div ref={end} style={{ height: 1 }} />}
    </div>
  )
}
