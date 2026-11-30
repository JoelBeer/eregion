/**
 * Monaco, with only what a read-only viewer needs: the diff editor, folding, find, hover, bracket matching, the
 * context menu, copy, sticky scroll and following the code, plus every language's syntax colouring. The language services (the
 * TypeScript, JSON, CSS and HTML workers) are left out, so the only worker is the editor's own, which works out
 * the diff. All of it is bundled with the app: the page's CSP allows no script from elsewhere.
 */
import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/features/codicon/register'
import 'monaco-editor/features/diffEditor/register'
import 'monaco-editor/features/folding/register'
import 'monaco-editor/features/find/register'
import 'monaco-editor/features/hover/register'
import 'monaco-editor/features/bracketMatching/register'
import 'monaco-editor/features/contextmenu/register'
import 'monaco-editor/features/clipboard/register'
import 'monaco-editor/features/wordHighlighter/register'
import 'monaco-editor/features/stickyScroll/register'
import 'monaco-editor/features/readOnlyMessage/register'
// Following the code: Cmd-click, go to definition and peek (F12, Alt-F12), find usages (Shift-F12) and the outline.
import 'monaco-editor/features/gotoSymbol/register'
import 'monaco-editor/editor/contrib/gotoSymbol/browser/goToCommands'
import 'monaco-editor/features/referenceSearch/register'
import 'monaco-editor/features/quickOutline/register'
import 'monaco-editor/languages/definitions/register.all'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import { onThemeChange } from '../../theme'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

export const THEME = 'eregion'

/** A design token's value as #RRGGBB, for Monaco, which only takes hex colours. */
function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return /^#[0-9a-f]{6}$/i.test(value) ? value : fallback
}

let themed = false

/**
 * The code theme from the design tokens: the dark code background and the add/remove colours, in both app themes.
 * Made again when the app's theme changes, since the tokens' values do.
 */
export function ensureTheme(): void {
  if (themed) return
  themed = true
  defineTheme()
  onThemeChange(() => {
    // The new tokens apply once the document has restyled.
    requestAnimationFrame(() => {
      defineTheme()
      monaco.editor.setTheme(THEME)
    })
  })
}

function defineTheme(): void {
  const background = token('--forge-900', '#052E45')
  const text = token('--term-text', '#D6ECEF')
  const dim = token('--term-dim', '#7FA9B1')
  const add = token('--term-add', '#9FE8D8')
  const del = token('--term-del', '#FFB4A8')
  const region = token('--code-region-bg', '#0A3D5A')
  monaco.editor.defineTheme(THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [{ token: 'comment', foreground: dim.slice(1), fontStyle: 'italic' }],
    colors: {
      'editor.background': background,
      'editor.foreground': text,
      'editorGutter.background': background,
      'editorLineNumber.foreground': `${dim}99`,
      'editorLineNumber.activeForeground': text,
      'editor.lineHighlightBackground': '#FFFFFF0A',
      'editor.selectionBackground': '#76E1EF40',
      'editorStickyScroll.background': background,
      'diffEditor.insertedLineBackground': `${add}1F`,
      'diffEditor.insertedTextBackground': `${add}40`,
      'diffEditor.removedLineBackground': `${del}1F`,
      'diffEditor.removedTextBackground': `${del}40`,
      'diffEditorGutter.insertedLineBackground': `${add}33`,
      'diffEditorGutter.removedLineBackground': `${del}33`,
      'diffEditor.unchangedRegionBackground': region,
      'diffEditor.unchangedRegionForeground': dim,
      'diffEditor.unchangedCodeBackground': '#00000000',
      'diffEditor.diagonalFill': '#FFFFFF14'
    }
  })
}

export { monaco }
