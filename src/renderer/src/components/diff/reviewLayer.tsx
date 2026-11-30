import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { monaco } from './monaco'

/** A block drawn between lines of code: a comment thread, or the box for a new comment. */
export interface Zone {
  key: string
  /** The line it sits under (0 for above the first line). */
  after: number
  /**
   * Order among blocks under the same line. The diff editor draws removed lines as blocks too; a thread on a removed
   * line goes after them (`after-removed`), one on a line of the new file before them.
   */
  order?: 'before-removed' | 'after-removed'
  content: ReactNode
}

/** Threads and commenting for one code editor. */
export interface ReviewLayer {
  /** Changes when the file changes, so the zones are made again for the new model. */
  fileKey: string
  zones: Zone[]
  /** Lines that take a comment: a + shows in the margin when you point at one. */
  commentable: Set<number>
  /** Clicking the +: the line, and the first line of the selection when you'd selected several. */
  onComment?(line: number, startLine: number | null): void
}

/** Events the editor would otherwise act on (moving the cursor, its shortcuts) while you type in a comment. */
const KEEP_FROM_EDITOR = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick', 'contextmenu', 'keydown', 'keyup', 'keypress', 'paste', 'copy', 'cut', 'focusin']

interface Placed {
  zone: monaco.editor.IViewZone
  id: string
  dom: HTMLDivElement
  /** The view zone's own (empty) node: Monaco hides it when the zone is out of view. */
  spacer: HTMLDivElement
}

let widgets = 0

/**
 * Draws a review layer into an editor. Each zone is a view zone that makes room between the lines, with the
 * content in an overlay widget kept over that room: Monaco draws its text layer above view zones, so anything
 * clickable inside one never gets the click (VS Code's own zone widgets work the same way). The content is a
 * React portal, and the room follows its height. Pointing at a commentable line shows a + in the glyph margin.
 * Returns the portals to render.
 */
