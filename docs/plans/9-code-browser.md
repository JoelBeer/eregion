# Plan 9: Browsing the code

Status: built, not yet committed. Tried in the web preview on a demo PHP repo; not yet in Electron, inside WSL, or on a large repo. Builds on [plan 3](3-code-navigation.md) (following the code) and [plan 6](6-git-tree-and-tags.md) (the Git screen).

## Why

The Diff viewer follows the code well (Shift twice, F, Cmd+P, go to definition), but only from a diff. To simply look around a repo you leave Eregion for PhpStorm or GitHub:
- reading a file on another branch, a release tag or an old commit means switching your checkout or opening GitHub
- the Git screen shows history, but not the code it's the history of

This plan adds a **Files** screen per project: pick a repo and what to look at (a branch, a tag or a commit), then browse every file at that point with the Diff viewer's keys.

## What you'll see

**Files** in the sidebar, per project, after Git (`#/projects/<project>/files/<repo>/<ref>`).

**Header,** as on the Git screen:
- the repo, as tabs when the project has more than one
- **Show:** what to look at, from a searchable list: Current branch (your checkout's), Local and Remote branches, Tags, and a commit when you type its sha. Remembered per repo. The commit it is on is shown beside it ("at a1b2c3d").
- **Refresh**, which reads the ref again (a branch may have moved after a fetch)

**Body,** the Diff viewer's layout:
- left: every file in the repo at that ref, as a tree (folders closed), with a filter. Dragged wider like the Diff viewer's.
- right: the chosen file, read-only in Monaco, with its path above and the class and method around the cursor
- the toolbar: back and forward, Go to file, Search symbols, Focus

**Keys,** the same as the Diff viewer: Shift twice for Search everywhere (file names, then symbols), Cmd+P (Ctrl+P) Go to file, Cmd+T Search symbols, F or F11 for focus (Escape or F to leave), Cmd+[ and Cmd+] back and forward, Cmd-click or F12 for the definition, Shift+F12 for usages, Alt+F12 to peek.

**Go to definition** needs the files on disk for the language server:
- when the ref is the commit your checkout is on, the language server reads your checkout, with its status line (Set up, Start now, indexing) as in the Diff viewer. If the checkout has changed files, a line says the server reads them as they are there.
- on any other ref there's no server: "The language server reads your checkout, which isn't on this commit, so definitions and usages are found by text." Cmd-click still goes to where a name is declared, by text, at that ref; Search symbols and the symbols half of Search everywhere say they aren't available.

**Files are always read from git at the commit** (`git ls-tree`, `git show`), so browsing never touches your checkout. Binary files and files over 2 MB aren't shown.

From the Git screen, a commit's details get **Browse files**, which opens the Files screen at that commit.

## How

### Main process

- A diff subject for browsing: `browse:<repoId>:<sha>`, parsed by `parseGitSubject` with the commit and compare kinds. The screen resolves its ref to a sha first, so the subject stays put while a branch moves.
- `gitDiffTargets` gives its target: the repo's checkout as the path, `at` set to the sha (files are read there with git, not from disk), and `navigable` only when the checkout's HEAD is that commit.
- `navApi` reads targets with `at` from git: `navFiles` with `git ls-tree -r --name-only -z`, `navReadFile` with `git show <sha>:<path>` (falling back to disk for a server's answer outside git, like `vendor/`, only when navigable), and `navTextSearch` with `git grep <sha>`. The language server methods refuse non-navigable targets with the message above.
- `getBrowseRef(repoId, ref)`: the ref resolved to its commit, the subject, whether navigation works there, and your checkout's branch and changed-file count. A null ref is the checkout's HEAD.

### Renderer

- `screens/files/FilesScreen.tsx`: header, tree, file.
- The Diff viewer's following-the-code half (history, the navigator, Cmd+P / T / [ / ], Shift twice, the status line, breadcrumbs) and its focus mode move into `components/diff/useCodeNav.tsx`, used by both `DiffView` and the Files screen.
- `AllFiles` takes any list of repos (not only a diff's), so the Files screen uses it as its tree.
- `BranchSelect` gains tags and a typed commit, both off unless asked for, so the Git screen's Show is unchanged.

## Tests

- `parseGitSubject` and `browseSubject` round trip.
- Integration, temporary repos: `getBrowseRef` on a branch, a tag and a commit (navigable only on the checkout's commit); `navFiles`, `navReadFile` and `navTextSearch` at a ref that isn't checked out read that ref's files, not the checkout's; the language server methods refuse there; binary and missing files refuse.
- The route parses and builds.

## Left out

- A detached worktree per ref, so a language server could follow any branch or tag (reviews do this). Worth it if text matches turn out not to be enough.
- Blame, file history, editing.
- Opening a file in your IDE.

## Done when

- The Files screen shows any branch, tag or commit's files, and a file read-only, without touching the checkout.
- Shift twice, F, Cmd+P and go to definition work there: by the language server on the checkout's commit, by text elsewhere.
- The Diff viewer works as before.

## As built

- **Subject and reads** (`src/shared/git.ts`, `src/main/git/gitApi.ts`, `src/main/lsp/navApi.ts`): `browse:<repoId>:<sha>` is a third kind in `parseGitSubject`. Its target is the repo's checkout with `at` set to the sha (a new optional field on `DiffTarget`), `navigable` only when the checkout's HEAD is that sha (checked on every call, so switching your checkout turns it on or off). With `at`, `navFiles` is `git ls-tree -r --name-only -z`, `navReadFile` reads with `git cat-file --batch-check` then `git show` (refusing over 2 MB, binary files, and paths that climb out), and `navTextSearch` greps the commit's tree. Even on the checkout's commit the file is read from git, not disk, so uncommitted changes aren't shown; a server's answer outside git (vendor/) is read from disk only there. The language server methods refuse other refs with "The language server reads your checkout, which isn't on this commit, so definitions and usages are found by text here".
- **`getBrowseRef(repoId, ref)`** resolves the ref (null: HEAD) and reads the checkout's status in one go.
- **Shared navigation** (`components/diff/codeNav.tsx`): `useCodeNav` (history, the navigator, Cmd-P / T / [ / ], Shift twice, language server status and Set up / Start, breadcrumbs), `useFocusMode` (F, F11, Escape) and the pieces drawn from them (`NavButtons`, `FocusButton`, `NavStatusLine`, `Breadcrumbs`), moved out of `DiffView`, which now uses them. Its own keys (j, k, n, p, v, t) stay in `DiffView`.
- **`AllFiles`** takes any repos with their changed files (none on the Files screen). Folders holding the open file now open, and the open file scrolls into view, in the Diff viewer's All files too.
- **`BranchSelect`** gains `withTags` and `withCommit` (a typed sha of 4 or more hex characters is offered as Commit), off on the Git screen. A full sha is shown as its first 7 characters.
- **Files screen** (`screens/files/FilesScreen.tsx`, route `files`, sidebar item after Git with a folder icon): repo tabs, Show, "at a1b2c3d · your checkout is on this commit", Refresh; re-read on window focus and `git-changed`. The ref last looked at is remembered per repo in local storage; a ref that's gone shows git's message with Show the current branch. The open file stays open when you change ref (read again there, or "isn't in this commit").
- **Status line on the Files screen** only for PHP files (the only language with navigation): the server's line on the checkout's commit (plus a note when the checkout has changed files), the "found by text" line elsewhere.
- **Git screen**: a commit's details have Browse files, opening the Files screen at that commit.
- **Tests**: `src/main/git/browse.test.ts` (the subject; a branch, a tag, a short sha and a missing ref against a temp repo with an uncommitted change; reads, binary, missing and `..` paths; text search and its definition mode at the branch; the server methods refusing; the checkout untouched), `src/renderer/src/router.test.ts` (the route).
- **Checked by hand** in the web preview on a demo repo (main, `feature/refunds`, `v1.0.0`): the tree, opening a file, F12 to the class (Intelephense on main, by text on the branch), Cmd+[ back, Cmd+P (no Refund.php on main, found on the branch), Shift twice (files then symbols), F and Escape, the tag and a typed commit, Browse files from the Git screen, and the Git screen's commit diff (j, F) after the refactor.

## Left for later

- A detached worktree per ref, so the language server could follow any branch or tag (see Left out).
- Symbols for Search everywhere on other refs could come from a text search for declarations, as Cmd-click does.
