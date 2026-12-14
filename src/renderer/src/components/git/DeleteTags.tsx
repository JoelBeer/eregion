import { useEffect, useState, type ReactElement } from 'react'
import { errorMessage } from '../../hooks'
import { Modal, plural } from './parts'

/**
 * Confirms deleting tags here, with Also delete on GitHub to delete them there too (off unless you tick it). It says
 * which are on GitHub (asked when it opens) and what each choice leaves behind. A whole family asks you to type its
 * name first.
 */
export function DeleteTags({
  repoId,
  repoName,
  names,
  family,
  onClose,
  onDone
}: {
  repoId: number
  repoName: string
  names: string[]
  /** Set when deleting a whole family: you type it to confirm. */
  family?: string | null
  onClose: () => void
  onDone: (message: string) => void
}): ReactElement {
  const [origin, setOrigin] = useState<string[] | null | undefined>(undefined)
  const [originError, setOriginError] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const [fromGitHub, setFromGitHub] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    window.eregion.getOriginTags(repoId).then(
      (found) => !cancelled && setOrigin(found),
      (caught: unknown) => !cancelled && setOriginError(errorMessage(caught))
    )
    return () => {
      cancelled = true
    }
  }, [repoId])

  const onGitHub = origin ? names.filter((name) => origin.includes(name)) : []
  const what = names.length === 1 ? names[0] : `${plural(names.length, 'tag')}${family ? ` in the ${family} family` : ''}`
  // GitHub only has to be checked when deleting there too.
  // The family's … can be typed as three dots.
  const typedFamily = typed.trim().replace(/\.\.\./g, '…')
  const ready = (!fromGitHub || (origin !== undefined && !originError)) && (!family || typedFamily === family)

  const remove = async (): Promise<void> => {
    setPending(true)
    setError(null)
    try {
      const result = await window.eregion.deleteTags(repoId, names, fromGitHub && onGitHub.length > 0)
      if (result.originError) {
        setError(`GitHub refused: ${result.originError}${result.deleted.length > 0 ? `\nDeleted ${plural(result.deleted.length, 'tag')} anyway; the rest are as they were.` : '\nNothing else was deleted.'}`)
        return
      }
      onDone(`Deleted ${what}${result.deletedFromOrigin.length > 0 ? ' here and on GitHub' : onGitHub.length > 0 ? ' here (GitHub still has it; a fetch brings it back)' : ''}`)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setPending(false)
    }
  }

  return (
    <Modal label={`Delete ${what}`} onClose={onClose} width={560}>
      <section style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14, borderRadius: 12, border: '2px solid var(--red-700, #B42318)', background: 'var(--red-100, #FDECEC)' }}>
        <strong>Delete {what} from {repoName}?</strong>
        {names.length > 1 && (
          <div className="mono" style={{ fontSize: 12.5, maxHeight: 160, overflowY: 'auto', display: 'flex', flexWrap: 'wrap', gap: '2px 10px' }}>
            {names.map((name) => (
              <span key={name}>{name}</span>
            ))}
          </div>
        )}
        <span style={{ fontSize: 14 }}>{names.length === 1 ? "It's" : "They're"} deleted from your checkout.</span>
        {origin === undefined && !originError && <span className="muted" style={{ fontSize: 13 }}>Checking which are on GitHub…</span>}
        {originError && <span className="muted" style={{ fontSize: 13 }}>Couldn't check GitHub: {originError}</span>}
        {origin && onGitHub.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={fromGitHub} onChange={(event) => setFromGitHub(event.target.checked)} />
              Also delete {onGitHub.length === names.length ? (names.length === 1 ? 'it' : 'them') : `the ${onGitHub.length} that are`} on GitHub
            </label>
            <span className="muted" style={{ fontSize: 13 }}>
              {fromGitHub
                ? `${onGitHub.length === 1 ? "It's" : "They're"} deleted on GitHub first. That can't be undone from Eregion. Other people's clones keep their copies until they prune, and a GitHub release on a deleted tag stays without it.`
                : `${onGitHub.length === names.length ? (names.length === 1 ? 'It stays' : 'They stay') : `${onGitHub.length} of them stay`} on GitHub, so the next fetch brings ${onGitHub.length === 1 ? 'it' : 'them'} back.`}
            </span>
          </div>
        )}
        {origin && onGitHub.length === 0 && <span className="muted" style={{ fontSize: 13 }}>{names.length === 1 ? "It isn't" : 'None are'} on GitHub.</span>}
        {family && (
          <>
            <label className="muted" htmlFor="delete-family" style={{ fontSize: 13 }}>
              Type <span className="mono">{family.replace(/…/g, '...')}</span> to confirm
            </label>
            <input id="delete-family" className="input mono" style={{ maxWidth: 240 }} autoFocus value={typed} onChange={(event) => setTyped(event.target.value)} />
          </>
        )}
        {error && <span className="error-text" style={{ whiteSpace: 'pre-wrap' }}>{error}</span>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="er-btn er-btn-primary" style={{ background: 'var(--red-700, #B42318)', borderColor: 'var(--red-700, #B42318)' }} disabled={!ready || pending} onClick={() => void remove()}>
            {pending ? 'Deleting…' : `Delete ${names.length === 1 ? 'tag' : plural(names.length, 'tag')}${fromGitHub && onGitHub.length > 0 ? ' here and on GitHub' : ''}`}
          </button>
          <button type="button" className="er-btn" disabled={pending} onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    </Modal>
  )
}
