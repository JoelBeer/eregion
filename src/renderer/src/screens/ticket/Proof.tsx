import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { diffLines, type Check, type EvidenceFile, type ParsedChecks, type Proof, type ProofCheck } from '@shared/proof'
import { StatusPill } from '../../components/ui'
import { errorMessage } from '../../hooks'
import { skim, useSkim } from '../../skim'

/** Loads one evidence file (a saved response, a video, a screenshot) when its card needs it. */
function useEvidence(ticketId: number, path: string | null): { file: EvidenceFile | null; error: string | null; loading: boolean } {
  const [file, setFile] = useState<EvidenceFile | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setFile(null)
    setError(null)
    if (!path) return
    let cancelled = false
    window.eregion.getProofFile(ticketId, path).then(
      (result) => !cancelled && setFile(result),
      (caught: unknown) => !cancelled && setError(errorMessage(caught))
    )
    return () => {
      cancelled = true
    }
  }, [ticketId, path])
  return { file, error, loading: Boolean(path) && !file && !error }
}

/** How many things a JSON value holds, for a folded line: "6 items", "3 keys". */
function size(value: unknown): string {
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? 'item' : 'items'}`
  const keys = Object.keys(value as object).length
  return `${keys} ${keys === 1 ? 'key' : 'keys'}`
}

/**
 * JSON set out for reading: every object and list folds, so a long response opens to what you care about.
 * The first two levels start open; lists longer than a few items start folded past that.
 */
function JsonNode({ name, value, depth, last }: { name: string | null; value: unknown; depth: number; last: boolean }): ReactElement {
  const container = value !== null && typeof value === 'object'
  const entries: [string | null, unknown][] = container ? (Array.isArray(value) ? value.map((item) => [null, item]) : Object.entries(value as object)) : []
  const [open, setOpen] = useState(depth < 2 && entries.length <= 20)
  const key = name === null ? null : <span className="er-json-key">"{name}": </span>
  const comma = last ? '' : ','
  if (!container) {
    const kind = value === null ? 'null' : typeof value
    return (
      <div className="er-json-line">
        {key}
        <span className={`er-json-${kind}`}>{typeof value === 'string' ? JSON.stringify(value) : String(value)}</span>
        {comma}
      </div>
    )
  }
  const [start, end] = Array.isArray(value) ? ['[', ']'] : ['{', '}']
  if (entries.length === 0) {
    return (
      <div className="er-json-line">
        {key}
        {start}
        {end}
        {comma}
      </div>
    )
  }
  return (
    <div className="er-json-block">
      <button type="button" className="er-json-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`er-chevron${open ? ' open' : ''}`} aria-hidden>
          ›
        </span>
        {key}
        {start}
        {!open && (
          <>
            <span className="er-json-size"> {size(value)} </span>
            {end}
            {comma}
          </>
        )}
      </button>
      {open && (
        <>
          <div className="er-json-children">
            {entries.map(([childName, child], index) => (
              <JsonNode key={childName ?? index} name={childName} value={child} depth={depth + 1} last={index === entries.length - 1} />
            ))}
          </div>
          <div className="er-json-line">
            {end}
            {comma}
          </div>
        </>
      )}
    </div>
  )
}

/** A saved response: folding JSON when it is JSON, plain text otherwise. */
function ResponseView({ text }: { text: string }): ReactElement {
  let parsed: unknown
  let isJson = true
  try {
    parsed = JSON.parse(text)
  } catch {
    isJson = false
  }
  if (!isJson || parsed === null || typeof parsed !== 'object') return <pre className="er-proof-code">{text || '(empty response)'}</pre>
  return (
    <div className="er-proof-code er-json">
      <JsonNode name={null} value={parsed} depth={0} last />
    </div>
  )
}

/** What the base branch returned beside what the ticket returns, line by line, with what changed marked. */
function BeforeAfter({ before, after }: { before: string; after: string }): ReactElement {
  const lines = diffLines(before, after)
  const changed = lines.filter((line) => line.kind !== 'same').length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span className="muted" style={{ fontSize: 13 }}>
        {changed === 0 ? 'The response is the same before and after.' : `${lines.filter((line) => line.kind === 'removed').length} lines only before, ${lines.filter((line) => line.kind === 'added').length} only after.`}
      </span>
      <div className="er-proof-sides">
        {(['removed', 'added'] as const).map((side) => (
          <div key={side} className="er-proof-side">
            <span className="label">{side === 'removed' ? 'Before · base branch' : 'After · this ticket'}</span>
            <div className="er-proof-code er-proof-diff">
              <div>
                {lines.map((line, index) => (
                  // A line only the other side has leaves a gap here, which keeps the two columns level.
                  <div key={index} className={line.kind === 'same' ? undefined : line.kind === side ? side : 'gap'}>
                    {line.kind === 'same' || line.kind === side ? line.text || ' ' : ' '}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function Copy({ text }: { text: string }): ReactElement {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="er-btn er-btn-sm"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

function Missing({ what, file, error, loading }: { what: string; file: EvidenceFile | null; error: string | null; loading: boolean }): ReactElement | null {
  if (loading) return <span className="muted">Loading {what}…</span>
  if (error) return <span className="error-text">{error}</span>
  if (file?.problem) return <span className="muted">{file.problem}</span>
  return null
}

/** An API check's evidence: the command, the status, and the response, compared with the base branch's when there is one. */
function ApiEvidence({ ticketId, entry }: { ticketId: number; entry: ProofCheck }): ReactElement {
  const after = useEvidence(ticketId, entry.after)
  const before = useEvidence(ticketId, entry.before)
  const [view, setView] = useState<'response' | 'compare'>('response')
  const canCompare = Boolean(before.file?.text !== null && before.file && after.file?.text !== null && after.file)
  const ok = entry.status !== null && entry.status >= 200 && entry.status < 400
  return (
    <>
      {entry.command && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <pre className="er-proof-code er-proof-command">{entry.command}</pre>
          <Copy text={entry.command} />
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {entry.status !== null && <StatusPill status={ok ? 'passed' : 'failed'}>{entry.status}</StatusPill>}
        {entry.timeMs !== null && <span className="muted mono">{Math.round(entry.timeMs)} ms</span>}
        <div style={{ flex: 1 }} />
        {entry.before ? (
          <div role="group" aria-label="What to show" style={{ display: 'flex', gap: 4 }}>
            <button type="button" className={`er-btn er-btn-sm${view === 'response' ? ' er-btn-primary' : ''}`} onClick={() => setView('response')}>
              Response
            </button>
            <button type="button" className={`er-btn er-btn-sm${view === 'compare' ? ' er-btn-primary' : ''}`} onClick={() => setView('compare')} disabled={!canCompare}>
              Before and after
            </button>
          </div>
        ) : (
          <span className="muted" style={{ fontSize: 13 }}>
            No before recorded
          </span>
        )}
      </div>
      <Missing what="the response" {...after} />
      {view === 'compare' && canCompare ? (
        <BeforeAfter before={before.file?.text ?? ''} after={after.file?.text ?? ''} />
      ) : (
        after.file?.text !== null && after.file && <ResponseView text={after.file.text ?? ''} />
      )}
      {view === 'compare' && <Missing what="the earlier response" {...before} />}
    </>
  )
}

/**
 * A data: URL as a blob: URL. The page's content policy lets video play from blob: but not from data:, so a
 * recording is turned into a blob here and let go of when the card closes.
 */
function useBlobUrl(dataUrl: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!dataUrl) {
      setUrl(null)
      return
    }
    const comma = dataUrl.indexOf(',')
    const mime = dataUrl.slice(5, comma).replace(/;base64$/, '')
    const binary = atob(dataUrl.slice(comma + 1))
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    const created = URL.createObjectURL(new Blob([bytes], { type: mime }))
    setUrl(created)
    return () => URL.revokeObjectURL(created)
  }, [dataUrl])
  return url
}

/** A UI check's evidence: the recording, playable in place, with the end screenshot as its poster. */
function UiEvidence({ ticketId, entry }: { ticketId: number; entry: ProofCheck }): ReactElement {
  const video = useEvidence(ticketId, entry.video)
  const screenshot = useEvidence(ticketId, entry.screenshot)
  const videoUrl = useBlobUrl(video.file?.dataUrl)
  return (
    <>
      {entry.video && <Missing what="the recording" {...video} />}
      {video.file?.dataUrl ? (
        videoUrl && <video className="er-proof-media" controls preload="metadata" src={videoUrl} poster={screenshot.file?.dataUrl ?? undefined} aria-label={`Recording of ${entry.id}`} />
      ) : (
        screenshot.file?.dataUrl && <img className="er-proof-media" src={screenshot.file.dataUrl} alt={`The page at the end of ${entry.id}`} />
      )}
      {!entry.video && entry.screenshot && (
        <span className="muted" style={{ fontSize: 13 }}>
          No recording was saved for this check, only the end screenshot.
        </span>
      )}
      {!video.file?.dataUrl && entry.screenshot && <Missing what="the screenshot" {...screenshot} />}
    </>
  )
}

const RESULT: Record<ProofCheck['result'], { status: 'passed' | 'failed' | 'neutral'; label: string }> = {
  pass: { status: 'passed', label: 'Pass' },
  fail: { status: 'failed', label: 'Fail' },
  skipped: { status: 'neutral', label: 'Not run' }
}

/** One check and its evidence: what it was meant to prove, what was found, and the response or recording that shows it. */
function ProofCard({ ticketId, check, entry, startOpen }: { ticketId: number; check: Check | undefined; entry: ProofCheck | undefined; startOpen: boolean }): ReactElement {
  const [open, setOpen] = useState(startOpen)
  const skimming = useSkim().on
  const words = (text: string): ReactNode => (skimming ? skim(text) : text)
  const id = check?.id ?? entry?.id ?? ''
  const kind = entry?.kind ?? check?.kind
  return (
    <article className={`panel er-proof-card${entry ? ` ${entry.result}` : ''}`} aria-label={`Check ${id}`}>
      <button type="button" className="er-output-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`er-chevron${open ? ' open' : ''}`} aria-hidden>
          ›
        </span>
        <span className="mono" style={{ fontWeight: 600 }}>
          {id}
        </span>
        <span style={{ fontWeight: 600, textAlign: 'left' }}>{check?.title ?? 'A check that is not in checks.md'}</span>
        {kind && <span className="er-proof-kind">{kind === 'api' ? 'API' : 'UI'}</span>}
        {entry ? <StatusPill status={RESULT[entry.result].status}>{RESULT[entry.result].label}</StatusPill> : <StatusPill status="neutral">Not proved yet</StatusPill>}
        {check && check.covers.length > 0 && <span className="muted mono">covers {check.covers.join(', ')}</span>}
      </button>
      {open && (
        <>
          {check && (
            <dl className="er-proof-ask">
              <dt>Do</dt>
              <dd>{words(check.do)}</dd>
              <dt>Expect</dt>
              <dd>{words(check.expect)}</dd>
              {check.before && (
                <>
                  <dt>Before</dt>
                  <dd>{words(check.before)}</dd>
                </>
              )}
            </dl>
          )}
          {entry && (
            <div className={`er-proof-note ${entry.result}`}>
              <span className="label">Found</span>
              <span>{words(entry.note)}</span>
            </div>
          )}
          {entry && entry.result !== 'skipped' && (entry.kind === 'api' ? <ApiEvidence ticketId={ticketId} entry={entry} /> : <UiEvidence ticketId={ticketId} entry={entry} />)}
        </>
      )}
    </article>
  )
}

/**
 * A ticket's proof of work: one card per check from checks.md, with the Prove stage's result and evidence once it
 * has run. Failed checks open by themselves; `compact` keeps every card folded (above Check it yourself).
 */
export function ProofCards({ ticketId, checks, proof, compact = false }: { ticketId: number; checks: ParsedChecks | null; proof: Proof | null; compact?: boolean }): ReactElement | null {
  const ids = [...new Set([...(checks?.checks.map((check) => check.id) ?? []), ...(proof?.checks.map((entry) => entry.id) ?? [])])]
  if (ids.length === 0) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {ids.map((id, index) => {
        const entry = proof?.checks.find((item) => item.id === id)
        return <ProofCard key={id} ticketId={ticketId} check={checks?.checks.find((item) => item.id === id)} entry={entry} startOpen={!compact && (entry ? entry.result === 'fail' || index === 0 : false)} />
      })}
    </div>
  )
}

/** The headline over the cards: how many checks passed, failed and weren't run. */
export function proofSummary(proof: Proof): string {
  const count = (result: ProofCheck['result']): number => proof.checks.filter((entry) => entry.result === result).length
  const parts = [`${count('pass')} of ${proof.checks.length} passed`]
  if (count('fail') > 0) parts.push(`${count('fail')} failed`)
  if (count('skipped') > 0) parts.push(`${count('skipped')} not run`)
  return parts.join(' · ')
}