export function useReviewLayer(editor: monaco.editor.ICodeEditor | null, layer: ReviewLayer | undefined): ReactNode {
  const [placed, setPlaced] = useState<Map<string, Placed>>(new Map())
  const observers = useRef<ResizeObserver[]>([])
  const signature = layer ? `${layer.fileKey}|${layer.zones.map((zone) => `${zone.key}@${zone.after}${zone.order ?? ''}`).join(',')}` : ''

  useEffect(() => {
    if (!editor || !layer) return
    const next = new Map<string, Placed>()
    const overlays: monaco.editor.IOverlayWidget[] = []
    const place = (dom: HTMLDivElement): void => {
      const layout = editor.getLayoutInfo()
      dom.style.left = `${layout.contentLeft}px`
      dom.style.width = `${Math.max(layout.width - layout.contentLeft - layout.verticalScrollbarWidth - layout.minimap.minimapWidth, 200)}px`
    }
    editor.changeViewZones((accessor) => {
      for (const item of layer.zones) {
        const dom = document.createElement('div')
        dom.className = 'er-zone'
        dom.style.position = 'absolute'
        dom.style.visibility = 'hidden'
        for (const type of KEEP_FROM_EDITOR) dom.addEventListener(type, (event) => event.stopPropagation())
        place(dom)
        const overlay: monaco.editor.IOverlayWidget = { getId: () => `eregion.zone.${++widgets}`, getDomNode: () => dom, getPosition: () => null }
        const id = overlay.getId()
        overlay.getId = () => id
        editor.addOverlayWidget(overlay)
        overlays.push(overlay)
        const spacer = document.createElement('div')
        const zone: monaco.editor.IViewZone = {
          afterLineNumber: item.after,
          heightInPx: 60,
          domNode: spacer,
          ordinal: item.order === 'after-removed' ? 20_000 : item.order === 'before-removed' ? 5_000 : undefined,
          onDomNodeTop: (top) => {
            dom.style.top = `${top}px`
            dom.style.visibility = 'visible'
          }
        }
        next.set(item.key, { zone, id: accessor.addZone(zone), dom, spacer })
      }
    })
    const relayout = editor.onDidLayoutChange(() => {
      for (const item of next.values()) place(item.dom)
    })
    // Monaco only reports the top of zones in view, so a zone scrolled away would leave its content behind.
    // Checked just after Monaco has drawn the scrolled view.
    let frame: ReturnType<typeof setTimeout> | undefined
    const scrolled = editor.onDidScrollChange(() => {
      clearTimeout(frame)
      frame = setTimeout(() => {
        for (const item of next.values()) item.dom.style.visibility = item.spacer.style.display === 'none' || !item.spacer.isConnected ? 'hidden' : 'visible'
      }, 30)
    })
    setPlaced(next)
    return () => {
      relayout.dispose()
      scrolled.dispose()
      clearTimeout(frame)
      for (const observer of observers.current) observer.disconnect()
      observers.current = []
      editor.changeViewZones((accessor) => {
        for (const item of next.values()) accessor.removeZone(item.id)
      })
      for (const overlay of overlays) editor.removeOverlayWidget(overlay)
    }
    // The zones are made again only when what's drawn where changes; their content re-renders through the portals.
  }, [editor, signature])

  // The + in the margin, on the commentable line you point at.
  const commentable = layer?.commentable
  const onComment = layer?.onComment
  useEffect(() => {
    if (!editor || !commentable || !onComment) return
    editor.updateOptions({ glyphMargin: true })
    const hover = editor.createDecorationsCollection()
    const lineOf = (event: monaco.editor.IEditorMouseEvent): number | null => {
      const type = event.target.type
      const types = monaco.editor.MouseTargetType
      if (type !== types.GUTTER_GLYPH_MARGIN && type !== types.GUTTER_LINE_NUMBERS && type !== types.CONTENT_TEXT && type !== types.CONTENT_EMPTY) return null
      const line = event.target.position?.lineNumber ?? null
      return line !== null && commentable.has(line) ? line : null
    }
    const disposables = [
      editor.onMouseMove((event) => {
        const line = lineOf(event)
        hover.set(line === null ? [] : [{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'er-comment-add', glyphMarginHoverMessage: { value: 'Comment on this line. Select several lines first to comment on all of them.' } } }])
      }),
      editor.onMouseLeave(() => hover.clear()),
      editor.onMouseDown((event) => {
        if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return
        const line = lineOf(event)
        if (line === null) return
        const selection = editor.getSelection()
        const startLine = selection && !selection.isEmpty() && selection.startLineNumber < line && selection.endLineNumber >= line && commentable.has(selection.startLineNumber) ? selection.startLineNumber : null
        onComment(line, startLine)
      })
    ]
    return () => {
      for (const disposable of disposables) disposable.dispose()
      hover.clear()
    }
  }, [editor, commentable, onComment])

  if (!editor || !layer) return null
  return layer.zones.map((item) => {
    const target = placed.get(item.key)
    if (!target) return null
    return createPortal(
      <ZoneContent
        onSize={(height) => {
          if (target.zone.heightInPx === height) return
          target.zone.heightInPx = height
          editor.changeViewZones((accessor) => accessor.layoutZone(target.id))
        }}
        observers={observers}
      >
        {item.content}
      </ZoneContent>,
      target.dom,
      item.key
    )
  })
}

function ZoneContent({ children, onSize, observers }: { children: ReactNode; onSize(height: number): void; observers: { current: ResizeObserver[] } }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const report = useRef(onSize)
  report.current = onSize
  useEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new ResizeObserver(() => report.current(Math.ceil(node.getBoundingClientRect().height)))
    observer.observe(node)
    observers.current.push(observer)
    report.current(Math.ceil(node.getBoundingClientRect().height))
    return () => observer.disconnect()
  }, [observers])
  return (
    <div ref={ref} className="er-zone-content">
      {children}
    </div>
  )
}
