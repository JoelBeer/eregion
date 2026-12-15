import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { diffGroups, groupsOrder } from '@shared/diffReview'
import { modelUri } from '@shared/nav'
import { hunkLines, threadPlacement, type ReviewThread } from '@shared/reviews'
import type { DiffFile, DiffFileContents, RepoDiff, ViewedState } from '@shared/ticketDetail'
import { errorMessage } from '../../hooks'
import { FileTree, fileKey } from './FileTree'
import './diff.css'
import { AllFiles } from './AllFiles'
import { useResizable } from './resize'
import type { DiffControls, Reveal } from './MonacoDiff'
import { Breadcrumbs, FocusButton, NavButtons, NavStatusLine, plainKey, shownPath, useCodeNav, useFocusMode, type Place } from './codeNav'
import { QuickOpen } from './QuickOpen'
import type { ReviewLayer, Zone } from './reviewLayer'
import { Composer, ThreadCard, threadActions, type ThreadsModel } from './threads'

// Monaco is large, so it loads the first time a diff opens rather than with the app.
const MonacoDiff = lazy(() => import('./MonacoDiff').then((module) => ({ default: module.MonacoDiff })))
const MonacoWhole = lazy(() => import('./MonacoDiff').then((module) => ({ default: module.MonacoWhole })))

interface Entry {
  key: string
  repo: string
  file: DiffFile
}

interface Props {
  /** What the diff is of (`ticket:<id>`), for file contents and viewed marks. */
  subject: string
  repos: RepoDiff[]
  /** The PRs' GitHub threads, drawn under their lines, with commenting. */
  threads?: ThreadsModel
  /** A third column to the right of the diff (the PR conversation), hidden until you show it. */
  aside?: ReactNode
  /** What the toolbar's button for it says ("PR conversation"). */
  asideLabel?: string
  /** Opens a file from outside (the conversation's links to outdated threads). */
  openFile?: { repo: string; path: string; at: number } | null
  /** Lines a walkthrough is talking about: their file opens and they're highlighted. */
  highlight?: { repo: string; path: string; start: number; end: number } | null
  /** Shows the side panel from the start (a walkthrough's captions). */
  asideOpen?: boolean
  /** A review thread to land on (from a Home row): its file opens at its line, with the conversation shown. */
  openThread?: string | null
  /** Off where no worktree holds the files (a commit or tag compare on the Git screen): no go to file, symbols or All files. */
  navigation?: boolean
}

const NOTE_LABEL = { 'start-here': 'Start here', 'second-look': 'Worth a second look', skim: 'Safe to skim' } as const

function patchLineColor(line: string): string {
  if (/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename from|rename to)/.test(line)) return 'var(--ink-300, #8FA6B2)'
  if (line.startsWith('@@')) return 'var(--aqua-400)'
  if (line.startsWith('+')) return 'var(--term-add, #9FE8D8)'
  if (line.startsWith('-')) return 'var(--term-del, #FFB4A8)'
  return 'var(--term-text, #D6ECEF)'
}

