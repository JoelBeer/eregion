import { lazy, Suspense, useCallback, useEffect, useState, type ReactElement, type ReactNode } from 'react'
import type { BrowseRef, LogScope } from '@shared/git'
import { modelUri } from '@shared/nav'
import { AllFiles } from '../../components/diff/AllFiles'
import { Breadcrumbs, FocusButton, MOD, NavButtons, NavStatusLine, shownPath, useCodeNav, useFocusMode, type Place } from '../../components/diff/codeNav'
import { fileKey } from '../../components/diff/FileTree'
import type { Reveal } from '../../components/diff/MonacoDiff'
import { QuickOpen } from '../../components/diff/QuickOpen'
import { useResizable } from '../../components/diff/resize'
import '../../components/diff/diff.css'
import { BranchSelect } from '../../components/git/BranchSelect'
import { plural, short } from '../../components/git/parts'
import { errorMessage, useQuery } from '../../hooks'
import { navigate } from '../../router'

// Monaco is large, so it loads the first time a file opens rather than with the app.
const MonacoWhole = lazy(() => import('../../components/diff/MonacoDiff').then((module) => ({ default: module.MonacoWhole })))

/** What was last looked at in a repo (a branch, tag or commit), or null for the checkout's own. */
function savedRef(repoId: number | null): string | null {
  try {
    return repoId ? localStorage.getItem(`eregion.files.ref.${repoId}`) : null
  } catch {
    return null
  }
}

function saveRef(repoId: number, ref: string | null): void {
  try {
    if (ref) localStorage.setItem(`eregion.files.ref.${repoId}`, ref)
    else localStorage.removeItem(`eregion.files.ref.${repoId}`)
  } catch {
    /* Not remembering it is fine. */
  }
}

/**
 * The Files screen: one repo's files at a branch, tag or commit, read from git so your checkout is never touched,
 * with the Diff viewer's keys for getting around.
 */
export function FilesScreen({ projectId, repoId: routeRepoId, gitRef }: { projectId: number; repoId: number | null; gitRef: string | null }): ReactElement {
  const project = useQuery(() => window.eregion.getProject(projectId), [projectId], (event) => event.type === 'project-changed' && event.projectId === projectId)
  const repos = project.data?.repos ?? []
  const repo = repos.find((item) => item.id === routeRepoId) ?? repos[0] ?? null
  const repoId = repo?.id ?? null
  // The route's ref, else the one last looked at in this repo, else the checkout's.
  const ref = gitRef ?? savedRef(repoId)
  const refs = useQuery(
    () => (repoId ? window.eregion.getGitRefs(repoId) : Promise.resolve(undefined)),
    [repoId],
    (event) => event.type === 'git-changed' && event.repoId === repoId
  )
  const browse = useQuery(
    () => (repoId ? window.eregion.getBrowseRef(repoId, ref) : Promise.resolve(undefined)),
    [repoId, ref],
    (event) => event.type === 'git-changed' && event.repoId === repoId
  )
  // A branch may move, or your checkout switch, outside Eregion: read again when the window comes back.
  useEffect(() => {
    const again = (): void => {
      void refs.reload()
      void browse.reload()
    }
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [refs, browse])

  const show = (next: string | null): void => {
    if (!repoId) return
    saveRef(repoId, next)
    navigate({ name: 'files', projectId, repoId, ref: next })
  }

  if (project.error) return <main style={{ padding: '24px 28px' }} className="error-text">{project.error}</main>
  if (!project.data) return <main style={{ padding: '24px 28px' }} className="muted">Loading…</main>
  if (!repo || !repoId) {
    return (
      <main style={{ padding: '24px 28px' }}>
        <h1 style={{ fontSize: 26 }}>Files</h1>
        <p className="muted">This project has no repos yet.</p>
      </main>
    )
  }

  const scope: LogScope = ref ? { kind: 'ref', ref } : { kind: 'head' }
  const data = browse.data && browse.data.repoId === repoId && browse.data.ref === ref ? browse.data : undefined

  return (
    <main style={{ flex: 1, minWidth: 0, height: '100%', padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 12, boxSizing: 'border-box' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ fontSize: 26 }}>Files</h1>
        {repos.length > 1 && (
          <div role="tablist" aria-label="Repos" style={{ display: 'flex', gap: 4 }}>
            {repos.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === repoId}
                className={`er-btn er-btn-sm${item.id === repoId ? ' er-btn-primary' : ' er-btn-ghost'}`}
                onClick={() => navigate({ name: 'files', projectId, repoId: item.id, ref: null })}
              >
                {item.name}
              </button>
            ))}
          </div>
        )}
        <span className="muted" style={{ fontSize: 13 }}>
          Show
        </span>
        {refs.data && <BranchSelect refs={refs.data} scope={scope} onChange={(next) => show(next.kind === 'ref' ? next.ref : null)} withTags withCommit title="Which branch, tag or commit to look at" />}
        {data && (
          <span className="muted" style={{ fontSize: 13 }} title={data.sha}>
            at <span className="mono">{short(data.sha)}</span>
            {data.navigable ? ' · your checkout is on this commit' : ''}
          </span>
        )}
        <div style={{ flex: 1 }} />
        <button
          type="button"
          className="er-btn er-btn-ghost"
          onClick={() => {
            void refs.reload()
            void browse.reload()
          }}
        >
          Refresh
        </button>
      </header>
      {(browse.error || refs.error) && (
        <div role="status" style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13, flexWrap: 'wrap' }}>
          {[browse.error, refs.error].filter(Boolean).map((text) => (
            <span key={text} className="error-text">
              {text}
            </span>
          ))}
          {browse.error && ref && (
            <button type="button" className="er-btn er-btn-sm" onClick={() => show(null)}>
              Show the current branch
            </button>
          )}
        </div>
      )}
      {data ? <CodeBrowser key={repoId} browse={data} repoName={repo.name} /> : !browse.error && <span className="muted">Loading…</span>}
    </main>
  )
}

