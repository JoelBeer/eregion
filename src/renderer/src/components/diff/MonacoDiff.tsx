import { useEffect, useRef, useState, type ReactElement } from 'react'
import './diff.css'
import { ensureTheme, monaco, THEME } from './monaco'
import { modelFor, registerNavigation } from './navigation'
import { useReviewLayer, type ReviewLayer } from './reviewLayer'

// The definition, usages, hover and outline providers, once Monaco has loaded.
registerNavigation()

/** What every code view here shares: read-only, the app's theme and type. */
const SHARED: monaco.editor.IEditorOptions = {
  readOnly: true,
  domReadOnly: true,
  automaticLayout: true,
  scrollBeyondLastLine: false,
  minimap: { enabled: false },
  stickyScroll: { enabled: true },
  fontFamily: '"IBM Plex Mono", ui-monospace, monospace',
  fontSize: 12.5,
  lineHeight: 19,
  padding: { top: 8, bottom: 8 },
  contextmenu: true,
  // Cmd-click (Ctrl-click) goes to the definition, as in VS Code and PhpStorm.
  multiCursorModifier: 'alt',
  gotoLocation: { multipleDefinitions: 'peek', multipleReferences: 'peek' }
}

export interface DiffControls {
  /** Moves to the next or previous change in the file. */
  goToChange(direction: 'next' | 'previous'): void
}

/** A line to show and put the cursor on; `at` makes the same line count again. */
export interface Reveal {
  line: number
  column: number
  at: number
}

/** Disposes models no editor uses any more (a model may be shared, by a peek or by the next file). */
function release(...models: (monaco.editor.ITextModel | null | undefined)[]): void {
  for (const model of models) if (model && !model.isDisposed() && !model.isAttachedToEditor()) model.dispose()
}

function useReveal(editor: monaco.editor.ICodeEditor | null, reveal: Reveal | null | undefined, fileKey: string): void {
  useEffect(() => {
    if (!editor || !reveal) return
    // After the model and the diff have settled.
    const timer = setTimeout(() => {
      const position = { lineNumber: reveal.line, column: reveal.column }
      editor.setPosition(position)
      editor.revealPositionInCenter(position)
      editor.focus()
    }, 60)
    return () => clearTimeout(timer)
  }, [editor, reveal, fileKey])
}

function useCursor(editor: monaco.editor.ICodeEditor | null, onCursor: ((line: number) => void) | undefined): void {
  const report = useRef(onCursor)
  report.current = onCursor
  useEffect(() => {
    if (!editor) return
    const disposable = editor.onDidChangeCursorPosition((event) => report.current?.(event.position.lineNumber))
    return () => disposable.dispose()
  }, [editor])
}

interface Props {
  /** Identifies the file, so its models are replaced when it changes. */
  fileKey: string
  original: string
  modified: string
  language: string
  /** The new side's model URI, which the navigation providers read (the repo and file). */
  modifiedUri?: string
  originalUri?: string
  sideBySide: boolean
  hideWhitespace: boolean
  /** Filled in with controls for the keyboard shortcuts. */
  controls?: { current: DiffControls | null }
  /** Comment threads and commenting, on the new side. */
  layer?: ReviewLayer
  reveal?: Reveal | null
  onCursor?(line: number): void
}

/**
 * One read-only Monaco diff editor, kept for the life of the component: a new file swaps its models instead of
 * building a new editor. Unchanged code is folded into bars you can open.
 */
export function MonacoDiff({ fileKey, original, modified, language, modifiedUri, originalUri, sideBySide, hideWhitespace, controls, layer, reveal, onCursor }: Props): ReactElement {
  const container = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const [modifiedEditor, setModifiedEditor] = useState<monaco.editor.ICodeEditor | null>(null)

  useEffect(() => {
    if (!container.current) return
    ensureTheme()
    const created = monaco.editor.createDiffEditor(container.current, {
      ...SHARED,
      theme: THEME,
      originalEditable: false,
      renderSideBySide: sideBySide,
      useInlineViewWhenSpaceIsLimited: false,
      ignoreTrimWhitespace: hideWhitespace,
      hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 5, revealLineCount: 20 },
      renderMarginRevertIcon: false,
      renderOverviewRuler: true
    })
    editor.current = created
    setModifiedEditor(created.getModifiedEditor())
    if (controls) controls.current = { goToChange: (direction) => created.goToDiff(direction) }
    return () => {
      const model = created.getModel()
      created.dispose()
      release(model?.original, model?.modified)
      editor.current = null
      if (controls) controls.current = null
    }
    // The editor is made once; the options and models below follow the props.
  }, [])

  useEffect(() => {
    editor.current?.updateOptions({ renderSideBySide: sideBySide, ignoreTrimWhitespace: hideWhitespace })
  }, [sideBySide, hideWhitespace])

  useEffect(() => {
    const current = editor.current
    if (!current) return
    const previous = current.getModel()
    current.setModel({ original: modelFor(originalUri, original, language), modified: modelFor(modifiedUri, modified, language) })
    release(previous?.original, previous?.modified)
    current.getModifiedEditor().setScrollTop(0)
  }, [fileKey, original, modified, language, modifiedUri, originalUri])

  useReveal(modifiedEditor, reveal, fileKey)
  useCursor(modifiedEditor, onCursor)
  const portals = useReviewLayer(modifiedEditor, layer)
  return (
    <>
      <div ref={container} style={{ position: 'absolute', inset: 0 }} />
      {portals}
    </>
  )
}

/**
 * One file in a single editor: an added or deleted file, shown whole and tinted green or red (a diff against an
 * empty file shows a stray removed line at the top), or an unchanged file opened by following the code.
 */
export function MonacoWhole({ fileKey, text, language, kind, uri, layer, reveal, onCursor }: { fileKey: string; text: string; language: string; kind: 'added' | 'deleted' | 'plain'; uri?: string; layer?: ReviewLayer; reveal?: Reveal | null; onCursor?(line: number): void }): ReactElement {
  const container = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const [shown, setShown] = useState<monaco.editor.ICodeEditor | null>(null)
  const tint = useRef<monaco.editor.IEditorDecorationsCollection | null>(null)

  useEffect(() => {
    if (!container.current) return
    ensureTheme()
    const created = monaco.editor.create(container.current, { ...SHARED, theme: THEME, model: null })
    editor.current = created
    setShown(created)
    tint.current = created.createDecorationsCollection()
    return () => {
      const model = created.getModel()
      created.dispose()
      release(model)
      editor.current = null
    }
  }, [])

  useEffect(() => {
    const current = editor.current
    if (!current) return
    const previous = current.getModel()
    const model = modelFor(uri, text, language)
    current.setModel(model)
    if (previous !== model) release(previous)
    tint.current?.set(
      kind === 'plain'
        ? []
        : [
            {
              range: new monaco.Range(1, 1, model.getLineCount(), 1),
              options: { isWholeLine: true, className: `er-whole-${kind}`, linesDecorationsClassName: `er-whole-${kind}-gutter` }
            }
          ]
    )
    current.setScrollTop(0)
  }, [fileKey, text, language, kind, uri])

  useReveal(shown, reveal, fileKey)
  useCursor(shown, onCursor)
  const portals = useReviewLayer(shown, layer)
  return (
    <>
      <div ref={container} style={{ position: 'absolute', inset: 0 }} />
      {portals}
    </>
  )
}
