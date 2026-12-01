import { describe, expect, it } from 'vitest'
import { findingComment, findingPlacement, parseFindings } from './agentReview'

const PATCH = ['diff --git a/a.php b/a.php', '--- a/a.php', '+++ b/a.php', '@@ -1,3 +1,4 @@', ' one', '+two', '+three', ' four', '@@ -20,2 +21,2 @@', '-old', '+new', ' end'].join('\n')

describe('parseFindings', () => {
  it('reads findings leniently, numbering ones without an id and leaving out ones it can’t use', () => {
    const text = JSON.stringify({
      summary: ' Adds invoices. ',
      findings: [
        { id: 'F1', severity: 'High', path: './a.php', line: 3, startLine: 2, title: 'Totals  ignore tax', body: 'Add the tax.' },
        { severity: 'nit', path: 'a.php', line: '4', start_line: 9, title: 'Name', body: '' },
        { path: 'b.php', line: null, body: 'The whole file needs a docblock.\nMore.' },
        { title: 'No path' },
        { path: 'c.php' }
      ]
    })
    const { summary, findings, problems } = parseFindings(text)
    expect(summary).toBe('Adds invoices.')
    expect(findings).toEqual([
      { id: 'F1', severity: 'high', path: 'a.php', line: 3, startLine: 2, title: 'Totals ignore tax', body: 'Add the tax.' },
      { id: 'F2', severity: 'low', path: 'a.php', line: 4, startLine: null, title: 'Name', body: '' },
      { id: 'F3', severity: 'medium', path: 'b.php', line: null, startLine: null, title: 'The whole file needs a docblock.', body: 'The whole file needs a docblock.\nMore.' }
    ])
    expect(problems).toEqual(['F4 has no "path"', 'F5 has nothing to say'])
  })

  it('says what’s wrong with a missing or broken file', () => {
    expect(parseFindings(null).problems).toEqual(["It didn't write findings.json"])
    expect(parseFindings('{').problems[0]).toMatch(/^findings.json isn't valid JSON/)
    expect(parseFindings('[]').problems).toEqual(['findings.json should be a JSON object'])
    expect(parseFindings('{"findings": {}}').problems).toEqual(['"findings" should be a list'])
    expect(parseFindings('{"summary": "Fine.", "findings": []}')).toEqual({ summary: 'Fine.', findings: [], problems: [] })
  })
})

describe('findingPlacement', () => {
  it('puts a finding on its line when the diff shows it, and on the file otherwise', () => {
    expect(findingPlacement({ line: 3, startLine: 2 }, PATCH, true)).toEqual({ kind: 'line', line: 3, startLine: 2 })
    expect(findingPlacement({ line: 21, startLine: null }, PATCH, true)).toEqual({ kind: 'line', line: 21, startLine: null })
    // A range that runs out of the diff keeps only its last line.
    expect(findingPlacement({ line: 21, startLine: 3 }, PATCH, true)).toEqual({ kind: 'line', line: 21, startLine: null })
    expect(findingPlacement({ line: 10, startLine: null }, PATCH, true)).toEqual({ kind: 'file' })
    expect(findingPlacement({ line: null, startLine: null }, PATCH, true)).toEqual({ kind: 'file' })
  })

  it('goes on the file when the diff isn’t of the PR’s latest commit, and stays here when the PR doesn’t change the file', () => {
    expect(findingPlacement({ line: 3, startLine: null }, PATCH, false)).toEqual({ kind: 'file' })
    expect(findingPlacement({ line: 3, startLine: null }, undefined, true)).toEqual({ kind: 'kept', reason: "This PR doesn't change that file" })
  })
})

describe('findingComment', () => {
  it('leads with the title, and names the lines when it’s on the whole file', () => {
    const finding = { title: 'Totals ignore tax', body: 'Add the tax.', line: 3, startLine: null }
    expect(findingComment(finding, { kind: 'line', line: 3, startLine: null })).toBe('**Totals ignore tax**\n\nAdd the tax.')
    expect(findingComment(finding, { kind: 'file' })).toBe('Line 3: **Totals ignore tax**\n\nAdd the tax.')
    expect(findingComment({ ...finding, startLine: 1 }, { kind: 'file' })).toBe('Lines 1–3: **Totals ignore tax**\n\nAdd the tax.')
    expect(findingComment({ title: 'Docblock', body: 'Docblock', line: null, startLine: null }, { kind: 'file' })).toBe('**Docblock**')
  })
})
