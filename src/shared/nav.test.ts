import { describe, expect, it } from 'vitest'
import { doubleShift, fuzzyFilter, modelUri, parseModelUri, pathToUri, relativeToRoot, symbolTrail, uriToPath, type NavSymbol } from './nav'

describe('file URIs', () => {
  it('round-trips POSIX and Windows paths, with spaces and unicode', () => {
    for (const path of ['/home/joel/.eregion/pp/reviews/api-pr-7/app/User.php', '/Users/joel/My Sites/café.php', 'C:\\Users\\joel\\api\\app\\User.php']) {
      expect(uriToPath(pathToUri(path))).toBe(path)
    }
    expect(pathToUri('/a b/c.php')).toBe('file:///a%20b/c.php')
    expect(pathToUri('C:\\x\\y.php')).toBe('file:///c%3A/x/y.php')
    expect(uriToPath('file:///C:/x/y.php')).toBe('C:\\x\\y.php')
  })

  it('makes paths relative to the worktree, and leaves outside ones absolute', () => {
    expect(relativeToRoot('/w/api/app/User.php', '/w/api')).toBe('app/User.php')
    expect(relativeToRoot('/w/api-other/x.php', '/w/api')).toBe('/w/api-other/x.php')
    expect(relativeToRoot('c:\\w\\api\\app\\User.php', 'C:\\w\\api')).toBe('app/User.php')
  })
})

describe('model URIs', () => {
  it('carry the subject, repo and path, inside the worktree or outside it', () => {
    for (const path of ['app/Http/Kernel.php', 'resources/views/a b.blade.php', '/home/joel/api/vendor/laravel/x.php', 'C:/api/vendor/x.php']) {
      expect(parseModelUri(modelUri('review:3', 'api', path))).toEqual({ subject: 'review:3', repo: 'api', path })
    }
    expect(parseModelUri('inmemory://model/1')).toBeNull()
  })
})

describe('fuzzyFilter', () => {
  it('prefers matches in the file name and at word starts', () => {
    const files = ['app/Http/Controllers/InvoiceController.php', 'app/Models/Invoice.php', 'tests/Unit/InvoiceTest.php', 'app/Services/Billing/InvoiceService.php', 'config/app.php']
    expect(fuzzyFilter('invoice', files)[0]).toBe('app/Models/Invoice.php')
    expect(fuzzyFilter('invsvc', files)).toEqual(['app/Services/Billing/InvoiceService.php'])
    expect(fuzzyFilter('zzz', files)).toEqual([])
  })
})

describe('symbolTrail', () => {
  it('finds the class and method around a line', () => {
    const symbol = (name: string, line: number, endLine: number, children: NavSymbol[] = [], kind = 5): NavSymbol => ({ name, kind, detail: '', line, column: 1, endLine, endColumn: 1, children })
    const symbols = [symbol('Invoice', 3, 40, [symbol('total', 10, 20, [symbol('$user', 10, 10, [], 13)], 6), symbol('tax', 22, 30)])]
    expect(symbolTrail(symbols, 10).map((item) => item.name)).toEqual(['Invoice', 'total'])
    expect(symbolTrail(symbols, 25).map((item) => item.name)).toEqual(['Invoice', 'tax'])
    expect(symbolTrail(symbols, 5).map((item) => item.name)).toEqual(['Invoice'])
    expect(symbolTrail(symbols, 50)).toEqual([])
  })
})

describe('doubleShift', () => {
  const tap = (spot: ReturnType<typeof doubleShift>, at: number, hold = 60): boolean => {
    spot({ type: 'keydown', key: 'Shift' }, at)
    return spot({ type: 'keyup', key: 'Shift' }, at + hold)
  }

  it('fires on the second of two quick taps, then starts over', () => {
    const spot = doubleShift()
    expect(tap(spot, 0)).toBe(false)
    expect(tap(spot, 200)).toBe(true)
    expect(tap(spot, 400)).toBe(false)
    expect(tap(spot, 600)).toBe(true)
  })

  it('ignores taps too far apart, a held Shift, and Shift with another key', () => {
    const spot = doubleShift()
    expect(tap(spot, 0)).toBe(false)
    expect(tap(spot, 1000)).toBe(false)
    expect(tap(spot, 1200, 800)).toBe(false)
    // Shift-A (a capital) between two taps breaks the run.
    spot({ type: 'keydown', key: 'Shift' }, 3000)
    spot({ type: 'keydown', key: 'A' }, 3020)
    spot({ type: 'keyup', key: 'Shift' }, 3050)
    expect(tap(spot, 3100)).toBe(false)
    expect(tap(spot, 3200)).toBe(true)
    // Key repeat from holding Shift down doesn't restart the press.
    spot({ type: 'keydown', key: 'Shift' }, 5000)
    spot({ type: 'keydown', key: 'Shift', repeat: true }, 5500)
    expect(spot({ type: 'keyup', key: 'Shift' }, 5600)).toBe(false)
  })
})
