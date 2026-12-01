import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { fuzzyFilter, type NavLocation } from '@shared/nav'
import { errorMessage } from '../../hooks'
import { useRepoFiles } from './AllFiles'

/** LSP symbol kinds worth naming in a list. */
const KIND_NAMES: Record<number, string> = { 5: 'class', 6: 'method', 7: 'property', 10: 'enum', 11: 'interface', 12: 'function', 13: 'variable', 14: 'constant', 23: 'struct', 26: 'type' }

interface Item {
  key: string
  repo: string
  label: string
  detail: string
  location: Pick<NavLocation, 'path' | 'line' | 'column'>
}

export type QuickOpenMode = 'files' | 'symbols' | 'everywhere'

const LABELS: Record<QuickOpenMode, { dialog: string; input: string; placeholder: string }> = {
  files: { dialog: 'Go to file', input: 'File name', placeholder: 'Go to file: type part of a name' },
  symbols: { dialog: 'Search symbols', input: 'Symbol name', placeholder: 'Search symbols: a class, method or function' },
  everywhere: { dialog: 'Search everywhere', input: 'File or symbol name', placeholder: 'Search everywhere: a file, class, method or function' }
}

/**
 * Go to file (Cmd-P), Search symbols (Cmd-T) and Search everywhere (Shift twice: files, then symbols): a box at the
 * top of the viewer that narrows as you type, with the arrow keys and Enter to open, and Escape to close.
 */
export function QuickOpen({ subject, repos, mode, onOpen, onClose }: { subject: string; repos: string[]; mode: QuickOpenMode; onOpen(repo: string, path: string, line: number, column: number): void; onClose(): void }): ReactElement {
  const wantsFiles = mode !== 'symbols'
  const wantsSymbols = mode !== 'files'
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const { files, error: filesError } = useRepoFiles(subject, repos, wantsFiles)
  const [symbols, setSymbols] = useState<Item[]>([])
  const [symbolError, setSymbolError] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    if (!wantsSymbols) return
    // Everywhere starts on symbols from two letters, so the first keystroke only narrows the files.
    if (query.trim().length < (mode === 'everywhere' ? 2 : 1)) {
      setSymbols([])
      return
    }
    setSearching(true)
    const timer = setTimeout(() => {
      Promise.all(repos.map(async (repo) => (await window.eregion.navWorkspaceSymbols(subject, repo, query)).map((symbol) => ({ repo, symbol }))))
        .then((found) => {
          setSymbols(
            found.flat().map(({ repo, symbol }, position) => ({
              key: `${repo}|${symbol.location.path}|${symbol.location.line}|${position}`,
              repo,
              label: symbol.name,
              detail: `${KIND_NAMES[symbol.kind] ?? 'symbol'}${symbol.container ? ` in ${symbol.container}` : ''} · ${symbol.location.path}:${symbol.location.line}`,
              location: symbol.location
            }))
          )
          setSymbolError(null)
        })
        .catch((caught: unknown) => setSymbolError(errorMessage(caught)))
        .finally(() => setSearching(false))
    }, 200)
    return () => clearTimeout(timer)
  }, [mode, wantsSymbols, query, repos, subject])

  const items = useMemo<Item[]>(() => {
    if (mode === 'symbols') return symbols
    const all = [...files.entries()].flatMap(([repo, list]) => list.map((path) => (repos.length > 1 ? `${repo}/${path}` : path)))
    const matched = fuzzyFilter(query, all, mode === 'everywhere' ? 20 : 50).map((shown): Item => {
      const repo = repos.length > 1 ? (repos.find((name) => shown.startsWith(`${name}/`)) ?? repos[0]) : repos[0]
      const path = repos.length > 1 ? shown.slice(repo.length + 1) : shown
      const slash = path.lastIndexOf('/')
      return { key: shown, repo, label: path.slice(slash + 1), detail: repos.length > 1 ? `${repo}/${path.slice(0, slash + 1)}` : path.slice(0, slash + 1), location: { path, line: 1, column: 1 } }
    })
    // Everywhere: an empty box lists nothing; files come first, then the language server's symbols.
    if (mode === 'everywhere') return query.trim() ? [...matched, ...symbols] : []
    return matched
  }, [mode, symbols, files, query, repos])

  useEffect(() => setIndex(0), [query, mode])

  const open = (item: Item | undefined): void => {
    if (!item) return
    onOpen(item.repo, item.location.path, item.location.line, item.location.column)
    onClose()
  }
  // Everywhere still finds files when the language server can't answer, so its error is only a note there.
  const error = mode === 'files' ? filesError : mode === 'symbols' ? symbolError : filesError
  const symbolNote = mode === 'everywhere' && symbolError && query.trim() ? `Symbols aren't available: ${symbolError}` : null
  const labels = LABELS[mode]

  return (
    <div role="dialog" aria-label={labels.dialog} style={{ position: 'absolute', top: 8, left: '50%', transform: 'translateX(-50%)', width: 'min(640px, 90%)', zIndex: 20, background: 'var(--surface-0, #FFFFFF)', border: '1px solid var(--border-300)', borderRadius: 10, boxShadow: '0 12px 32px rgba(5, 46, 69, 0.25)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <input
        className="input"
        autoFocus
        aria-label={labels.input}
        placeholder={labels.placeholder}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onBlur={onClose}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
          else if (event.key === 'ArrowDown') setIndex((value) => Math.min(value + 1, items.length - 1))
          else if (event.key === 'ArrowUp') setIndex((value) => Math.max(value - 1, 0))
          else if (event.key === 'Enter') open(items[index])
          else return
          event.preventDefault()
        }}
        style={{ border: 'none', borderBottom: '1px solid var(--border-200)', borderRadius: 0, fontSize: 14 }}
      />
      <ul role="listbox" style={{ listStyle: 'none', margin: 0, padding: 4, maxHeight: 360, overflowY: 'auto' }}>
        {error && <li className="error-text" style={{ padding: 8 }}>{error}</li>}
        {!error && mode === 'symbols' && !query.trim() && <li className="muted" style={{ padding: 8, fontSize: 13 }}>Type a name. Symbols come from the language server, which starts if it isn't running.</li>}
        {!error && mode === 'everywhere' && !query.trim() && <li className="muted" style={{ padding: 8, fontSize: 13 }}>Type part of a file name or a symbol. Files come first; classes, methods and functions follow from the language server.</li>}
        {!error && searching && items.length === 0 && <li className="muted" style={{ padding: 8, fontSize: 13 }}>Searching…</li>}
        {!error && searching && items.length > 0 && mode === 'everywhere' && <li className="muted" style={{ padding: '4px 8px', fontSize: 12 }}>Searching symbols…</li>}
        {!error && !searching && query.trim() && items.length === 0 && <li className="muted" style={{ padding: 8, fontSize: 13 }}>Nothing matches.</li>}
        {symbolNote && <li className="muted" style={{ padding: 8, fontSize: 12 }}>{symbolNote}</li>}
        {items.map((item, position) => (
          <li
            key={item.key}
            role="option"
            aria-selected={position === index}
            onMouseDown={(event) => {
              event.preventDefault()
              open(item)
            }}
            onMouseEnter={() => setIndex(position)}
            style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '5px 8px', borderRadius: 6, cursor: 'pointer', background: position === index ? 'var(--primary-50, #E4F1F8)' : 'none' }}
          >
            <span className="mono" style={{ fontSize: 13, fontWeight: 600 }}>
              {item.label}
            </span>
            <span className="mono muted" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {item.detail}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
