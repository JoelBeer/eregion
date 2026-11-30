import type { AgentEvent } from './agent'

/** One tool call and, once it's back, its result. */
export interface ToolCall {
  id: string
  name: string
  summary: string
  /** What it's for, in the agent's own words, when it said. */
  title?: string
  /** Its place in the events, so a view can tell an earlier run's calls from the current run's. */
  index: number
  result: { ok: boolean; output: string } | null
}

/**
 * The conversation as a session panel shows it: each thing the agent says, with the tool calls it made
 * before saying anything else folded under it, and the lines from you and from Eregion in between.
 */
export type ConversationBlock =
  | { kind: 'say'; key: string; text: string; tools: ToolCall[] }
  | { kind: 'tools'; key: string; tools: ToolCall[] }
  | { kind: 'user'; key: string; text: string; dictated?: boolean; delivery?: 'now' | 'queue' }
  | { kind: 'system' | 'error'; key: string; text: string }

export function conversationBlocks(events: AgentEvent[]): ConversationBlock[] {
  const results = new Map<string, { ok: boolean; output: string }>()
  for (const event of events) if (event.kind === 'tool-result') results.set(event.id, { ok: event.ok, output: event.output })
  const blocks: ConversationBlock[] = []
  events.forEach((event, index) => {
    const key = String(index)
    switch (event.kind) {
      case 'tool': {
        const call: ToolCall = { id: event.id, name: event.name, summary: event.summary, index, result: results.get(event.id) ?? null, ...(event.title ? { title: event.title } : {}) }
        const last = blocks.at(-1)
        if (last && (last.kind === 'say' || last.kind === 'tools')) last.tools.push(call)
        else blocks.push({ kind: 'tools', key, tools: [call] })
        return
      }
      case 'text':
        blocks.push({ kind: 'say', key, text: event.text, tools: [] })
        return
      case 'user':
        blocks.push({ kind: 'user', key, text: event.text, dictated: event.dictated, delivery: event.delivery })
        return
      case 'result':
        if (!event.ok) blocks.push({ kind: 'error', key, text: event.text || 'The agent stopped with an error.' })
        return
      case 'system':
      case 'error':
        blocks.push({ kind: event.kind, key, text: event.text })
    }
  })
  return blocks
}

type ToolKind = 'command' | 'read' | 'edit' | 'search' | 'web' | 'other'

export function toolKind(name: string): ToolKind {
  if (/^(bash|shell|command|exec)/i.test(name)) return 'command'
  if (/^(read|notebookread|view)$/i.test(name)) return 'read'
  if (/^(edit|multiedit|write|notebookedit|apply_patch)$/i.test(name)) return 'edit'
  if (/^(grep|glob|ls|search|find)$/i.test(name)) return 'search'
  if (/^(webfetch|websearch|web_search)$/i.test(name)) return 'web'
  return 'other'
}

const WORDS: Record<ToolKind, (n: number) => string> = {
  command: (n) => `ran ${n} ${n === 1 ? 'command' : 'commands'}`,
  read: (n) => `read ${n} ${n === 1 ? 'file' : 'files'}`,
  edit: (n) => `edited ${n} ${n === 1 ? 'file' : 'files'}`,
  search: (n) => `searched ${n} ${n === 1 ? 'time' : 'times'}`,
  web: (n) => `looked up ${n} ${n === 1 ? 'page' : 'pages'}`,
  other: (n) => `used ${n} ${n === 1 ? 'tool' : 'tools'}`
}

/** What a burst of tool calls did, in a few words: "Ran 3 commands, read 2 files". */
export function describeTools(tools: Pick<ToolCall, 'name'>[]): string {
  const counts = new Map<ToolKind, number>()
  for (const tool of tools) counts.set(toolKind(tool.name), (counts.get(toolKind(tool.name)) ?? 0) + 1)
  const order: ToolKind[] = ['command', 'read', 'edit', 'search', 'web', 'other']
  const text = order
    .filter((kind) => counts.has(kind))
    .map((kind) => WORDS[kind](counts.get(kind) as number))
    .join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const fileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

function clip(text: string, length: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > length ? `${flat.slice(0, length - 1).trimEnd()}…` : flat
}

/** "A", "A and B", or "A, B and 2 more". */
function listed(names: string[]): string {
  const unique = [...new Set(names)]
  if (unique.length <= 2) return unique.join(' and ')
  return `${unique.slice(0, 2).join(', ')} and ${unique.length - 2} more`
}

/** A sentence's first letter in lower case, unless it starts a name or an acronym ("PHP", "README"). */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text
}

/**
 * What a burst of tool calls was for, as a title: "Check git status, read Game.tsx and score.ts, edited score.ts".
 * A command uses the agent's own description of it when there is one, and the command itself otherwise; files are
 * named, and grouped by what was done to them. At most three parts, then "and N more".
 */
export function stepTitle(tools: Pick<ToolCall, 'name' | 'summary' | 'title'>[]): string {
  const parts: string[] = []
  const groups = new Map<string, { at: number; names: string[] }>()
  const group = (verb: string, name: string): void => {
    const existing = groups.get(verb)
    if (existing) existing.names.push(name)
    else {
      groups.set(verb, { at: parts.length, names: [name] })
      parts.push(verb)
    }
  }
  for (const tool of tools) {
    const summary = tool.summary.trim()
    const kind = toolKind(tool.name)
    if (tool.title) parts.push(tool.title.replace(/[.\s]+$/, ''))
    else if (kind === 'command') parts.push(`ran ${clip(summary.replace(/^\$\s*/, ''), 40)}`)
    else if (kind === 'read') group('read', fileName(summary.replace(/^read\s+/, '')))
    else if (kind === 'edit') group('edited', fileName(summary.replace(/^(edited|wrote)\s+/, '')))
    else if (kind === 'search') group(summary.startsWith('listed') ? 'listed' : 'searched for', clip(summary.replace(/^(searched for|searched|listed)\s+/, '').replace(/\s+in\s+\S+$/, ''), 30))
    else if (kind === 'web') group('looked up', clip(summary.replace(/^(fetched|searched the web for|searched)\s+/, '').replace(/^https?:\/\/([^/]+).*$/, '$1'), 30))
    else parts.push(clip(summary, 40))
  }
  const phrases = parts.map((part, index) => {
    const names = [...groups.entries()].find(([verb, entry]) => verb === part && entry.at === index)?.[1].names
    return names ? `${part} ${listed(names)}` : part
  })
  const shown = phrases.slice(0, 3).map((phrase, index) => (index === 0 ? phrase : lowerFirst(phrase)))
  const text = shown.join(', ') + (phrases.length > 3 ? ` and ${phrases.length - 3} more` : '')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
