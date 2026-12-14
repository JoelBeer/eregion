import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { CrewMember } from '@shared/runs'
import type { RepoDiff } from '@shared/ticketDetail'
import {
  finishBlocker,
  isTestStop,
  isWritten,
  sourceDetail,
  sourceLabel,
  stopForName,
  stopScript,
  walkthroughCommand,
  type Source,
  type WalkthroughChange,
  type WalkthroughStop,
  type WalkthroughView
} from '@shared/walkthrough'
import { DiffView } from '../../components/diff/DiffView'
import { SessionPanel, useRun } from '../../components/SessionPanel'
import { Chip, StatusPill } from '../../components/ui'
import { errorMessage, useAction } from '../../hooks'
import { useVoice } from '../../voice/voice'

type Subject = { ticketId: number } | { reviewId: number }

const CHANGE_STATES: Record<WalkthroughChange['state'], string> = {
  queued: 'Queued',
  running: 'Running',
  checking: 'Checking',
  ready: 'Ready for you',
  approved: 'Approved',
  rejected: 'Rejected',
  failed: 'Failed',
  cancelled: 'Cancelled',
  dropped: 'Dropped',
  posted: 'Draft comment added',
  deleted: 'Deleted'
}

const changeNumber = (id: string): string => id.replace(/^c/, '')

