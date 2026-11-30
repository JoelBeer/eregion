import { describe, expect, it } from 'vitest'
import { buildFileTree, diffGroups, groupsOrder, isGeneratedPath, languageForPath, parseDiffSubject, reviewerNoteTags, treeOrder, viewedState } from './diffReview'
import { parseDiff, type ReviewerNoteTag } from './ticketDetail'

describe('parseDiff', () => {
  it('reads statuses, renames, binary files and line counts', () => {
    const diff = [
      'diff --git a/app/Old.php b/app/New.php',
      'similarity index 90%',
      'rename from app/Old.php',
      'rename to app/New.php',
      'index 1111111..2222222 100644',
      '--- a/app/Old.php',
      '+++ b/app/New.php',
      '@@ -1,3 +1,3 @@',
      ' <?php',
      '-class Old {}',
      '+class New {}',
      '--- a line that starts with two dashes, removed',
      'diff --git a/added.txt b/added.txt',
      'new file mode 100644',
      'index 0000000..3333333',
      '--- /dev/null',
      '+++ b/added.txt',
      '@@ -0,0 +1,2 @@',
      '+one',
      '+++ a line that starts with plus signs',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      'index 4444444..0000000',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git a/logo.png b/logo.png',
      'index 5555555..6666666 100644',
      'Binary files a/logo.png and b/logo.png differ',
      'diff --git a/moved.txt b/kept/moved.txt',
      'similarity index 100%',
      'rename from moved.txt',
      'rename to kept/moved.txt',
      ''
    ].join('\n')
    expect(parseDiff(diff).map(({ patch: _patch, ...file }) => file)).toEqual([
      { path: 'app/New.php', oldPath: 'app/Old.php', status: 'renamed', binary: false, additions: 1, deletions: 2 },
      { path: 'added.txt', oldPath: null, status: 'added', binary: false, additions: 2, deletions: 0 },
      { path: 'gone.txt', oldPath: null, status: 'deleted', binary: false, additions: 0, deletions: 1 },
      { path: 'logo.png', oldPath: null, status: 'modified', binary: true, additions: 0, deletions: 0 },
      { path: 'kept/moved.txt', oldPath: 'moved.txt', status: 'renamed', binary: false, additions: 0, deletions: 0 }
    ])
  })

  it('reads paths git quotes', () => {
    const diff = ['diff --git "a/caf\\303\\251 menu.txt" "b/caf\\303\\251 menu.txt"', 'new file mode 100644', '--- /dev/null', '+++ "b/caf\\303\\251 menu.txt"', '@@ -0,0 +1 @@', '+x'].join('\n')
    expect(parseDiff(diff)[0].path).toBe('café menu.txt')
    const deletedBinary = ['diff --git "a/caf\\303\\251.png" "b/caf\\303\\251.png"', 'deleted file mode 100644', 'Binary files "a/caf\\303\\251.png" and /dev/null differ'].join('\n')
    expect(parseDiff(deletedBinary)[0]).toMatchObject({ path: 'café.png', status: 'deleted', binary: true })
  })
})

describe('viewedState', () => {
  it('is viewed while the blob matches, and changed once it moves on', () => {
    expect(viewedState(undefined, 'abc')).toBe('no')
    expect(viewedState('abc', 'abc')).toBe('yes')
    expect(viewedState('abc', 'def')).toBe('changed')
  })
})

describe('isGeneratedPath', () => {
  it('matches lock files, bundles, snapshots, build output and IDE helpers', () => {
    for (const path of ['composer.lock', 'web/package-lock.json', 'app.min.js', 'dist/app.js', 'public/build/manifest.json', 'src/__snapshots__/a.snap', '_ide_helper_models.php', '.phpstorm.meta.php', 'app.js.map']) {
      expect(isGeneratedPath(path), path).toBe(true)
    }
    for (const path of ['src/build/Builder.php', 'dist', 'app/Models/User.php', 'resources/js/app.js', 'lock.php']) {
      expect(isGeneratedPath(path), path).toBe(false)
    }
  })
})

