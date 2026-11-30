import { describe, expect, it } from 'vitest'
import { docSections, skimLength, skimPieces } from './skim'

const bold = (text: string): string[] => skimPieces(text).filter((piece) => piece.bold).map((piece) => piece.text)

describe('skimPieces', () => {
  it('sets one letter of a short word and about half of a longer one in bold', () => {
    expect(skimLength(1)).toBe(1)
    expect(skimLength(3)).toBe(1)
    expect(skimLength(4)).toBe(2)
    expect(skimLength(7)).toBe(4)
    expect(bold('Review the plan carefully')).toEqual(['Rev', 't', 'pl', 'caref'])
  })

  it('gives back the same text when the pieces are joined', () => {
    const text = "It's a well-known café: 3 steps, `two` files (see #12)."
    expect(skimPieces(text).map((piece) => piece.text).join('')).toBe(text)
  })

  it('leaves numbers, symbols and spacing alone', () => {
    expect(bold('8100 + 42 → #12')).toEqual([])
    expect(skimPieces('  ')).toEqual([{ text: '  ', bold: false }])
    expect(skimPieces('')).toEqual([])
  })

  it('treats a word with an apostrophe or hyphen as one word', () => {
    expect(bold("doesn't")).toEqual(['does'])
    expect(bold('read-only')).toEqual(['read-'])
  })

  it('handles accented letters', () => {
    expect(bold('über naïve')).toEqual(['üb', 'naï'])
  })
})

describe('docSections', () => {
  const plan = ['# ABC-1 · Title', '', 'What changes for the user.', '', '## Affected repos', '- app: changes · why', '', '## Steps', '1. [app] Do it', '', '## Open questions', '', '## Done when', '- It works'].join('\n')

  it('splits a plan at its headings, with the opening paragraph first', () => {
    expect(docSections(plan)).toEqual([
      { title: 'Summary', markdown: 'What changes for the user.' },
      { title: 'Affected repos', markdown: '- app: changes · why' },
      { title: 'Steps', markdown: '1. [app] Do it' },
      { title: 'Done when', markdown: '- It works' }
    ])
  })

  it('leaves out the opening part when it only holds the title', () => {
    expect(docSections('# Spec · ABC-1\n\n## Problem\nIt breaks.').map((section) => section.title)).toEqual(['Problem'])
  })

  it('keeps a heading inside a code block as code', () => {
    const sections = docSections('## Steps\n```\n## not a heading\n```')
    expect(sections).toHaveLength(1)
    expect(sections[0].markdown).toContain('## not a heading')
  })
})
