# Plan 1: A better diff viewer

Status: built, not yet committed. First of three:
1. A better diff viewer (this plan)
2. [Reviewing other people's PRs](2-pr-reviews.md)
3. [Following the code](3-code-navigation.md)

## Why

The ticket's Diff tab ([TicketScreen.tsx](../../src/renderer/src/screens/ticket/TicketScreen.tsx), `DiffTab`) prints the raw `git diff` patch as coloured lines in a `<pre>`. You can see what changed, but:

- there's no syntax highlighting and no line numbers
- only one file opens at a time, in a long list
- you can't see past the patch's three lines of context
- nothing tracks which files you've already read, so on a 30-file change you lose your place, and you lose it again after every fix pass

The aim is a diff you'd rather read than GitHub's. It's also the base that plans 2 and 3 build on.

## What you'll see

The Diff tab becomes two panes.

**Left: the file tree**
- Changed files grouped by folder, per repo, with +/− counts and a status letter (A added, M modified, D deleted, R renamed).
- A viewed tick on each file, plus a count at the top: "12 of 30 files viewed".
- A file you marked viewed that has changed since shows "Changed since you viewed it", and its tick clears.
- Generated files (lock files, minified bundles, snapshots, anything `.gitattributes` marks `linguist-generated`) sit in a collapsed "Generated" group at the bottom.
- When the ticket has reviewer notes (from the Intelligent review stage), files named under "Start here" go first with a "Start here" tag, and "Safe to skim" files go last.
- The existing "Fixes review issue" tags stay.

**Right: the diff**
- Monaco's diff editor, **inline by default**: removed and added lines in one column with syntax highlighting and both line numbers.
- A toggle switches to side by side. It's remembered.
- Unchanged code is folded into "N hidden lines" bars. Click one to open it, so you can read the whole function around a hunk.
- A "Hide whitespace changes" toggle.
- A header with the file path, Open in editor (the existing button) and Mark as viewed.
- Read-only. Nothing in this plan edits code.

**Keyboard**

| Key | Does |
|---|---|
| `j` / `k` | Next / previous file |
| `n` / `p` | Next / previous change in the file |
| `v` | Mark the file viewed and go to the next unviewed one |
| `t` | Inline or side by side |

The keys are inactive while a text field has focus.

**Large and odd files**
- Binary files show "Binary file, not shown".
- Files over 1 MB show the plain patch, as today, with a note saying why.
- Deleted files show the old content all in red. Renamed files show "Renamed from …" and the diff of the content.

## How

### Main process

- **File statuses.** `parseDiff` in [ticketDetail.ts](../../src/shared/ticketDetail.ts) learns each file's status, old path (for renames) and whether it's binary, all from the `diff --git` headers it already sees.
- **Both versions of a file.** New API method `getDiffFile(subject, repo, path)` returns `{ original, modified, language, tooLarge }`.
  - The diff is `base...HEAD`, so the original side is the file at the **merge base**: `git merge-base <base> HEAD`, then `git show <mergeBase>:<oldPath>`. The modified side is `git show HEAD:<path>`.
  - Both go through the repo's runner (`gitIn`), so WSL repos work.
  - The language comes from the file extension, mapped to Monaco's language ids in `src/shared`.
- **Viewed state.** New table `diff_views` (a new migration in `db/schema.ts`):

  | Column | |
  |---|---|
  | `subject` | `ticket:<id>` now, `review:<id>` in plan 2 |
  | `repo` | |
  | `path` | |
  | `blob` | the file's blob sha when you marked it viewed |
  | `viewed_at` | |

  A file counts as viewed while its current blob (`git rev-parse HEAD:<path>`) still matches. After a fix pass changes it, it shows as changed since viewed. Nothing has to be cleared by hand, and files the fix didn't touch stay ticked.
  - API: `getDiffViews(subject)` and `setDiffViewed(subject, repo, path, viewed)`.
  - `getTicketDiff` returns each file's current blob, so the renderer can compare.
- **Generated files.** One rule list in `src/shared` (lock files by name, `*.min.*`, `__snapshots__/`, `dist/` and `build/`), plus `linguist-generated` read from `.gitattributes` through `git check-attr`.
- **Reviewer notes order.** A small parser for reviewer-notes.md takes the file paths in backticks under each heading and returns `start-here`, `second-look` or `skim` per path. Paths it can't match change nothing.

### Renderer

- Add `monaco-editor` as a dependency, bundled with the app (no CDN, since the page's CSP is `default-src 'self'`).
  - Only the editor worker is loaded, through Vite's `?worker` import. Syntax colouring doesn't need the language workers.
  - The CSP already allows `worker-src 'self' blob:`.
- New components in `src/renderer/src/components/diff/`:
  - `DiffView`: the two-pane layout and its state (selected file, inline or side by side, whitespace setting)
  - `FileTree`
  - `MonacoDiff`: a thin wrapper that creates one diff editor and swaps its models when the file changes, instead of making a new editor each time
  - `useDiffKeys`
- A Monaco theme built from the design tokens in `tokens.css`, read from the CSS variables at runtime so it follows the app.
- `DiffTab` keeps loading `getTicketDiff` and renders `DiffView` with `subject = ticket:<id>`. `DiffView` takes a subject and a list of repos rather than a ticket, so plan 2 can use it for reviews unchanged.
- The inline/side-by-side and whitespace choices are kept in `settings`, so they apply everywhere.

### Spec

The Screen specs tab needs a Diff tab entry before building, because tags must come from rules written there:
- "Start here" and "Safe to skim" (from reviewer notes)
- "Generated" (the rule list above)
- "Changed since you viewed it" (the blob rule)

I'll draft that text for you to paste in, or edit the design doc if you'd rather.

## Tests

- `parseDiff`: added, deleted, renamed, renamed with changes, binary and mode-only files.
- Generated-file rules, and the reviewer-notes parser (headings missing, paths not in the diff, Windows line endings).
- Integration, with a temporary git repo:
  - `getDiffFile` across a rename, a delete and a new file
  - a base that moved on after branching: the original side must be the merge base, not the tip of the base
  - viewed state surviving a commit that touches another file, and clearing on one that touches this file
- Checked by hand in the web preview (`npm run preview:web`) and the app: a large ticket diff, keyboard navigation, the theme, a WSL repo.

## Left out

- Comments of any kind: plan 2 adds GitHub threads and your own comments together.
- Jumping to definitions: plan 3.
- Editing in the diff.

## Done when

- A ticket's Diff tab opens on the file tree with the first file showing, inline and highlighted.
- `j` / `k` / `n` / `p` / `v` work.
- Viewed ticks survive a restart and clear only for files a later commit changed.
- Generated files are collapsed, and reviewer notes order the tree when present.
- `npm test`, `npm run typecheck` and `npm run build` pass.

## As built

Differences from the plan above:

- **Added and deleted files** open whole in a plain editor, tinted green or red, instead of in the diff editor. Diffing against an empty file put a stray removed line at the top.
- **Viewed progress** counts every file except generated ones. The Generated group's tooltip says they aren't counted.
- **Tree groups:** with reviewer notes, the order is Start here, then "Everything else" (the folder tree), then Safe to skim, then Generated. "Worth a second look" files stay in the tree and get the tag in the file header.
- **`v` on a viewed file** clears the mark and stays on the file. On an unviewed file it marks it and moves to the next unviewed file that isn't generated.
- **Monaco 0.57.0**, pinned. 0.58.0 was a week old. Only the editor features the viewer uses are imported (diff editor, folding, find, hover, bracket matching, context menu, copy, word highlight, sticky scroll), plus every language's colouring. No language workers are loaded. Monaco loads the first time a diff opens.
- **Settings:** the layout and whitespace choices are `diff.sideBySide` and `diff.hideWhitespace`.

Checked in the web preview with a ticket whose branch held this change (21 files):
- the tree, Start here from reviewer notes, and the lock file in Generated
- inline and side by side, and the folded "N hidden lines" bars
- `j`, `v` and `t`
- "Changed since you viewed it" after a new commit to a viewed file
- no console errors

Not checked yet:
- the Electron app
- a WSL repo

## Screen specs: draft for the Diff tab

To paste into the design doc's Screen specs tab, under the Ticket screen:

> **Diff tab.** Two panes: the changed files on the left, the open file's diff on the right. The tab opens on the first file that isn't generated.
>
> **File tree.** Each changing repo is shown with its base and branch, and View changes in <editor>. Each file has a viewed mark, a status letter (A added, M changed, D deleted, R renamed) and its +/− counts. Groups, in order:
> - **Start here:** files the reviewer notes list under "Start here", in the notes' order. Shown only when there are notes.
> - **Everything else:** by folder. A folder holding only one folder is shown joined to it ("src/main").
> - **Safe to skim:** files the notes list under "Safe to skim".
> - **Generated:** collapsed. A file is generated when any of these is true:
>   - it's a lock file (package-lock.json, yarn.lock, pnpm-lock.yaml, composer.lock and the like)
>   - it's a minified bundle or source map
>   - it's in `__snapshots__` or ends in `.snap`
>   - it's under `dist/` or `build/` at the top of the repo, or under `public/build/`
>   - it's a Laravel IDE helper file
>   - `.gitattributes` marks it `linguist-generated`
>
> Reviewer notes name a file by putting its path in backticks under the heading. A file named under more than one heading goes in the first of Start here, Worth a second look, Safe to skim.
>
> **Viewed.** "N of M files viewed" counts every file except generated ones. Marking a file viewed records the version you saw. When a later commit changes that file, its mark becomes "Changed since you viewed it" (an amber dot in the tree, a tag in the header) until you mark it again. Files the commit didn't touch stay viewed.
>
> **The diff.** Read-only, with syntax colouring and both line numbers. Inline by default, or side by side; the choice is remembered. Unchanged code is folded into "N hidden lines" bars that open on click. "Hide whitespace changes" ignores changes to leading and trailing whitespace. New and deleted files show whole, tinted green or red. Binary files say "Binary file, not shown". Files over 1 MB show their patch with "This file is over 1 MB, so only its patch is shown."
>
> **Header tags:**
> - New file / Deleted
> - Start here, Worth a second look, Safe to skim (from the reviewer notes)
> - Generated (the rule above)
> - Fixes review issue · HIGH/MED/LOW (from fixes.json)
> - Changed since you viewed it
>
> **Keys** (not while typing in a field):
>
> | Key | Does |
> |---|---|
> | `j` / `k` | Next / previous file |
> | `n` / `p` | Next / previous change |
> | `v` | Mark viewed and go to the next unviewed file, or clear the mark |
> | `t` | Inline or side by side |