/** The repo's file tree on the left and the open file on the right, read-only, with back, forward, Go to file and focus. */
function CodeBrowser({ browse, repoName }: { browse: BrowseRef; repoName: string }): ReactElement {
  const { subject } = browse
  const [open, setOpen] = useState<string | null>(null)
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const [texts, setTexts] = useState<Map<string, { text: string; language: string } | Error>>(new Map())
  const tree = useResizable('files.treeWidth', 300, 180, 640, 1)
  const focusMode = useFocusMode()
  const repos = [repoName]

  const show = useCallback((place: Place) => {
    setOpen(place.path)
    setReveal({ line: place.line, column: place.column, at: Date.now() })
  }, [])
  const nav = useCodeNav({ subject, repos, navigation: true, show, where: () => (open ? { repo: repoName, path: open } : null), shown: open ? { repo: repoName, path: open } : null })

  // The open file's text at this commit. Another ref keeps the same file open, read again there.
  const textKey = open ? `${subject}|${open}` : null
  useEffect(() => {
    if (!open || !textKey || texts.has(textKey)) return
    let cancelled = false
    window.eregion.navReadFile(subject, repoName, open).then(
      (result) => !cancelled && setTexts((map) => new Map(map).set(textKey, result)),
      (error: unknown) => !cancelled && setTexts((map) => new Map(map).set(textKey, new Error(errorMessage(error))))
    )
    return () => {
      cancelled = true
    }
  }, [subject, repoName, open, textKey, texts])

  const php = open ? /\.php$/i.test(open) : false
  const extra: string[] = []
  if (php && !browse.navigable) extra.push(`The language server reads your checkout, which isn't on this commit, so definitions and usages are found by text here (${MOD}click still works). Search symbols needs the language server.`)
  if (php && browse.navigable && browse.checkoutChanged > 0) extra.push(`Your checkout has ${plural(browse.checkoutChanged, 'changed file')}. The language server reads them as they are there, so a definition in one may be a line or two off.`)

  const loaded = textKey ? texts.get(textKey) : undefined
  let body: ReactNode
  if (!open)
    body = (
      <span style={{ padding: 16, display: 'block', fontSize: 13, color: 'var(--ink-300, #8FA6B2)' }}>
        Pick a file on the left, or press {MOD}P to go to one. Shift twice searches files and symbols.
      </span>
    )
  else if (loaded === undefined) body = <span className="muted" style={{ padding: 16, display: 'block' }}>Loading…</span>
  else if (loaded instanceof Error) body = <span className="error-text" style={{ padding: 16, display: 'block' }}>{loaded.message}</span>
  else
    body = (
      <Suspense fallback={<span className="muted" style={{ padding: 16, display: 'block' }}>Loading…</span>}>
        <MonacoWhole fileKey={`${subject}|${open}`} text={loaded.text} language={loaded.language} kind="plain" uri={modelUri(subject, repoName, open)} reveal={reveal} onCursor={nav.onCursor} />
      </Suspense>
    )

  return (
    <div className="er-diffview" aria-label={focusMode.focus ? 'Files, in focus' : undefined} style={{ ...focusMode.style, ...(focusMode.focus ? {} : { flex: 1, minHeight: 0 }) }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, fontSize: 13 }}>
        <NavButtons nav={nav} navigation />
        <div style={{ flex: 1 }} />
        <FocusButton focus={focusMode} what="files" />
      </div>
      <NavStatusLine nav={nav} repos={php && browse.navigable ? repos : []} named={false} extra={extra} />
      <div style={{ display: 'flex', flex: 1, minHeight: 360, border: '1px solid var(--border-200)', borderRadius: 10, overflow: 'hidden', background: 'var(--surface-0, #FFFFFF)' }}>
        <div style={{ flex: `0 1 ${tree.width}px`, minWidth: 180, overflowY: 'auto' }}>
          <AllFiles subject={subject} repos={[{ repo: repoName, files: [] }]} current={open ? fileKey(repoName, open) : null} onOpen={(repo, path) => nav.goTo({ repo, path, line: 1, column: 1 })} />
        </div>
        {tree.handle('Resize the file list')}
        <div style={{ flex: '1 0 320px', minWidth: 320, display: 'flex', flexDirection: 'column', position: 'relative' }}>
          {nav.quickOpen && <QuickOpen subject={subject} repos={repos} mode={nav.quickOpen} onOpen={(repo, path, line, column) => nav.goTo({ repo, path, line, column })} onClose={() => nav.setQuickOpen(null)} />}
          {open && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid var(--border-200)' }}>
              <span className="mono" style={{ fontSize: 13, fontWeight: 600, overflowWrap: 'anywhere' }}>
                {shownPath(open)}
              </span>
            </div>
          )}
          <Breadcrumbs trail={nav.trail} />
          <div style={{ position: 'relative', flex: 1, minHeight: 0, background: 'var(--forge-900)', color: 'var(--term-text)' }}>{body}</div>
        </div>
      </div>
    </div>
  )
}
