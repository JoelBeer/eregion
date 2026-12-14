import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { CreatedTag, GitRefs, TagCheck } from '@shared/git'
import { familyTags, highestTag, nextVersions, parseTag } from '@shared/tags'
import { errorMessage } from '../../hooks'
import { Modal, paletteStyle, short } from './parts'

/**
 * Tag this commit: a family (the release family first, or a new one typed in), a name filled with the next
 * version, an optional message, and what the tag means before it's made (previous tag, order, the workflows a
 * push starts, whether the commit is on GitHub). Push to GitHub is on when there's an origin.
 */
export function TagDialog({ refs, sha, subject, onClose, onDone }: { refs: GitRefs; sha: string; subject: string; onClose: () => void; onDone: (message: string) => void }): ReactElement {
  const names = useMemo(() => refs.tags.map((tag) => tag.name), [refs.tags])
  const versioned = refs.families.filter((family) => familyTags(names, family.family).length > 0)
  const firstFamily = refs.releaseFamily ?? versioned[0]?.family ?? null
  const suggest = (family: string | null): string => {
    const highest = family ? highestTag(names, family) : null
    return highest ? (nextVersions(highest).patch ?? nextVersions(highest).minor ?? '') : 'v1.0.0'
  }
  const [family, setFamily] = useState<string | null>(firstFamily)
  const [name, setName] = useState(() => suggest(firstFamily))
  const [message, setMessage] = useState('')
  const [push, setPush] = useState(true)
  const [release, setRelease] = useState(false)
  const [check, setCheck] = useState<TagCheck | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [created, setCreated] = useState<CreatedTag | null>(null)
  const [error, setError] = useState<string | null>(null)

  const highest = family ? highestTag(names, family) : null
  const next = highest ? nextVersions(highest) : null

  // Checked as you type, a moment after you stop.
  useEffect(() => {
    if (!name.trim()) {
      setCheck(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      window.eregion.checkTag(refs.repoId, sha, name.trim()).then(
        (result) => {
          if (cancelled) return
          setCheck(result)
          setCheckError(null)
          if (!result.hasOrigin) setPush(false)
        },
        (caught: unknown) => !cancelled && setCheckError(errorMessage(caught))
      )
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [refs.repoId, sha, name])

  const create = async (): Promise<void> => {
    setPending(true)
    setError(null)
    try {
      const result = await window.eregion.createTag(refs.repoId, { sha, name: name.trim(), message, push: push && Boolean(check?.hasOrigin), release: push && release })
      if (result.pushError || result.releaseError) setCreated(result)
      else onDone(result.releaseUrl ? `Tagged ${short(sha)} ${result.name}, pushed it and made a GitHub release` : result.pushed ? `Tagged ${short(sha)} ${result.name} and pushed it` : `Tagged ${short(sha)} ${result.name}`)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setPending(false)
    }
  }

  if (created) {
    return (
      <Modal label="Tag made" onClose={() => onDone(`Tagged ${short(sha)} ${created.name}`)}>
        <h2 style={{ fontSize: 17 }}>{created.name} is tagged here</h2>
        {created.pushError ? (
          <>
            <span>It wasn't pushed. Git said:</span>
            <pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: 0, padding: 10, borderRadius: 8, background: 'var(--surface-25)', fontSize: 12.5 }}>
              {created.pushError}
            </pre>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="er-btn er-btn-primary"
                disabled={pending}
                onClick={() => {
                  setPending(true)
                  window.eregion
                    .pushTag(refs.repoId, created.name)
                    .then(() => onDone(`Pushed ${created.name}`))
                    .catch((caught: unknown) => setCreated({ ...created, pushError: errorMessage(caught) }))
                    .finally(() => setPending(false))
                }}
              >
                Try again
              </button>
              <button
                type="button"
                className="er-btn er-btn-ghost"
                disabled={pending}
                onClick={() =>
                  void window.eregion
                    .deleteTags(refs.repoId, [created.name], false)
                    .then(() => onDone(`Deleted ${created.name}`))
                    .catch((caught: unknown) => setError(errorMessage(caught)))
                }
              >
                Delete local tag
              </button>
            </div>
          </>
        ) : (
          <>
            <span>It's pushed, but the GitHub release wasn't made:</span>
            <pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: 0, padding: 10, borderRadius: 8, background: 'var(--surface-25)', fontSize: 12.5 }}>
              {created.releaseError}
            </pre>
            <span>
              <button type="button" className="er-btn" onClick={() => onDone(`Tagged and pushed ${created.name}`)}>
                Close
              </button>
            </span>
          </>
        )}
        {error && <span className="error-text">{error}</span>}
      </Modal>
    )
  }

  const pick = (value: string | null): void => {
    if (value) setName(value)
  }

  return (
    <Modal label="Tag this commit" onClose={onClose} width={600}>
      <h2 style={{ fontSize: 17 }}>Tag this commit</h2>
      <span className="muted" style={{ fontSize: 13, marginTop: -6 }}>
        <span className="mono">{short(sha)}</span> {subject}
      </span>
      {versioned.length > 0 && (
        <div className="field">
          <span className="label">Family</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {versioned.map((item) => (
              <button
                key={item.family}
                type="button"
                aria-pressed={family === item.family}
                onClick={() => {
                  setFamily(item.family)
                  setName(suggest(item.family))
                }}
                style={{ ...paletteStyle(item.colour, family !== item.family), borderRadius: 999, padding: '2px 10px', font: 'inherit', fontFamily: 'var(--font-mono)', fontSize: 12.5, cursor: 'pointer', fontWeight: family === item.family ? 600 : 400 }}
              >
                {item.family}
              </button>
            ))}
            <button
              type="button"
              className="er-btn er-btn-sm er-btn-ghost"
              onClick={() => {
                setFamily(null)
                setName('')
              }}
            >
              New family
            </button>
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor="tag-name">Name</label>
        <input
          id="tag-name"
          className="input mono"
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            const typed = parseTag(event.target.value.trim())
            if (typed.version && refs.families.some((item) => item.family === typed.family)) setFamily(typed.family)
          }}
        />
        {next && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {next.patch && (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => pick(next.patch)}>
                Patch {next.patch}
              </button>
            )}
            {next.minor && (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => pick(next.minor)}>
                Minor {next.minor}
              </button>
            )}
            {next.major && (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => pick(next.major)}>
                Major {next.major}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="field">
        <label htmlFor="tag-message">Message</label>
        <textarea id="tag-message" className="textarea" rows={3} placeholder={name.trim() || 'Optional'} value={message} onChange={(event) => setMessage(event.target.value)} />
      </div>

      {check && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
          {check.problem && <span className="error-text">{check.problem}</span>}
          {check.previous && (
            <span>
              Previous in this family: <span className="mono">{check.previous.name}</span>, {check.previous.count} commit{check.previous.count === 1 ? '' : 's'} before this one.
            </span>
          )}
          {check.notAfter && !check.problem && (
            <span style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--amber-100)', color: 'var(--amber-800)' }}>
              This commit isn't after {check.notAfter}. Tagging it {name.trim()} puts the versions out of order.
            </span>
          )}
        </div>
      )}
      {checkError && <span className="error-text">{checkError}</span>}

      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
        <input type="checkbox" checked={push} disabled={check ? !check.hasOrigin : false} onChange={(event) => setPush(event.target.checked)} />
        Push to GitHub
        {check && !check.hasOrigin && <span className="muted">(this repo has no origin)</span>}
      </label>
      {push && check && check.hasOrigin && !check.problem && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingLeft: 24, fontSize: 13 }}>
          {check.workflows.map((workflow) => (
            <span key={workflow.file}>
              Pushing {name.trim()} starts <span className="mono">{workflow.file}</span>
              {workflow.patterns.length > 0 ? ` (tags: ${workflow.patterns.join(', ')})` : ' (it runs on every push)'}
            </span>
          ))}
          {check.workflows.length === 0 && <span className="muted">No workflow in .github/workflows runs on this tag.</span>}
          {!check.onOrigin && <span style={{ color: 'var(--amber-800)' }}>This commit isn't on GitHub yet. Pushing the tag pushes the commit too.</span>}
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
            <input type="checkbox" checked={release} onChange={(event) => setRelease(event.target.checked)} />
            Also create a GitHub release
            {release && <span className="muted">{check.releaseFrom ? `, with notes from the pull requests since ${check.releaseFrom}` : ', with notes from every pull request'}</span>}
          </label>
        </div>
      )}

      {error && <span className="error-text">{error}</span>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="er-btn er-btn-primary" disabled={pending || !name.trim() || !check || Boolean(check.problem)} onClick={() => void create()}>
          {pending ? 'Tagging…' : push && check?.hasOrigin ? 'Create and push' : 'Create tag'}
        </button>
        <button type="button" className="er-btn er-btn-ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  )
}