/** The plain patch, for files too large for the diff editor. */
function Patch({ patch }: { patch: string }): ReactElement {
  return (
    <pre className="mono" style={{ margin: 0, padding: '12px 14px', background: 'var(--forge-900)', overflow: 'auto', fontSize: 12.5, lineHeight: 1.5, height: '100%', boxSizing: 'border-box' }}>
      {patch.split('\n').map((line, index) => (
        <div key={index} style={{ color: patchLineColor(line) }}>
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}

function Tag({ children, tone = 'info', title }: { children: ReactNode; tone?: 'info' | 'neutral' | 'amber'; title?: string }): ReactElement {
  const colours = { info: ['var(--aqua-50)', 'var(--info-text)'], neutral: ['var(--neutral-bg)', 'var(--ink-600)'], amber: ['var(--amber-100)', 'var(--amber-800)'] }[tone]
  return (
    <span title={title} style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: colours[0], color: colours[1], whiteSpace: 'nowrap' }}>
      {children}
    </span>
  )
}

/**
 * The diff of one or more repos: a file tree on the left and Monaco's diff editor on the right, inline unless
 * you switch to side by side. Keys: j / k next and previous file, n / p next and previous change, v mark viewed
 * and go to the next unviewed file, t inline or side by side, f (or F11) focus, which fills the window with the
 * viewer (Escape leaves it). The file list and the conversation can be dragged wider. Following the code: Cmd-click a symbol to go to its
 * definition (an unchanged file opens read-only), Cmd-[ and Cmd-] back and forward, Cmd-P go to file, Cmd-T search
 * symbols, and Monaco's own Shift-F12 (usages) and Alt-F12 (peek).
 */
export function DiffView({ subject, repos, threads, aside, asideLabel = 'Conversation', openFile, openThread, navigation = true, highlight, asideOpen = false }: Props): ReactElement {
  const entries = useMemo<Entry[]>(
    () => repos.flatMap((repo) => groupsOrder(diffGroups(repo.files)).map((file) => ({ key: fileKey(repo.repo, file.path), repo: repo.repo, file }))),
    [repos]
  )
  const [selected, setSelected] = useState<string | null>(null)
  const [viewed, setViewed] = useState<Map<string, ViewedState>>(new Map())
  const [contents, setContents] = useState<Map<string, DiffFileContents | Error>>(new Map())
  const [generatedOpen, setGeneratedOpen] = useState<Set<string>>(new Set())
  const [sideBySide, setSideBySide] = useState(false)
  const [hideWhitespace, setHideWhitespace] = useState(false)
  const [viewError, setViewError] = useState<string | null>(null)
  const controls = useRef<DiffControls | null>(null)
  const treePane = useRef<HTMLDivElement>(null)
  // Following the code.
  const [browsing, setBrowsing] = useState<{ repo: string; path: string } | null>(null)
  const [fileTexts, setFileTexts] = useState<Map<string, { text: string; language: string } | Error>>(new Map())
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const [leftTab, setLeftTab] = useState<'changed' | 'all'>('changed')
  const repoNames = useMemo(() => repos.map((repo) => repo.repo), [repos])
  // Layout: the conversation starts hidden, the panes can be dragged wider, and focus fills the window.
  const [showAside, setShowAside] = useState(asideOpen)
  const focusMode = useFocusMode()
  const focus = focusMode.focus
  const tree = useResizable('diff.treeWidth', 300, 180, 640, 1)
  const side = useResizable('diff.asideWidth', 360, 260, 760, -1)

  useEffect(() => {
    void window.eregion.getSetting('diff.sideBySide', false).then(setSideBySide)
    void window.eregion.getSetting('diff.hideWhitespace', false).then(setHideWhitespace)
  }, [])

  // New data (a refresh after a fix pass) replaces local marks and cached contents.
  useEffect(() => {
    setViewed(new Map(entries.map((entry) => [entry.key, entry.file.viewed])))
    setContents(new Map())
    setSelected((current) => (current && entries.some((entry) => entry.key === current) ? current : (entries.find((entry) => !entry.file.generated)?.key ?? entries[0]?.key ?? null)))
  }, [entries])

  const current = entries.find((entry) => entry.key === selected) ?? null

  useEffect(() => {
    if (!current || contents.has(current.key) || current.file.binary) return
    let cancelled = false
    window.eregion.getDiffFile(subject, current.repo, current.file.path, current.file.oldPath).then(
      (result) => !cancelled && setContents((map) => new Map(map).set(current.key, result)),
      (error: unknown) => !cancelled && setContents((map) => new Map(map).set(current.key, new Error(errorMessage(error))))
    )
    return () => {
      cancelled = true
    }
  }, [subject, current, contents])

  const select = useCallback(
    (key: string) => {
      const entry = entries.find((item) => item.key === key)
      if (entry?.file.generated) setGeneratedOpen((open) => new Set(open).add(entry.repo))
      setSelected(key)
      setBrowsing(null)
      setReveal(null)
      requestAnimationFrame(() => treePane.current?.querySelector(`[data-file="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' }))
    },
    [entries]
  )

  const setFileViewed = useCallback(
    (entry: Entry, mark: boolean) => {
      const before = viewed.get(entry.key) ?? entry.file.viewed
      setViewed((map) => new Map(map).set(entry.key, mark ? 'yes' : 'no'))
      setViewError(null)
      window.eregion.setDiffViewed(subject, entry.repo, entry.file.path, entry.file.blob, mark).catch((error: unknown) => {
        setViewed((map) => new Map(map).set(entry.key, before))
        setViewError(errorMessage(error))
      })
    },
    [subject, viewed]
  )

  const move = useCallback(
    (step: 1 | -1) => {
      if (entries.length === 0) return
      const index = entries.findIndex((entry) => entry.key === selected)
      const next = entries[(index + step + entries.length) % entries.length]
      select(next.key)
    },
    [entries, selected, select]
  )

  const markAndNext = useCallback(() => {
    if (!current) return
    const state = viewed.get(current.key) ?? current.file.viewed
    setFileViewed(current, state !== 'yes')
    if (state === 'yes') return
    const index = entries.indexOf(current)
    const rest = [...entries.slice(index + 1), ...entries.slice(0, index)]
    const next = rest.find((entry) => !entry.file.generated && (viewed.get(entry.key) ?? entry.file.viewed) !== 'yes')
    if (next) select(next.key)
  }, [current, entries, viewed, setFileViewed, select])

  const toggleSideBySide = useCallback(() => {
    setSideBySide((value) => {
      void window.eregion.setSetting('diff.sideBySide', !value)
      return !value
    })
  }, [])

  // F, F11 and Escape (focus) are the focus mode's own.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!plainKey(event)) return
      const actions: Record<string, () => void> = {
        j: () => move(1),
        k: () => move(-1),
        n: () => controls.current?.goToChange('next'),
        p: () => controls.current?.goToChange('previous'),
        v: markAndNext,
        t: toggleSideBySide
      }
      const action = actions[event.key]
      if (!action) return
      event.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [move, markAndNext, toggleSideBySide])

  /** Shows a place: a changed file as its diff, any other file read-only. */
  const show = useCallback(
    (place: Place) => {
      const changed = entries.find((entry) => entry.repo === place.repo && entry.file.path === place.path && entry.file.status !== 'deleted')
      if (changed) select(changed.key)
      else setBrowsing({ repo: place.repo, path: place.path })
      setReveal({ line: place.line, column: place.column, at: Date.now() })
    },
    [entries, select]
  )
  const shownNow = browsing ?? (current && current.file.status !== 'deleted' ? { repo: current.repo, path: current.file.path } : null)
  const nav = useCodeNav({
    subject,
    repos: repoNames,
    navigation,
    show,
    where: () => browsing ?? (current ? { repo: current.repo, path: current.file.path } : null),
    shown: shownNow
  })
  const { goTo, onCursor } = nav

  // Landing on a review thread from Home, once the threads have loaded: its file at its line, with the conversation
  // shown.
  const landed = useRef<string | null>(null)
  useEffect(() => {
    if (!openThread || landed.current === openThread || !threads) return
    for (const [repo, entry] of threads.byRepo) {
      const thread = entry.conversation?.threads.find((item) => item.id === openThread)
      if (thread) {
        landed.current = openThread
        setShowAside(true)
        if (thread.line !== null && !thread.outdated) goTo({ repo, path: thread.path, line: thread.line, column: 1 })
        else {
          const changed = entries.find((entry) => entry.repo === repo && entry.file.path === thread.path)
          if (changed) select(changed.key)
        }
        return
      }
    }
  }, [openThread, threads, entries, goTo, select])

  // An unchanged file's text, when browsing.
  const browsingKey = browsing ? fileKey(browsing.repo, browsing.path) : null
  useEffect(() => {
    if (!browsing || !browsingKey || fileTexts.has(browsingKey)) return
    let cancelled = false
    window.eregion.navReadFile(subject, browsing.repo, browsing.path).then(
      (result) => !cancelled && setFileTexts((map) => new Map(map).set(browsingKey, result)),
      (error: unknown) => !cancelled && setFileTexts((map) => new Map(map).set(browsingKey, new Error(errorMessage(error))))
    )
    return () => {
      cancelled = true
    }
  }, [subject, browsing, browsingKey, fileTexts])

  const phpRepos = repos.filter((repo) => repo.files.some((file) => /\.php$/i.test(file.path)) || browsing?.repo === repo.repo)
  // Threads and commenting for the open file.
  const [composer, setComposer] = useState<{ line: number; startLine: number | null } | { file: true } | null>(null)
  useEffect(() => setComposer(null), [selected])
  useEffect(() => {
    if (openFile) select(fileKey(openFile.repo, openFile.path))
  }, [openFile, select])
  useEffect(() => {
    if (highlight) {
      setBrowsing(null)
      select(fileKey(highlight.repo, highlight.path))
    }
  }, [highlight?.repo, highlight?.path, highlight?.start, select])
  const repoDiff = current ? repos.find((repo) => repo.repo === current.repo) : undefined
  const band = highlight && current && current.repo === highlight.repo && current.file.path === highlight.path ? { start: highlight.start, end: highlight.end } : null
  const conversation = current ? (threads?.byRepo.get(current.repo)?.conversation ?? null) : null
  // Line numbers only match GitHub's when the diff is of the PR's latest commit.
  const sameHead = Boolean(conversation && repoDiff?.head && repoDiff.head === conversation.headSha)
  const canComment = Boolean(conversation && sameHead && conversation.state === 'open')
  const fileThreads = useMemo<ReviewThread[]>(() => (current && conversation && !browsing ? conversation.threads.filter((thread) => thread.path === current.file.path && !thread.outdated) : []), [current, conversation, browsing])
  const lines = useMemo(() => (current ? hunkLines(current.file.patch) : null), [current])
  const shownContents = current ? contents.get(current.key) : undefined
  const view: 'diff' | 'deleted' = shownContents && !(shownContents instanceof Error) && shownContents.modified === null ? 'deleted' : 'diff'
  const commentable = useMemo(() => (lines ? (view === 'deleted' ? new Set(lines.left.keys()) : lines.right) : new Set<number>()), [lines, view])
  const onComment = useCallback((line: number, startLine: number | null) => setComposer({ line, startLine }), [])
  const placed = fileThreads.map((thread) => ({ thread, place: sameHead && lines ? threadPlacement(thread, lines, view) : null }))
  const unplaced = placed.filter((item) => !item.place).map((item) => item.thread)
  const actions = conversation && current ? threadActions(threads as ThreadsModel, current.repo, conversation) : null
  const addThread = async (body: string): Promise<void> => {
    if (!current || !composer) return
    await window.eregion.addReviewThread(
      subject,
      current.repo,
      'file' in composer ? { path: current.file.path, body, file: true } : { path: current.file.path, body, line: composer.line, startLine: composer.startLine, side: view === 'deleted' ? 'LEFT' : 'RIGHT' }
    )
    setComposer(null)
    await threads?.reload()
  }
  const zones: Zone[] = []
  if (actions) {
    for (const item of placed) if (item.place) zones.push({ key: item.thread.id, after: item.place.after, order: item.place.note ? 'after-removed' : 'before-removed', content: <ThreadCard thread={item.thread} actions={actions} note={item.place.note} addressed={current ? threads?.byRepo.get(current.repo)?.addressed[item.thread.id] : undefined} /> })
    if (composer && !('file' in composer)) {
      zones.push({
        key: `new-${composer.startLine ?? ''}-${composer.line}`,
        after: composer.line,
        order: 'before-removed',
        content: (
          <div style={{ border: '1px solid var(--border-200)', borderRadius: 10, background: 'var(--surface-0, #FFFFFF)', padding: 12 }}>
            <Composer placeholder={composer.startLine ? `Comment on lines ${composer.startLine} to ${composer.line}` : `Comment on line ${composer.line}`} submitLabel="Add to review" hint="A draft only you can see until you submit your review" onSubmit={addThread} onCancel={() => setComposer(null)} />
          </div>
        )
      })
    }
  }
  const layer: ReviewLayer | undefined = current && actions ? { fileKey: current.key, zones, commentable, onComment: canComment ? onComment : undefined } : undefined
  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const [repo, entry] of threads?.byRepo ?? []) for (const thread of entry.conversation?.threads ?? []) if (!thread.resolved) counts.set(fileKey(repo, thread.path), (counts.get(fileKey(repo, thread.path)) ?? 0) + 1)
    return counts
  }, [threads])

  const counted = entries.filter((entry) => !entry.file.generated)
  const viewedCount = counted.filter((entry) => (viewed.get(entry.key) ?? entry.file.viewed) === 'yes').length
  const loaded = current ? contents.get(current.key) : undefined
  const state = current ? (viewed.get(current.key) ?? current.file.viewed) : 'no'

  const base = (key: string): string => `eregion-base://${encodeURIComponent(subject)}/${encodeURIComponent(key)}`
  const browsingText = browsingKey ? fileTexts.get(browsingKey) : undefined
  let body: ReactNode
  if (browsing && browsingKey) {
    if (browsingText === undefined) body = <span className="muted" style={{ padding: 16 }}>Loading…</span>
    else if (browsingText instanceof Error) body = <span className="error-text" style={{ padding: 16 }}>{browsingText.message}</span>
    else
      body = (
        <Suspense fallback={<span className="muted" style={{ padding: 16 }}>Loading…</span>}>
          <MonacoWhole fileKey={browsingKey} text={browsingText.text} language={browsingText.language} kind="plain" uri={modelUri(subject, browsing.repo, browsing.path)} reveal={reveal} onCursor={onCursor} />
        </Suspense>
      )
  } else if (!current) body = <span className="muted" style={{ padding: 16 }}>No changes on the branch yet.</span>
  else if (current.file.binary) body = <span className="muted" style={{ padding: 16 }}>Binary file, not shown.</span>
  else if (loaded === undefined) body = <span className="muted" style={{ padding: 16 }}>Loading…</span>
  else if (loaded instanceof Error) body = <span className="error-text" style={{ padding: 16 }}>{loaded.message}</span>
  else if (loaded.binary) body = <span className="muted" style={{ padding: 16 }}>Binary file, not shown.</span>
  else if (loaded.tooLarge)
    body = (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <span className="muted" style={{ padding: '8px 14px', fontSize: 13 }}>
          This file is over 1 MB, so only its patch is shown.
        </span>
        <div style={{ flex: 1, minHeight: 0 }}>
          <Patch patch={current.file.patch} />
        </div>
      </div>
    )
  else
    body = (
      <Suspense fallback={<span className="muted" style={{ padding: 16 }}>Loading…</span>}>
        {loaded.original === null || loaded.modified === null ? (
          <MonacoWhole
            fileKey={current.key}
            text={loaded.modified ?? loaded.original ?? ''}
            language={loaded.language}
            kind={loaded.modified === null ? 'deleted' : 'added'}
            uri={loaded.modified === null ? base(current.key) : modelUri(subject, current.repo, current.file.path)}
            layer={layer}
            reveal={reveal}
            highlight={band}
            onCursor={onCursor}
          />
        ) : (
          <MonacoDiff
            fileKey={current.key}
            original={loaded.original}
            modified={loaded.modified}
            language={loaded.language}
            originalUri={base(current.key)}
            modifiedUri={modelUri(subject, current.repo, current.file.path)}
            sideBySide={sideBySide}
            hideWhitespace={hideWhitespace}
            controls={controls}
            layer={layer}
            reveal={reveal}
            highlight={band}
            onCursor={onCursor}
          />
        )}
      </Suspense>
    )

  return (
    <div
      className="er-diffview"
      aria-label={focus ? 'Diff, in focus' : undefined}
      style={focusMode.style}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, fontSize: 13 }}>
        <strong>
          {viewedCount} of {counted.length} file{counted.length === 1 ? '' : 's'} viewed
        </strong>
        <NavButtons nav={nav} navigation={navigation} />
        <div style={{ flex: 1 }} />
        <div role="group" aria-label="Layout" style={{ display: 'flex', gap: 4 }}>
          <button type="button" className={`er-btn er-btn-sm${sideBySide ? '' : ' er-btn-primary'}`} aria-pressed={!sideBySide} onClick={() => sideBySide && toggleSideBySide()}>
            Inline
          </button>
          <button type="button" className={`er-btn er-btn-sm${sideBySide ? ' er-btn-primary' : ''}`} aria-pressed={sideBySide} onClick={() => !sideBySide && toggleSideBySide()}>
            Side by side
          </button>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={hideWhitespace}
            onChange={(event) => {
              setHideWhitespace(event.target.checked)
              void window.eregion.setSetting('diff.hideWhitespace', event.target.checked)
            }}
          />
          Hide whitespace changes
        </label>
        {aside && (
          <button type="button" className={`er-btn er-btn-sm${showAside ? ' er-btn-primary' : ' er-btn-ghost'}`} aria-pressed={showAside} onClick={() => setShowAside(!showAside)}>
            {asideLabel}
          </button>
        )}
        <FocusButton focus={focusMode} what="diff" />
      </div>
      <NavStatusLine nav={nav} repos={phpRepos.map((repo) => repo.repo)} named={repos.length > 1} />
      <div style={{ display: 'flex', ...(focus ? { flex: 1, minHeight: 0 } : { height: 'calc(100vh - 150px - var(--terminal-height, 0px))', minHeight: 480 }), border: '1px solid var(--border-200)', borderRadius: 10, overflow: 'hidden', background: 'var(--surface-0, #FFFFFF)' }}>
        <div ref={treePane} style={{ flex: `0 1 ${tree.width}px`, minWidth: 180, overflowY: 'auto' }}>
          <div role="tablist" aria-label="Files" style={{ display: 'flex', gap: 4, padding: '6px 8px 0', position: 'sticky', top: 0, background: 'var(--surface-0, #FFFFFF)', zIndex: 1 }}>
            {(navigation ? (['changed', 'all'] as const) : (['changed'] as const)).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={leftTab === tab}
                onClick={() => setLeftTab(tab)}
                style={{ border: 'none', borderBottom: `2px solid ${leftTab === tab ? 'var(--primary-600)' : 'transparent'}`, background: 'none', padding: '4px 6px', cursor: 'pointer', font: 'inherit', fontSize: 13, fontWeight: leftTab === tab ? 600 : 400, color: leftTab === tab ? 'var(--ink-900)' : 'var(--ink-600)' }}
              >
                {tab === 'changed' ? 'Changed' : 'All files'}
              </button>
            ))}
          </div>
          {leftTab === 'all' ? (
            <AllFiles subject={subject} repos={repos} current={browsingKey ?? current?.key ?? null} onOpen={(repo, path) => goTo({ repo, path, line: 1, column: 1 })} />
          ) : (
          <FileTree
            repos={repos}
            viewed={viewed}
            selected={selected}
            onSelect={select}
            generatedOpen={generatedOpen}
            onToggleGenerated={(repo) =>
              setGeneratedOpen((open) => {
                const next = new Set(open)
                if (!next.delete(repo)) next.add(repo)
                return next
              })
            }
            commentCounts={commentCounts}
          />
          )}
        </div>
        {tree.handle('Resize the file list')}
        {/* The code keeps at least 320 px: on a narrow window the file list and conversation give way first. */}
        <div style={{ flex: '1 0 320px', minWidth: 320, display: 'flex', flexDirection: 'column', position: 'relative' }}>
          {nav.quickOpen && <QuickOpen subject={subject} repos={repoNames} mode={nav.quickOpen} onOpen={(repo, path, line, column) => goTo({ repo, path, line, column })} onClose={() => nav.setQuickOpen(null)} />}
          {browsing && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid var(--border-200)' }}>
              <span className="mono" style={{ fontSize: 13, fontWeight: 600, overflowWrap: 'anywhere' }}>
                {shownPath(browsing.path)}
              </span>
              <Tag tone="neutral" title="This file isn't changed on the branch, so it's shown as it is, read-only">
                Not changed on this branch
              </Tag>
            </div>
          )}
          {!browsing && current && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid var(--border-200)' }}>
              <span className="mono" style={{ fontSize: 13, fontWeight: 600, overflowWrap: 'anywhere' }}>
                {current.file.path}
              </span>
              {current.file.oldPath && <span className="mono muted" style={{ fontSize: 12 }}>renamed from {current.file.oldPath}</span>}
              {current.file.status === 'added' && <Tag tone="neutral">New file</Tag>}
              {current.file.status === 'deleted' && <Tag tone="neutral">Deleted</Tag>}
              {current.file.note && <Tag title="From the reviewer notes">{NOTE_LABEL[current.file.note.tag]}</Tag>}
              {current.file.generated && <Tag tone="neutral" title="A lock file, build output or another generated file">Generated</Tag>}
              {current.file.fixes.map((fix) => (
                <Tag key={fix.issueId}>Fixes review issue · {fix.severity === 'medium' ? 'MED' : fix.severity.toUpperCase()}</Tag>
              ))}
              {state === 'changed' && <Tag tone="amber">Changed since you viewed it</Tag>}
              <div style={{ flex: 1 }} />
              {canComment && (
                <button type="button" className="er-btn er-btn-sm er-btn-ghost" onClick={() => setComposer({ file: true })} title="A comment on the whole file rather than a line">
                  Comment on file
                </button>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }} title="v marks it viewed and goes to the next unviewed file">
                <input type="checkbox" checked={state === 'yes'} onChange={(event) => setFileViewed(current, event.target.checked)} />
                Viewed
              </label>
            </div>
          )}
          <Breadcrumbs trail={nav.trail} />
          {viewError && <span className="error-text" style={{ padding: '4px 12px' }}>{viewError}</span>}
          {!browsing && conversation && !sameHead && (
            <span className="muted" style={{ padding: '6px 12px', fontSize: 13, borderBottom: '1px solid var(--border-200)' }}>
              This diff isn't of the PR's latest commit, so comments are listed here rather than on their lines, and new ones are off until it is.
            </span>
          )}
          {!browsing && actions && (unplaced.length > 0 || (composer && 'file' in composer)) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 12px', maxHeight: '40%', overflowY: 'auto', borderBottom: '1px solid var(--border-200)', background: 'var(--surface-25, #F7F8FB)' }}>
              {composer && 'file' in composer && (
                <Composer placeholder={`Comment on ${current?.file.path ?? 'the file'}`} submitLabel="Add to review" hint="A draft only you can see until you submit your review" onSubmit={addThread} onCancel={() => setComposer(null)} />
              )}
              {unplaced.map((thread) => (
                <ThreadCard key={thread.id} thread={thread} actions={actions} note={thread.subject === 'file' ? 'On the whole file' : thread.line ? `On line ${thread.line}${thread.side === 'LEFT' ? ' of the old version' : ''}, not shown here` : null} />
              ))}
            </div>
          )}
          <div style={{ position: 'relative', flex: 1, minHeight: 0, background: 'var(--forge-900)', color: 'var(--term-text)' }}>{body}</div>
        </div>
        {aside && showAside && side.handle(`Resize the ${asideLabel.toLowerCase()}`)}
        {aside && showAside && <aside style={{ flex: `0 1 ${side.width}px`, minWidth: 240, overflowY: 'auto' }}>{aside}</aside>}
      </div>
    </div>
  )
}
