import { describe, expect, it } from 'vitest'
import { checksApprovalBlockers, diffLines, evidenceFiles, formatJson, isEvidencePath, parseChecks, parseProof, proofIssues } from './proof'

const CHECKS = `# PP-412 · Checks

## C1 · Orders list returns a status
- Kind: api
- Covers: S2
- Do: log in as the test user and GET /api/orders
- Expect: 200, and every order has a status
- Before: orders have no status field

## C2 · Orders page shows a status badge
- Kind: ui
- Covers: S3
- Do: open /orders
- Expect: each row shows a badge

## Not checked
- S1: covered by the unit tests, nothing to see from outside
`

describe('parseChecks', () => {
  it('reads each check, what it covers, and what is left unchecked', () => {
    const parsed = parseChecks(CHECKS, ['S1', 'S2', 'S3'])
    expect(parsed.problems).toEqual([])
    expect(parsed.checks).toEqual([
      { id: 'C1', title: 'Orders list returns a status', kind: 'api', covers: ['S2'], do: 'log in as the test user and GET /api/orders', expect: '200, and every order has a status', before: 'orders have no status field' },
      { id: 'C2', title: 'Orders page shows a status badge', kind: 'ui', covers: ['S3'], do: 'open /orders', expect: 'each row shows a badge', before: null }
    ])
    expect(parsed.notChecked).toEqual([{ id: 'S1', reason: 'covered by the unit tests, nothing to see from outside' }])
  })

  it('reads a note after the behaviour, and several behaviours on one line', () => {
    const more = CHECKS.replace(
      '- S1: covered by the unit tests, nothing to see from outside',
      "- S1: covered by the unit tests, nothing to see from outside\n- S2 (part): re-running a restore that stopped partway can't be staged; `CascadeRestoreTest` proves it.\n- S4, S5: only the scheduler runs these"
    )
    const parsed = parseChecks(more, ['S1', 'S2', 'S3', 'S4', 'S5'])
    expect(parsed.problems).toEqual([])
    expect(parsed.notChecked).toEqual([
      { id: 'S1', reason: 'covered by the unit tests, nothing to see from outside' },
      { id: 'S2', reason: "part: re-running a restore that stopped partway can't be staged; `CascadeRestoreTest` proves it." },
      { id: 'S4', reason: 'only the scheduler runs these' },
      { id: 'S5', reason: 'only the scheduler runs these' }
    ])
    expect(parseChecks(CHECKS.replace('- S1: covered', '- Unit tests cover'), ['S1', 'S2', 'S3']).problems[0]).toMatch(/^Can't read "- Unit tests cover/)
  })

  it('wants every spec behaviour covered or listed as not checked', () => {
    expect(parseChecks(CHECKS, ['S1', 'S2', 'S3', 'S4']).problems).toEqual(['S4 has no check. Cover it, or list it under "## Not checked" with a reason'])
    expect(parseChecks(CHECKS, ['S1', 'S2']).problems).toEqual(["C2 covers S3, which isn't in spec.md"])
    // With the spec switched off, Covers isn't checked at all.
    expect(parseChecks(CHECKS, null).problems).toEqual([])
  })

  it('says what a check is missing', () => {
    const bad = '## C1 · One\n- Kind: browser\n- Do: open it\n\n## C1 · Again\n- Kind: api\n\n## Extra thoughts\n- hello'
    expect(parseChecks(bad).problems).toEqual(['C1 needs "- Kind: api" or "- Kind: ui"', 'C1 needs an "- Expect:" line', 'C1 is used twice', 'Can\'t read the heading "## Extra thoughts". Use "## C1 · what it proves"'])
    expect(parseChecks('# Checks\n').problems).toEqual(['It lists no checks. Add at least one "## C1 · …" section'])
    expect(checksApprovalBlockers(null, null)).toEqual(["checks.md isn't written yet"])
    expect(checksApprovalBlockers(bad, null)[0]).toBe('checks.md: C1 needs "- Kind: api" or "- Kind: ui"')
  })
})

const checks = parseChecks(CHECKS).checks
const proofText = (overrides: Record<string, unknown> = {}, second: Record<string, unknown> = {}): string =>
  JSON.stringify({
    pass: 2,
    verdict: 'fail',
    checks: [
      { id: 'C1', kind: 'api', result: 'pass', command: "curl -s -H 'Authorization: Bearer <token>' http://localhost:8103/api/orders", status: 200, timeMs: 84, after: 'proof/c1-after.json', before: './proof/c1-before.json', note: 'All 6 orders have a status.' },
      { id: 'C2', kind: 'ui', result: 'fail', video: 'proof/c2.webm', screenshot: 'proof/c2.png', note: 'Refunded orders show no badge.', ...second }
    ],
    ...overrides
  })

describe('parseProof', () => {
  it('reads the results and their evidence', () => {
    const { proof, problems } = parseProof(proofText(), checks)
    expect(problems).toEqual([])
    expect(proof).toMatchObject({ pass: 2, verdict: 'fail' })
    expect(proof?.checks[0]).toMatchObject({ id: 'C1', result: 'pass', status: 200, timeMs: 84, after: 'proof/c1-after.json', before: 'proof/c1-before.json' })
    expect(evidenceFiles(proof as NonNullable<typeof proof>)).toEqual(['proof/c1-after.json', 'proof/c1-before.json', 'proof/c2.webm', 'proof/c2.png'])
    expect(proofIssues(proof as NonNullable<typeof proof>, checks)).toEqual([{ id: 'C2', text: 'C2 · Orders page shows a status badge: expected each row shows a badge. Found: Refunded orders show no badge.' }])
  })

  it('holds the verdict to the results', () => {
    expect(parseProof(proofText({ verdict: 'pass' }), checks).problems).toEqual(['A check failed, so the verdict must be "fail"'])
    expect(parseProof(proofText({}, { result: 'pass' }), checks).problems).toEqual(['No check failed, so the verdict must be "pass"'])
    // A check skipped for want of tooling doesn't fail the proof.
    const skipped = parseProof(proofText({ verdict: 'pass' }, { result: 'skipped', video: undefined, screenshot: undefined, note: 'Playwright has no Chromium here.' }), checks)
    expect(skipped.problems).toEqual([])
    expect(skipped.proof?.verdict).toBe('pass')
  })

  it('wants an entry for every check, with its evidence inside proof/', () => {
    const one = JSON.stringify({ verdict: 'pass', checks: [{ id: 'C1', kind: 'api', result: 'pass', command: 'curl x', after: '../secrets.json', note: 'ok' }, { id: 'C9', result: 'pass', note: 'x' }] })
    expect(parseProof(one, checks).problems).toEqual([
      'C1: "../secrets.json" must be a file inside proof/',
      "C9 isn't a check in checks.md",
      'C2 has no entry. A check you couldn\'t run is "fail" (or "skipped" when the tooling is missing), with the reason in its note'
    ])
    expect(parseProof('nope', checks).proof).toBeNull()
    expect(isEvidencePath('proof/c1-after.json')).toBe(true)
    expect(isEvidencePath('proof/../plan.md')).toBe(false)
    expect(isEvidencePath('plan.md')).toBe(false)
  })

  it('wants the command and response for an api check, and a recording or screenshot for a ui check', () => {
    const bare = JSON.stringify({ verdict: 'pass', checks: [{ id: 'C1', kind: 'api', result: 'pass', note: 'ok' }, { id: 'C2', kind: 'ui', result: 'pass', note: 'ok' }] })
    expect(parseProof(bare, checks).problems).toEqual(['C1 is an api check, so it needs the "command" you ran', 'C1 is an api check, so it needs "after": the saved response', 'C2 is a ui check, so it needs a "video" or at least a "screenshot"'])
  })
})

describe('comparing before and after', () => {
  it('marks the lines that differ and keeps the rest', () => {
    const before = formatJson('{"id":1,"total":20}')
    const after = formatJson('{"id":1,"status":"paid","total":20}')
    expect(diffLines(before, after)).toEqual([
      { kind: 'same', text: '{' },
      { kind: 'same', text: '  "id": 1,' },
      { kind: 'added', text: '  "status": "paid",' },
      { kind: 'same', text: '  "total": 20' },
      { kind: 'same', text: '}' }
    ])
    expect(diffLines('a\nb', 'a\nc').map((line) => line.kind)).toEqual(['same', 'removed', 'added'])
  })

  it('leaves text that is not JSON as it was', () => {
    expect(formatJson('<html>')).toBe('<html>')
  })
})
