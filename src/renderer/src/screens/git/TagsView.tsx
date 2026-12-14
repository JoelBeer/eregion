import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { GitRefs, TagFamily } from '@shared/git'
import { previousTag, TAG_COLOURS } from '@shared/tags'
import { DeleteTags } from '../../components/git/DeleteTags'
import { TagChip, agoFrom, paletteStyle, plural, short } from '../../components/git/parts'
import { navigate } from '../../router'

const SHOWN = 25

/**
 * The Git screen's Tags panel: every tag by family, newest first, with each family's colour, Use for "since" and
 * Delete family, and on each tag its commit, Compare with the previous tag and Delete.
 */
export function TagsView({
  projectId,
  repoId,
  repoName,
  refs,
  colours,
  onChanged,
  onOpenCommit,
  onNotice
}: {
  projectId: number
  repoId: number
  repoName: string
  refs: GitRefs
  colours: Map<string, TagFamily>
  onChanged: () => void
  onOpenCommit: (sha: string) => void
  onNotice: (message: string) => void
}): ReactElement {
  const [filter, setFilter] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [recolouring, setRecolouring] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<{ names: string[]; family: string | null } | null>(null)
  const [origin, setOrigin] = useState<Set<string> | null>(null)

  // Which tags GitHub has, to mark the ones that are only here. Not knowing just leaves the marks off.
  useEffect(() => {
    let cancelled = false
    window.eregion.getOriginTags(repoId).then(
      (names) => !cancelled && setOrigin(names ? new Set(names) : null),
      () => undefined
    )
    return () => {
      cancelled = true
    }
  }, [repoId, refs])

  const names = useMemo(() => refs.tags.map((tag) => tag.name), [refs.tags])
  const match = (name: string): boolean => name.toLowerCase().includes(filter.trim().toLowerCase())

  return (
    <section className="panel" aria-label="Tags" style={{ flex: 1, minHeight: 0, overflowY: 'auto', gap: 14 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input className="input" placeholder="Filter tags" aria-label="Filter tags" value={filter} onChange={(event) => setFilter(event.target.value)} style={{ minHeight: 32, width: 260 }} />
        <span className="muted" style={{ fontSize: 13 }}>
          {plural(refs.tags.length, 'tag')} in {refs.families.length} {refs.families.length === 1 ? 'family' : 'families'}
        </span>
      </div>
      {refs.families.length === 0 && <span className="muted">This repo has no tags yet. Tag a commit from its details in History.</span>}

      {refs.families.map((family) => {
        const tags = refs.tags.filter((tag) => tag.family === family.family)
        const shownTags = tags.filter((tag) => match(tag.name))
        if (filter.trim() && shownTags.length === 0) return null
        const visible = expanded.has(family.family) ? shownTags : shownTags.slice(0, SHOWN)
        const isRelease = refs.releaseFamily === family.family
        return (
          <div key={family.family} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', paddingBottom: 4, borderBottom: '1px solid var(--divider-100)' }}>
              <span style={{ ...paletteStyle(family.colour), borderRadius: 999, padding: '0 10px', fontFamily: 'var(--font-mono)', fontSize: 13 }}>{family.family}</span>
              <span className="muted" style={{ fontSize: 13 }}>
                {plural(family.count, 'tag')}
              </span>
              {isRelease ? (
                <span className="muted" style={{ fontSize: 12.5 }} title={refs.releaseFamilyChosen ? 'You chose this family for "since" lines' : 'The family with the most tags'}>
                  · used for "since"
                </span>
              ) : (
                <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => void window.eregion.setReleaseFamily(repoId, family.family).then(onChanged)}>
                  Use for "since"
                </button>
              )}
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" aria-expanded={recolouring === family.family} onClick={() => setRecolouring(recolouring === family.family ? null : family.family)}>
                Change colour
              </button>
              <div style={{ flex: 1 }} />
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" style={{ color: 'var(--red-700)' }} onClick={() => setDeleting({ names: tags.map((tag) => tag.name), family: family.family })}>
                Delete family…
              </button>
            </div>
            {recolouring === family.family && (
              <div role="group" aria-label={`Colours for ${family.family}`} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '4px 0' }}>
                {TAG_COLOURS.map((colour) => (
                  <button
                    key={colour}
                    type="button"
                    aria-label={colour}
                    aria-pressed={colour === family.colour}
                    title={colour}
                    onClick={() => {
                      setRecolouring(null)
                      void window.eregion.setTagFamilyColour(projectId, family.family, colour).then(onChanged)
                    }}
                    style={{ ...paletteStyle(colour), width: 22, height: 22, borderRadius: 999, cursor: 'pointer', outline: colour === family.colour ? '2px solid var(--ink-900)' : 'none', outlineOffset: 1 }}
                  />
                ))}
              </div>
            )}
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <tbody>
                {visible.map((tag) => {
                  const previous = previousTag(names, tag.name)
                  return (
                    <tr key={tag.name} style={{ borderBottom: '1px solid var(--divider-100)' }}>
                      <td style={{ padding: '4px 6px', width: 1, whiteSpace: 'nowrap' }}>
                        <TagChip name={tag.name} family={tag.family} prerelease={tag.prerelease} colours={colours} />
                      </td>
                      <td style={{ padding: '4px 6px', width: 1, whiteSpace: 'nowrap' }}>
                        <button type="button" className="er-btn er-btn-sm er-btn-ghost mono" title="Show this commit in History" onClick={() => onOpenCommit(tag.sha)}>
                          {short(tag.sha)}
                        </button>
                      </td>
                      <td style={{ padding: '4px 6px', maxWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={tag.subject}>
                        {tag.subject}
                      </td>
                      <td className="muted" style={{ padding: '4px 6px', width: 1, whiteSpace: 'nowrap' }}>
                        {origin && !origin.has(tag.name) ? 'only here · ' : ''}
                        {agoFrom(tag.date)}
                      </td>
                      <td style={{ padding: '4px 6px', width: 1, whiteSpace: 'nowrap', textAlign: 'right' }}>
                        {previous && (
                          <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => navigate({ name: 'git-compare', projectId, repoId, from: previous, to: tag.name })} title={`Compare with ${previous}`}>
                            Compare
                          </button>
                        )}
                        <button type="button" className="er-btn er-btn-sm er-btn-ghost" style={{ color: 'var(--red-700)' }} onClick={() => setDeleting({ names: [tag.name], family: null })}>
                          Delete
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {shownTags.length > visible.length && (
              <button type="button" className="er-btn er-btn-sm er-btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setExpanded(new Set(expanded).add(family.family))}>
                Show all {shownTags.length}
              </button>
            )}
          </div>
        )
      })}

      {deleting && (
        <DeleteTags
          repoId={repoId}
          repoName={repoName}
          names={deleting.names}
          family={deleting.family}
          onClose={() => setDeleting(null)}
          onDone={(message) => {
            setDeleting(null)
            onNotice(message)
            onChanged()
          }}
        />
      )}
    </section>
  )
}