describe('reviewerNoteTags', () => {
  const notes = [
    '# Reviewer notes · PP-1',
    '',
    '## api',
    '',
    '### Start here',
    '1. `app/Billing/Invoice.php` (total()): sums lines.',
    '   Check: rounding?',
    '2. `./app/Http/InvoiceController.php:40` (store): saves it.',
    '',
    '### Worth a second look',
    '- `app/Billing/Tax.php#L12`: may round twice. See also `app/Billing/Invoice.php`.',
    '',
    '### Safe to skim',
    '- Renames in `tests/Unit/InvoiceTest.php` and `api/config/billing.php`; `total` is a word, not a path.',
    '',
    '## web',
    '',
    '### Start here',
    '1. `src/Invoice.tsx`: shows it.'
  ].join('\r\n')

  it('tags the files under each heading of the repo, in the notes order, first heading winning', () => {
    expect([...reviewerNoteTags(notes, 'api')]).toEqual([
      ['app/Billing/Invoice.php', { tag: 'start-here', order: 0 }],
      ['app/Http/InvoiceController.php', { tag: 'start-here', order: 1 }],
      ['app/Billing/Tax.php', { tag: 'second-look', order: 2 }],
      ['tests/Unit/InvoiceTest.php', { tag: 'skim', order: 3 }],
      ['config/billing.php', { tag: 'skim', order: 4 }]
    ])
    expect([...reviewerNoteTags(notes, 'web').keys()]).toEqual(['src/Invoice.tsx'])
    expect(reviewerNoteTags(notes, 'mobile').size).toBe(0)
  })
})

describe('languageForPath', () => {
  it('picks Monaco languages from file names', () => {
    expect(languageForPath('app/User.php')).toBe('php')
    expect(languageForPath('resources/views/home.blade.php')).toBe('html')
    expect(languageForPath('src/App.tsx')).toBe('typescript')
    expect(languageForPath('Dockerfile')).toBe('dockerfile')
    expect(languageForPath('.env.example')).toBe('ini')
    expect(languageForPath('LICENSE')).toBe('plaintext')
  })
})

describe('buildFileTree', () => {
  it('groups by folder, joins single-child folders and sorts folders before files', () => {
    const tree = buildFileTree(['src/main/workspace/git.ts', 'src/main/workspace/git.test.ts', 'src/shared/a.ts', 'README.md', 'docs/plans/1.md'], (path) => path)
    expect(tree.folders.map((folder) => folder.name)).toEqual(['docs/plans', 'src'])
    expect(tree.folders[1].folders.map((folder) => folder.name)).toEqual(['main/workspace', 'shared'])
    expect(tree.folders[1].folders[0].path).toBe('src/main/workspace')
    expect(treeOrder(tree)).toEqual(['docs/plans/1.md', 'src/main/workspace/git.test.ts', 'src/main/workspace/git.ts', 'src/shared/a.ts', 'README.md'])
  })
})

describe('parseDiffSubject', () => {
  it('reads ticket and review subjects and refuses others', () => {
    expect(parseDiffSubject('ticket:12')).toEqual({ kind: 'ticket', id: 12 })
    expect(parseDiffSubject('review:3')).toEqual({ kind: 'review', id: 3 })
    expect(() => parseDiffSubject('ticket:x')).toThrow()
  })
})

describe('diffGroups', () => {
  it('puts Start here first in the notes order, then the tree, Safe to skim and Generated', () => {
    const file = (path: string, note: ReviewerNoteTag | null = null, order = 0, generated = false) => ({ path, generated, note: note ? { tag: note, order } : null })
    const files = [
      file('composer.lock', 'start-here', 0, true),
      file('app/B.php', 'start-here', 2),
      file('app/A.php', 'start-here', 1),
      file('app/Z.php', 'second-look', 3),
      file('tests/ATest.php', 'skim', 4),
      file('routes/web.php'),
      file('app/Y.php')
    ]
    const groups = diffGroups(files)
    expect(groups.startHere.map((item) => item.path)).toEqual(['app/A.php', 'app/B.php'])
    expect(groups.skim.map((item) => item.path)).toEqual(['tests/ATest.php'])
    expect(groups.generated.map((item) => item.path)).toEqual(['composer.lock'])
    expect(groupsOrder(groups).map((item) => item.path)).toEqual(['app/A.php', 'app/B.php', 'app/Y.php', 'app/Z.php', 'routes/web.php', 'tests/ATest.php', 'composer.lock'])
  })
})