/** A ticket's or a review's latest walkthrough, refreshed as it changes. */
export function useWalkthrough(subject: Subject): { view: WalkthroughView | null | undefined; error: string | null } {
  const [view, setView] = useState<WalkthroughView | null>()
  const [error, setError] = useState<string | null>(null)
  const key = 'ticketId' in subject ? `t${subject.ticketId}` : `r${subject.reviewId}`
  useEffect(() => {
    let cancelled = false
    const load = (): void => {
      window.eregion.getWalkthrough(subject).then(
        (result) => !cancelled && (setView(result), setError(null)),
        (caught: unknown) => !cancelled && setError(errorMessage(caught))
      )
    }
    load()
    const off = window.eregion.onEvent((event) => {
      if (event.type !== 'walkthrough-changed') return
      if ('ticketId' in subject ? event.ticketId === subject.ticketId : event.reviewId === subject.reviewId) load()
    })
    return () => {
      cancelled = true
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return { view, error }
}

/** Interactive review: a ticket's stage (or a CI fix waiting to be pushed), or a colleague's PR. */
export function Walkthrough({ subject, crew }: { subject: Subject; crew: CrewMember[] }): ReactElement | null {
  const { view, error } = useWalkthrough(subject)
  if (error) return <span className="error-text">{error}</span>
  if (view === undefined) return <span className="muted">Loading…</span>
  if (view === null) return 'ticketId' in subject ? <GettingReady view={null} crew={crew} /> : null
  if (view.state === 'preparing') return <GettingReady view={view} crew={crew} />
  if (view.state === 'failed')
    return (
      <section className="panel" aria-label="Walkthrough">
        <h2 style={{ fontSize: 17 }}>The walkthrough ended</h2>
        <span className="muted">{view.note ?? 'It stopped before it was ready.'}</span>
      </section>
    )
  if (view.state === 'finished') return <Finished view={view} />
  return <Open view={view} crew={crew} />
}

function GettingReady({ view, crew }: { view: WalkthroughView | null; crew: CrewMember[] }): ReactElement {
  const run = useRun(view?.guideRunId ?? null)
  const member = crew.find((item) => item.name === view?.guideName)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <section className="panel" aria-label="Getting ready">
        <h2 style={{ fontSize: 17 }}>Getting ready</h2>
        <span className="muted">
          {view ? `${view.guideName} is reading the change and writing the walkthrough: the outline of every stop, and the first stops in full. The rest are written as you listen.` : 'Setting up the walkthrough.'}
        </span>
      </section>
      {view && <SessionPanel crew={member} view={run} stageLabel="Getting ready" minHeight={320} placeholder={<span>Starting…</span>} />}
    </div>
  )
}

function Finished({ view }: { view: WalkthroughView }): ReactElement {
  const stops = view.walkthrough?.stops ?? []
  const made = view.changes.filter((change) => change.state === 'approved')
  const other = view.changes.filter((change) => change.state !== 'approved')
  return (
    <section className="panel" aria-label="Walkthrough finished">
      <h2 style={{ fontSize: 17 }}>Walkthrough finished</h2>
      <span>
        {view.seen.length} of {stops.length} stops heard. {made.length === 0 ? 'No changes made.' : `${made.length} ${made.length === 1 ? 'change' : 'changes'} committed: ${made.map((change) => change.summary).join('; ')}.`}
      </span>
      {other.length > 0 && <span className="muted">Not made: {other.map((change) => `change ${changeNumber(change.id)} (${CHANGE_STATES[change.state].toLowerCase()})`).join(', ')}.</span>}
      {view.note && <span className="muted">{view.note}</span>}
    </section>
  )
}

interface Line {
  key: string
  text: string
  range?: number
  part: 'summary' | 'beat' | 'why' | 'note'
}

function linesFor(view: WalkthroughView, stop: WalkthroughStop, first: boolean): Line[] {
  const lines: Line[] = []
  if (first && view.walkthrough?.summary) lines.push({ key: `${stop.id}:summary`, text: view.walkthrough.summary, part: 'summary' })
  stopScript(stop).forEach((line, index) => lines.push({ key: `${stop.id}:${index}`, text: line.text, range: line.range, part: line.part }))
  return lines
}

/** Whether a key press is for something you're typing in, or the code editor: the walkthrough's keys leave it alone. */
function typing(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element) return false
  return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable || Boolean(element.closest('.monaco-editor, .er-terminal'))
}

function Open({ view, crew }: { view: WalkthroughView; crew: CrewMember[] }): ReactElement {
  const voice = useVoice()
  const stops = useMemo(() => view.walkthrough?.stops ?? [], [view.walkthrough])
  const [index, setIndex] = useState(() => Math.max(0, stops.findIndex((stop) => stop.id === view.stopId)))
  const stop = stops[Math.min(index, stops.length - 1)] as WalkthroughStop | undefined
  const [lineAt, setLineAt] = useState(0)
  const [playing, setPlaying] = useState(false)
  // The stop's reading reached its end, so "go on" moves to the next stop rather than starting this one again.
  const [heard, setHeard] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const written = stop ? isWritten(stop) : false
  const lines = useMemo(() => (stop ? linesFor(view, stop, index === 0 && !view.seen.length) : []), [view, stop, index])
  const line = lines[Math.min(lineAt, Math.max(lines.length - 1, 0))]
  const range = stop && line?.range !== undefined ? stop.ranges[line.range] : stop?.ranges[0]
  const diffSubject = stop?.change && view.changes.some((change) => change.id === stop.change && change.repos.length > 0) ? `${view.subject}:${stop.change}` : view.subject
  const [repos, setRepos] = useState<RepoDiff[]>([])
  const [diffError, setDiffError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    window.eregion.getWalkthroughDiff(diffSubject).then(
      (result) => !cancelled && (setRepos(result), setDiffError(null)),
      (caught: unknown) => !cancelled && setDiffError(errorMessage(caught))
    )
    return () => {
      cancelled = true
    }
  }, [diffSubject])
  const run = useRun(view.guideRunId)
  const guide = crew.find((member) => member.name === view.guideName)
  const change = stop?.change ? view.changes.find((item) => item.id === stop.change) : undefined

  // The Qwen voice takes a while to load: it starts when the walkthrough opens, once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => voice.warm(), [])

  const goTo = useCallback(
    (next: number, keepPlaying = true): void => {
      if (next < 0 || next >= stops.length) return
      voice.stopSpeaking()
      setIndex(next)
      setLineAt(0)
      setHeard(false)
      setPlaying(keepPlaying)
      void window.eregion.moveWalkthrough(view.id, stops[next].id).catch((caught: unknown) => setNotice(errorMessage(caught)))
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stops, view.id]
  )

  // Reading: from the line you're on to the end of the stop, then on to the next stop while you're listening.
  const reading = useRef<string | null>(null)
  useEffect(() => {
    if (!playing || !stop || !written) return
    const token = `${stop.id}:${lineAt}:${lines.length}`
    if (reading.current === token) return
    reading.current = token
    const from = lineAt
    voice.speakLines(
      lines.slice(from).map((item) => ({ key: item.key, text: item.text })),
      {
        onStart: (key) => {
          const at = lines.findIndex((item) => item.key === key)
          if (at >= 0) {
            reading.current = `${stop.id}:${at}:${lines.length}`
            setLineAt(at)
          }
        },
        onDone: () => {
          reading.current = null
          setHeard(true)
          // A change waiting for you, or the last stop: stay here.
          const waiting = change?.state === 'ready' || change?.state === 'failed'
          if (!waiting && index + 1 < stops.length) goTo(index + 1)
          else setPlaying(false)
        }
      }
    )
    // Each line that starts being heard moves lineAt on and marks itself as being read, so this only starts reading
    // again when you play, pick a line, or arrive at a stop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, stop?.id, written, lineAt, lines.length])

  const pause = (): void => {
    voice.stopSpeaking()
    reading.current = null
    setPlaying(false)
  }
  const play = (): void => {
    reading.current = null
    if (heard) {
      setLineAt(0)
      setHeard(false)
    }
    setPlaying(true)
  }

  const act = useAction(async (action: () => Promise<void>) => action())
  const changeAction = (kind: 'approve' | 'reject' | 'cancel' | 'drop', id: string): void => {
    const call = { approve: window.eregion.approveWalkthroughChange, reject: window.eregion.rejectWalkthroughChange, cancel: window.eregion.cancelWalkthroughChange, drop: window.eregion.dropWalkthroughChange }[kind]
    void act.run(() => call(view.id, id))
  }

  const where = (): string => {
    if (!stop) return 'At the start'
    const place = range ? ` (${range.repo}/${range.path}, lines ${range.start} to ${range.end})` : ''
    return `Stop ${index + 1} of ${stops.length}: ${stop.title}${place}. Reading: "${line?.text ?? ''}"`
  }

  /** What you said or typed: moving around is done here and now; anything else goes to the guide. */
  const route = async (text: string, dictated: boolean): Promise<void> => {
    const command = walkthroughCommand(text)
    setNotice(null)
    if (!command) {
      pause()
      await window.eregion.sayToGuide(view.id, text, dictated, where())
      return
    }
    switch (command.type) {
      case 'next':
        if (heard || !playing) goTo(index + 1)
        else play()
        return
      case 'resume':
        if (heard) goTo(index + 1)
        else play()
        return
      case 'previous':
        goTo(index - 1)
        return
      case 'repeat':
        voice.stopSpeaking()
        reading.current = null
        setLineAt(0)
        setHeard(false)
        setPlaying(true)
        return
      case 'pause':
        pause()
        return
      case 'skip-tests': {
        const next = stops.findIndex((item, at) => at > index && !isTestStop(item))
        if (next >= 0) goTo(next)
        return
      }
      case 'go-to-stop':
        if (command.stop >= 1 && command.stop <= stops.length) goTo(command.stop - 1)
        else setNotice(`There's no stop ${command.stop}.`)
        return
      case 'go-to-file': {
        const found = stopForName(stops, command.name)
        if (found >= 0) goTo(found)
        else {
          pause()
          await window.eregion.sayToGuide(view.id, text, dictated, where())
        }
        return
      }
      case 'cancel-change': {
        const latest = [...view.changes].reverse().find((item) => item.state === 'queued' || item.state === 'running')
        if (latest) changeAction('cancel', latest.id)
        else setNotice('No change is being made.')
        return
      }
      case 'approve':
      case 'reject':
        if (change && (change.state === 'ready' || (command.type === 'reject' && change.state === 'approved'))) changeAction(command.type, change.id)
        else setNotice('Go to a change to approve or reject it.')
        return
    }
  }

  // Keys: Space pauses and plays, the arrows move between stops, Escape stops reading.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (typing(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === ' ') {
        event.preventDefault()
        if (playing) pause()
        else play()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        goTo(index + 1, playing)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goTo(index - 1, playing)
      } else if (event.key === 'Escape' && voice.speaking) {
        pause()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const blocker = finishBlocker(view)
  const finish = useAction(async (options: { dropFix?: boolean }) => {
    pause()
    await window.eregion.finishWalkthrough(view.id, options)
  })
  const running = view.changes.filter((item) => item.state === 'queued' || item.state === 'running' || item.state === 'checking').length
  const ready = view.changes.filter((item) => item.state === 'ready').length
  const thinking = Boolean(stop && (!written || view.writing.includes(stop.id))) || (playing && written && !voice.speaking && lineAt === 0 && !heard)

  if (!stop) return <span className="muted">This walkthrough has no stops.</span>

  const aside = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 2px 12px' }}>
      <span className="muted" style={{ fontSize: 12.5 }}>
        Stop {index + 1} of {stops.length}
        {stop.skim ? ' · skim' : ''}
      </span>
      {view.changedBy[stop.id] && <Chip tone="info">Changed by change {changeNumber(view.changedBy[stop.id])}. Covered at the end.</Chip>}
      {!written && <span className="muted">Thinking… {view.guideName} is writing this stop.</span>}
      <div aria-label="What's being read" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {lines
          .filter((item) => item.part === 'summary' || item.part === 'beat')
          .map((item) => {
            const at = lines.indexOf(item)
            return (
              <button
                key={item.key}
                type="button"
                title="Read from here"
                onClick={() => {
                  voice.stopSpeaking()
                  reading.current = null
                  setLineAt(at)
                  setHeard(false)
                }}
                style={{ display: 'block', textAlign: 'left', fontWeight: at === lineAt ? 600 : 400, fontStyle: item.part === 'summary' ? 'italic' : undefined, color: 'inherit', background: 'none', border: 0, borderLeft: `3px solid ${at === lineAt ? '#ffc45c' : 'transparent'}`, padding: '0 0 0 8px', cursor: 'pointer', font: 'inherit', lineHeight: 1.45 }}
              >
                {item.text}
              </button>
            )
          })}
      </div>
      {stop.why && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ fontSize: 13 }}>Why</strong>
          <span style={{ fontWeight: lines[lineAt]?.part === 'why' ? 600 : 400 }}>{stop.why.text}</span>
          {stop.why.unexplained ? (
            <span className="muted" style={{ fontSize: 12.5 }}>
              No reason found in the ticket's files.
            </span>
          ) : (
            <Sources sources={stop.why.sources} view={view} />
          )}
        </div>
      )}
      {stop.notes && stop.notes.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ fontSize: 13 }}>Worth knowing</strong>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {stop.notes.map((note, at) => (
              <li key={at} style={{ fontWeight: line?.part === 'note' && line.key === `${stop.id}:${stopScript(stop).findIndex((item) => item.part === 'note' && item.index === at)}` ? 600 : 400 }}>
                {note}
              </li>
            ))}
          </ul>
        </div>
      )}
      {change && <ChangeCard change={change} view={view} onAction={changeAction} />}
      {view.changes.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ fontSize: 13 }}>{view.kind === 'pr' ? 'Comments' : 'Changes'}</strong>
          {view.changes.map((item) => (
            <div key={item.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" disabled={!stops.some((other) => other.id === item.id)} onClick={() => goTo(stops.findIndex((other) => other.id === item.id), false)}>
                {changeNumber(item.id)}
              </button>
              <span style={{ flex: 1, minWidth: 120 }}>{item.summary}</span>
              <Chip tone={item.state === 'failed' ? 'forge' : item.state === 'ready' ? 'info' : 'neutral'}>{CHANGE_STATES[item.state]}</Chip>
              {(item.state === 'queued' || item.state === 'running') && (
                <button type="button" className="er-btn er-btn-sm" onClick={() => changeAction('cancel', item.id)}>
                  Cancel
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {act.error && <span className="error-text">{act.error}</span>}
      <SessionPanel
        crew={guide}
        view={run}
        stageLabel={`Talk to ${view.guideName}`}
        minHeight={440}
        onSend={route}
        speakReplies="sent"
        sendHint={`Ask ${view.guideName} about this stop, or say "next", "back", "repeat that"`}
        placeholder={<span>Ask about anything you see.</span>}
      />
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div role="toolbar" aria-label="Walkthrough" className="panel" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: 10, flexWrap: 'wrap', padding: '10px 14px' }}>
        <button type="button" className="er-btn er-btn-sm er-btn-ghost" aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)} title="All stops">
          Stop {index + 1} of {stops.length} · {stop.title}
        </button>
        <button type="button" className="er-btn er-btn-sm" onClick={() => goTo(index - 1, playing)} disabled={index === 0} aria-label="Previous stop">
          ‹
        </button>
        <button type="button" className="er-btn er-btn-sm" onClick={() => goTo(index + 1, playing)} disabled={index + 1 >= stops.length} aria-label="Next stop">
          ›
        </button>
        <button type="button" className="er-btn er-btn-sm er-btn-primary" onClick={() => (playing ? pause() : play())} disabled={!written}>
          {playing ? 'Pause' : heard ? 'Play again' : 'Play'}
        </button>
        {thinking && <StatusPill status="running">Thinking…</StatusPill>}
        <div style={{ flex: 1 }} />
        {view.changes.length > 0 && view.kind !== 'pr' && (
          <Chip tone="neutral">
            Changes: {running} running, {ready} for you
          </Chip>
        )}
        {view.kind === 'ci-fix' ? (
          <>
            <button type="button" className="er-btn er-btn-sm er-btn-primary" disabled={finish.pending || Boolean(blocker)} title={blocker?.reason} onClick={() => void finish.run({})}>
              Push the fix
            </button>
            <button type="button" className="er-btn er-btn-sm" disabled={finish.pending || running > 0} onClick={() => window.confirm('Throw this fix away? Nothing is pushed, and the ticket stops for you.') && void finish.run({ dropFix: true })}>
              Drop the fix
            </button>
          </>
        ) : (
          <button type="button" className="er-btn er-btn-sm er-btn-primary" disabled={finish.pending || Boolean(blocker)} title={blocker?.reason} onClick={() => void finish.run({})}>
            Finish
          </button>
        )}
      </div>
      {blocker && (
        <span className="muted" style={{ fontSize: 13 }}>
          {blocker.reason}.{' '}
          {blocker.stopId && stops.some((item) => item.id === blocker.stopId) && (
            <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => goTo(stops.findIndex((item) => item.id === blocker.stopId), false)}>
              Go to it
            </button>
          )}
        </span>
      )}
      {(finish.error || notice || diffError) && <span className="error-text">{finish.error ?? notice ?? diffError}</span>}
      {view.note && <span className="muted" style={{ fontSize: 13 }}>{view.note}</span>}
      {listOpen && (
        <ol aria-label="Stops" className="panel" style={{ margin: 0, padding: '10px 14px 10px 34px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {stops.map((item, at) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => {
                  setListOpen(false)
                  goTo(at, false)
                }}
                style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', font: 'inherit', fontWeight: at === index ? 600 : 400, textAlign: 'left' }}
              >
                {view.seen.includes(item.id) ? '✓ ' : ''}
                {item.title}
                {item.skim ? ' (skim)' : ''}
                {!isWritten(item) ? ' · not written yet' : ''}
              </button>
            </li>
          ))}
        </ol>
      )}
      <DiffView subject={diffSubject} repos={repos} aside={aside} asideLabel="Walkthrough" asideOpen highlight={range ? { repo: range.repo, path: range.path, start: range.start, end: range.end } : null} navigation={view.kind === 'pr'} />
    </div>
  )
}

