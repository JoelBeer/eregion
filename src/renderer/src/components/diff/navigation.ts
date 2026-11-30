/**
 * Following the code in Monaco: definition, references, hover and outline providers that ask Eregion's language
 * servers (through the main process), and an opener that sends jumps to another file to the diff viewer.
 * Monaco only shows a file in a peek or a jump when it has a model for it, so each answer's files are loaded first.
 */
import { modelUri, parseModelUri, type NavLocation } from '@shared/nav'
import { errorMessage } from '../../hooks'
import { monaco } from './monaco'
import { getNavigator } from './navigator'

let registered = false

/** A model for a file the viewer may show, loaded from the worktree when Monaco doesn't have it yet. */
export async function ensureModel(subject: string, repo: string, path: string): Promise<monaco.editor.ITextModel | null> {
  const uri = monaco.Uri.parse(modelUri(subject, repo, path))
  const existing = monaco.editor.getModel(uri)
  if (existing) return existing
  try {
    const { text, language } = await window.eregion.navReadFile(subject, repo, path)
    return monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, language, uri)
  } catch {
    return null
  }
}

/** A model for `uri`, reusing one Monaco already has (and updating its text), so a file is never loaded twice. */
export function modelFor(uri: string | undefined, text: string, language: string): monaco.editor.ITextModel {
  if (!uri) return monaco.editor.createModel(text, language)
  const parsed = monaco.Uri.parse(uri)
  const existing = monaco.editor.getModel(parsed)
  if (existing) {
    if (existing.getValue() !== text) existing.setValue(text)
    if (existing.getLanguageId() !== language) monaco.editor.setModelLanguage(existing, language)
    return existing
  }
  return monaco.editor.createModel(text, language, parsed)
}

async function toMonaco(subject: string, repo: string, locations: NavLocation[], limit = 40): Promise<monaco.languages.Location[]> {
  const result: monaco.languages.Location[] = []
  for (const location of locations.slice(0, limit)) {
    const model = await ensureModel(subject, repo, location.path)
    if (!model) continue
    result.push({ uri: model.uri, range: new monaco.Range(location.line, location.column, location.endLine, location.endColumn) })
  }
  return result
}

function where(model: monaco.editor.ITextModel): { subject: string; repo: string; path: string } | null {
  return parseModelUri(model.uri.toString())
}

/** Registers the providers and the opener once, for the languages the servers read. */
export function registerNavigation(): void {
  if (registered) return
  registered = true
  const languages = ['php']
  for (const language of languages) {
    monaco.languages.registerDefinitionProvider(language, {
      provideDefinition: async (model, position) => {
        const at = where(model)
        if (!at) return null
        try {
          const found = await window.eregion.navDefinition(at.subject, at.repo, at.path, position.lineNumber, position.column)
          if (found.length > 0) {
            getNavigator()?.notice(null)
            return toMonaco(at.subject, at.repo, found)
          }
        } catch (error) {
          getNavigator()?.notice(errorMessage(error))
        }
        // Nothing from the server (not set up, still indexing, or a name it can't follow, like an Eloquent relation
        // without IDE helpers): fall back to where the name is declared, by text.
        const word = model.getWordAtPosition(position)?.word
        if (!word) return null
        const matches = await window.eregion.navTextSearch(at.subject, at.repo, word, 'definition').catch(() => [])
        if (matches.length === 0) return null
        getNavigator()?.notice('Showing text matches, which may not be exact')
        return toMonaco(
          at.subject,
          at.repo,
          matches.map((match) => ({ path: match.path, line: match.line, column: match.column, endLine: match.line, endColumn: match.column + word.length }))
        )
      }
    })
    monaco.languages.registerReferenceProvider(language, {
      provideReferences: async (model, position) => {
        const at = where(model)
        if (!at) return null
        try {
          const found = await window.eregion.navReferences(at.subject, at.repo, at.path, position.lineNumber, position.column)
          getNavigator()?.notice(null)
          return toMonaco(at.subject, at.repo, found, 100)
        } catch (error) {
          getNavigator()?.notice(errorMessage(error))
          const word = model.getWordAtPosition(position)?.word
          if (!word) return null
          const matches = await window.eregion.navTextSearch(at.subject, at.repo, word).catch(() => [])
          getNavigator()?.notice('Showing text matches, which may not be exact')
          return toMonaco(at.subject, at.repo, matches.map((match) => ({ path: match.path, line: match.line, column: match.column, endLine: match.line, endColumn: match.column + word.length })), 100)
        }
      }
    })
    monaco.languages.registerHoverProvider(language, {
      provideHover: async (model, position) => {
        const at = where(model)
        // Hovering never starts a server: only one already running is asked.
        const state = at ? getNavigator()?.status(at.repo)?.state : undefined
        if (!at || (state !== 'ready' && state !== 'indexing')) return null
        const text = await window.eregion.navHover(at.subject, at.repo, at.path, position.lineNumber, position.column).catch(() => null)
        return text ? { contents: [{ value: text }] } : null
      }
    })
    monaco.languages.registerDocumentSymbolProvider(language, {
      provideDocumentSymbols: async (model) => {
        const at = where(model)
        if (!at) return null
        const symbols = await window.eregion.navDocumentSymbols(at.subject, at.repo, at.path).catch(() => [])
        const convert = (symbol: (typeof symbols)[number]): monaco.languages.DocumentSymbol => ({
          name: symbol.name,
          detail: symbol.detail,
          kind: (symbol.kind - 1) as monaco.languages.SymbolKind,
          tags: [],
          range: new monaco.Range(symbol.line, symbol.column, symbol.endLine, symbol.endColumn),
          selectionRange: new monaco.Range(symbol.line, symbol.column, symbol.line, symbol.column),
          children: symbol.children.map(convert)
        })
        return symbols.map(convert)
      }
    })
  }
  // A jump to another file (Cmd-click, F12, or a result in a peek) opens it in the viewer.
  monaco.editor.registerEditorOpener({
    openCodeEditor: (_source, resource, selectionOrPosition) => {
      const target = parseModelUri(resource.toString())
      const active = getNavigator()
      if (!target || !active || target.subject !== active.subject) return false
      const line = selectionOrPosition ? ('startLineNumber' in selectionOrPosition ? selectionOrPosition.startLineNumber : selectionOrPosition.lineNumber) : 1
      const column = selectionOrPosition ? ('startColumn' in selectionOrPosition ? selectionOrPosition.startColumn : selectionOrPosition.column) : 1
      active.open(target.repo, target.path, line, column)
      return true
    }
  })
}

/** The models Eregion made for a diff, disposed once the viewer has closed (after its editors let go of them). */
export function disposeModels(subject: string): void {
  setTimeout(() => {
    for (const model of monaco.editor.getModels()) {
      if (model.isAttachedToEditor()) continue
      if (parseModelUri(model.uri.toString())?.subject === subject || model.uri.scheme === 'eregion-base') model.dispose()
    }
  }, 0)
}
