/**
 * Skim reading: the start of every word is set in bold, so the eye can hop from word to word
 * instead of reading each one through. Pure text in, pieces out; the screens decide how bold looks.
 */

export interface SkimPiece {
  text: string
  bold: boolean
}

/** A word: letters (with their accents), and apostrophes or hyphens inside it. Numbers and symbols are left alone. */
const WORD = /\p{L}[\p{L}\p{M}]*(?:['’-][\p{L}\p{M}]+)*/gu

/** How many letters of a word to set in bold: one for a short word, about half of a longer one. */
export function skimLength(length: number): number {
  if (length <= 3) return 1
  return Math.ceil(length / 2)
}

/** Splits text into pieces, the start of each word marked bold. Joined back together, the pieces are the text. */
export function skimPieces(text: string): SkimPiece[] {
  const pieces: SkimPiece[] = []
  const push = (value: string, bold: boolean): void => {
    if (!value) return
    const last = pieces.at(-1)
    if (last && last.bold === bold) last.text += value
    else pieces.push({ text: value, bold })
  }
  let at = 0
  for (const match of text.matchAll(WORD)) {
    const word = match[0]
    const start = match.index
    push(text.slice(at, start), false)
    // Count letters, not UTF-16 units, so an accent or a letter outside the basic plane isn't cut in half.
    const letters = [...word]
    const bold = skimLength(letters.length)
    push(letters.slice(0, bold).join(''), true)
    push(letters.slice(bold).join(''), false)
    at = start + word.length
  }
  push(text.slice(at), false)
  return pieces
}

/** A document split at its `## ` headings, in order, for reading one section at a time. */
export interface DocSection {
  /** The heading's text; the part before the first heading is the summary. */
  title: string
  markdown: string
}

/**
 * Splits plan.md or spec.md into the sections to read one at a time. The opening part (under the `# ` title)
 * comes first as `summaryTitle`; a section with nothing written in it is left out.
 */
export function docSections(markdown: string, summaryTitle = 'Summary'): DocSection[] {
  const result: { title: string; lines: string[] }[] = [{ title: summaryTitle, lines: [] }]
  let fenced = false
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    const heading = fenced ? null : line.match(/^##\s+(.+?)\s*$/)
    if (heading) result.push({ title: heading[1], lines: [] })
    // The document's own title is on the screen already.
    else if (result.length > 1 || fenced || !/^#\s/.test(line)) result.at(-1)?.lines.push(line)
  }
  return result.map((section) => ({ title: section.title, markdown: section.lines.join('\n').trim() })).filter((section) => section.markdown)
}