function Sources({ sources, view }: { sources: Source[]; view: WalkthroughView }): ReactElement {
  const [open, setOpen] = useState<number | null>(null)
  const detail = open === null ? null : sourceDetail(sources[open], view.sources)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {sources.map((source, at) => (
          <button key={at} type="button" className="er-btn er-btn-sm er-btn-ghost" aria-pressed={open === at} onClick={() => setOpen(open === at ? null : at)}>
            {sourceLabel(source)}
          </button>
        ))}
      </div>
      {detail && (
        <blockquote className="muted" style={{ margin: 0, paddingLeft: 10, borderLeft: '3px solid var(--aqua-50)', fontSize: 13 }}>
          {detail}
        </blockquote>
      )}
    </div>
  )
}

function ChangeCard({ change, view, onAction }: { change: WalkthroughChange; view: WalkthroughView; onAction: (kind: 'approve' | 'reject' | 'cancel' | 'drop', id: string) => void }): ReactElement {
  const [note, setNote] = useState('')
  const retry = useAction(() => window.eregion.retryWalkthroughChange(view.id, change.id, note))
  return (
    <section className="panel" aria-label={`Change ${changeNumber(change.id)}`} style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <strong>
        Change {changeNumber(change.id)}: {change.summary}
      </strong>
      {change.specChange.map((item) => (
        <span key={item.id} className="muted" style={{ fontSize: 13 }}>
          {item.id} becomes: {item.wording}
        </span>
      ))}
      <span className="muted" style={{ fontSize: 13 }}>
        {CHANGE_STATES[change.state]}
        {change.note ? `: ${change.note}` : ''}
      </span>
      {change.state === 'ready' && (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="er-btn er-btn-sm er-btn-primary" onClick={() => onAction('approve', change.id)}>
            Approve
          </button>
          <button type="button" className="er-btn er-btn-sm" onClick={() => onAction('reject', change.id)}>
            Reject
          </button>
        </div>
      )}
      {change.state === 'approved' && (
        <div>
          <button type="button" className="er-btn er-btn-sm" onClick={() => onAction('reject', change.id)}>
            Reject after all
          </button>
        </div>
      )}
      {change.state === 'failed' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <textarea className="er-input" rows={2} placeholder="A note for the next try (optional)" value={note} onChange={(event) => setNote(event.target.value)} />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="er-btn er-btn-sm er-btn-primary" disabled={retry.pending} onClick={() => void retry.run()}>
              Try again
            </button>
            <button type="button" className="er-btn er-btn-sm" onClick={() => onAction('drop', change.id)}>
              Drop
            </button>
          </div>
          {retry.error && <span className="error-text">{retry.error}</span>}
        </div>
      )}
      <span className="muted" style={{ fontSize: 12.5 }}>
        Nothing is committed to the ticket branch until you approve it and finish the walkthrough.
      </span>
    </section>
  )
}
