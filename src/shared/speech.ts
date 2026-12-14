import type { AgentEvent } from './agent'

/**
 * Reading agents' replies aloud with the system's own voices. A reply is written to be read on screen, so what's
 * spoken is the prose: code, tables and link addresses stay on screen.
 */

/**
 * When to read replies aloud: after you spoke to the agent, after any message you sent it (typed or spoken), every
 * reply (agents working on their own too, such as a stage describing its work), or never.
 */
export type SpeakReplies = 'dictated' | 'sent' | 'always' | 'off'

export const SPEAK_REPLIES: { value: SpeakReplies; label: string }[] = [
  { value: 'dictated', label: 'When I spoke to the agent' },
  { value: 'sent', label: 'When I sent the agent a message' },
  { value: 'always', label: 'Always' },
  { value: 'off', label: 'Never' }
]

export const SPEECH_RATES: { value: number; label: string }[] = [
  { value: 0.9, label: 'Slower' },
  { value: 1, label: 'Normal' },
  { value: 1.15, label: 'Faster' },
  { value: 1.3, label: 'Fastest' }
]

const fileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

/** Ends a line with a full stop when it has no punctuation of its own, so the voice pauses between list items. */
function closed(line: string): string {
  return /[.!?:;,]$/.test(line) ? line : `${line}.`
}

/** A reply's markdown as plain sentences to speak: no code blocks, tables, link addresses or formatting marks. */
export function speakable(markdown: string): string {
  const lines = markdown
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('|') && !/^[-*_]{3,}$/.test(line) && !line.startsWith('>'))
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^([-*+]|\d+[.)])\s+(\[[ x]\]\s+)?/i, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/<?https?:\/\/[^\s>)]+>?/g, 'a link')
        .replace(/`([^`]+)`/g, (_, code: string) => (/[\\/]/.test(code) && !/\s/.test(code) ? fileName(code) : code))
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,!?:;]|$)/g, '$1$2')
        .replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s).,!?:;]|$)/g, '$1$2')
        .trim()
    )
    .filter(Boolean)
    .map(closed)
  return lines.join(' ').replace(/\s+/g, ' ').trim()
}

/**
 * Text in pieces of a sentence or so. Each is spoken on its own, so a long reply doesn't stall (Chromium cuts off
 * a long single utterance on some systems) and Stop takes effect at once.
 */
export function speechChunks(text: string, longest = 240): string[] {
  const sentences = text.split(/(?<=[.!?])\s+/)
  const chunks: string[] = []
  for (const sentence of sentences.map((part) => part.trim()).filter(Boolean)) {
    if (sentence.length <= longest) {
      chunks.push(sentence)
      continue
    }
    let rest = sentence
    while (rest.length > longest) {
      const cut = Math.max(rest.lastIndexOf(', ', longest), rest.lastIndexOf(' ', longest))
      const at = cut > longest / 2 ? cut + 1 : longest
      chunks.push(rest.slice(0, at).trim())
      rest = rest.slice(at).trim()
    }
    if (rest) chunks.push(rest)
  }
  return chunks
}

/**
 * The replies to read aloud from `events[from]` on. With `dictated`, a reply is read only when the message it
 * answers (the last of yours before it) was spoken; with `sent`, when there is a message of yours before it at all,
 * so an agent that started on its own (a stage) stays quiet until you write to it.
 */
export function repliesToSpeak(events: AgentEvent[], from: number, mode: SpeakReplies): string[] {
  if (mode === 'off') return []
  const replies: string[] = []
  let answering: Answering = 'nothing'
  events.forEach((event, index) => {
    if (event.kind === 'user') answering = event.dictated ? 'spoken' : 'typed'
    else if (event.kind === 'text' && index >= from && reads(mode, answering)) replies.push(event.text)
  })
  return replies
}

type Answering = 'nothing' | 'typed' | 'spoken'

function reads(mode: SpeakReplies, answering: Answering): boolean {
  return mode === 'always' || (mode === 'sent' && answering !== 'nothing') || (mode === 'dictated' && answering === 'spoken')
}

/** Whether a reply arriving now would be read aloud: what the agent writes as it streams in follows the same rule. */
export function speaksNext(events: AgentEvent[], mode: SpeakReplies): boolean {
  if (mode === 'off') return false
  const last = events.findLast((event) => event.kind === 'user')
  return reads(mode, last?.kind === 'user' ? (last.dictated ? 'spoken' : 'typed') : 'nothing')
}

/**
 * How much of a reply that's still being written can be read aloud already: up to the end of its last finished
 * sentence or line. Never inside a code block, and never part way through a table row or quote, which are dropped
 * whole once their line is finished.
 */
export function speakableSoFar(draft: string): number {
  let end = 0
  let fenced = false
  let at = 0
  for (const line of draft.split('\n')) {
    const finished = at + line.length < draft.length
    const trimmed = line.trim()
    if (trimmed.startsWith('```')) fenced = !fenced
    if (finished) {
      if (!fenced) end = at + line.length + 1
    } else if (!fenced && !/^[|>]/.test(trimmed) && !trimmed.startsWith('```')) {
      // The line being written: up to its last full stop, question or exclamation mark that ends a sentence.
      const sentences = [...line.matchAll(/[.!?]["')\]]*(?=\s)/g)]
      const last = sentences.at(-1)
      if (last?.index !== undefined) end = at + last.index + last[0].length
    }
    at += line.length + 1
  }
  return end
}

/**
 * Added to each message you speak in talk mode, so whichever agent it is answers for the ear. It's sent with your
 * words but isn't shown as part of them.
 */
export const TALK_NOTE =
  "(Talk mode: I'm speaking to you and your reply will be read aloud. Answer in a few short spoken sentences, in plain words. Leave out lists, tables, code and file paths unless I ask for them. Ask me one question at a time. Before a long piece of work, say in a sentence what you're about to do.)"

/**
 * Whisper's usual output for a breath, a cough or room noise, which talk mode mustn't send as a message: blank
 * markers, and the stock phrases it makes up from silence.
 */
export function isNoise(text: string): boolean {
  const plain = text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, '')
    .replace(/[^\p{L}\p{N}' ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  return plain === '' || ['you', 'thank you', 'thanks for watching', 'thank you for watching', 'bye', 'uh', 'um', 'hmm', 'mm'].includes(plain)
}

/** Talk mode's wait after you stop talking before it sends what you said. */
export const TALK_PAUSES: { value: number; label: string }[] = [
  { value: 500, label: 'Short: half a second' },
  { value: 800, label: 'Normal: under a second' },
  { value: 1300, label: 'Long: for thinking aloud' }
]

export interface VoiceOption {
  name: string
  lang: string
  voiceURI: string
  localService: boolean
}

/** Sound effects rather than voices, from macOS's list. */
const NOVELTY = new Set(['Albert', 'Bad News', 'Bahh', 'Bells', 'Boing', 'Bubbles', 'Cellos', 'Deranged', 'Good News', 'Hysterical', 'Jester', 'Organ', 'Pipe Organ', 'Princess', 'Superstar', 'Trinoids', 'Whisper', 'Wobble', 'Zarvox'])

/** Voices that sound like a person, where the system has several for a language. */
const NATURAL = new Set(['Samantha', 'Daniel', 'Karen', 'Moira', 'Tessa', 'Serena', 'Ava', 'Allison', 'Susan', 'Tom', 'Alex', 'Zoe', 'Evan', 'Nathan', 'Jamie', 'Kate', 'Oliver', 'Anna', 'Thomas', 'Amélie', 'Mónica', 'Paulina', 'Alice', 'Xander', 'Ellen', 'Luciana', 'Joana'])

/** The name before any "(Premium)" or "(English (United Kingdom))". */
const baseName = (name: string): string => name.replace(/\s*\(.*$/, '').trim()

/** A voice's name for a list: "Daniel · en-GB", "Zoe (Premium) · en-US", without macOS's long "(English (United Kingdom))". */
export function voiceLabel(voice: Pick<VoiceOption, 'name' | 'lang'>): string {
  const quality = /\((premium|enhanced)\)/i.exec(voice.name)?.[0] ?? ''
  return `${[baseName(voice.name), quality].filter(Boolean).join(' ')} · ${voice.lang.replace('_', '-')}`
}

/** The voices for a language (a Whisper code such as "en"), without the novelty ones. */
export function voicesFor<V extends VoiceOption>(voices: V[], language: string): V[] {
  return voices.filter((voice) => voice.lang.toLowerCase().split(/[-_]/)[0] === language && !NOVELTY.has(baseName(voice.name)))
}

/** How good a voice is likely to sound: downloaded high-quality voices first, then the natural-sounding ones. */
function quality(voice: VoiceOption, locale: string): number {
  const premium = /\((premium|natural)\)|\bnatural\b/i.test(voice.name) ? 4 : /\(enhanced\)/i.test(voice.name) ? 3 : 0
  const natural = NATURAL.has(baseName(voice.name)) ? 2 : 0
  const local = voice.lang.toLowerCase().replace('_', '-') === locale.toLowerCase() ? 1 : 0
  return premium + natural + local
}

/** The voice to use: the one chosen, if it's still there, or the best for the language and your locale. */
export function pickVoice<V extends VoiceOption>(voices: V[], language: string, locale: string, chosen: string | null): V | null {
  const options = voicesFor(voices, language)
  const kept = chosen ? options.find((voice) => voice.voiceURI === chosen) : undefined
  if (kept) return kept
  return [...options].sort((a, b) => quality(b, locale) - quality(a, locale))[0] ?? null
}

/**
 * Code names said as words, for the walkthrough: `exportRows` "export rows", `MAX_EXPORT_ROWS` "max export rows",
 * `ExportController::store` "export controller store", `CaseFile.php` "case file". Ordinary words are left alone,
 * and so are short all-capital ones (API, ULID), which a voice spells out well enough.
 */
export function sayCode(text: string): string {
  const split = (word: string): string =>
    word
      .replace(/\.(php|ts|tsx|js|jsx|py|rb|go|rs|java|kt|sql|json|ya?ml|md|vue|blade)\b/gi, '')
      .replace(/::|->|\.|_|\\|\//g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
  return text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[A-Za-z_\\/][\w\\/]*(?:(?:::|->|\.)[A-Za-z_]\w*)*(?:\(\))?/g, (word) => {
      const bare = word.replace(/\(\)$/, '')
      const isCode = /[a-z][A-Z]/.test(bare) || /_/.test(bare) || /::|->/.test(bare) || /\.(php|ts|tsx|js|jsx|py|rb|go|rs|java|kt|sql|json|ya?ml|md|vue)$/i.test(bare) || /^[A-Z][a-z]+[A-Z]/.test(bare)
      if (!isCode) return word
      if (/^[A-Z0-9]+$/.test(bare) && bare.length <= 5) return word
      return split(bare)
    })
}
