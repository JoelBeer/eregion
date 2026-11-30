# Plan 3: Following the code

Status: built, not yet committed. Builds on [plan 1](1-diff-viewer.md) and [plan 2](2-pr-reviews.md). Third of three:
1. [A better diff viewer](1-diff-viewer.md)
2. [Reviewing other people's PRs](2-pr-reviews.md)
3. Following the code (this plan)

## Why

The thing PhpStorm still does that Eregion can't is let you **follow the code**:
- Cmd-click a method to land on its definition
- see who calls it
- hover for its type
- go back to where you were

When you're reviewing, the question is often "what does this call actually do?", and today that means leaving Eregion.

This plan adds that, read-only, in any worktree Eregion has: a ticket's or a review's. It's a viewer you can navigate, not an IDE. Editing still goes through Open in editor.

## Step 0: test it on a real repo first (go / no-go)

Laravel is where this is hardest. Facades, magic model properties, container bindings and route-to-controller strings are what PhpStorm (with Laravel Idea) is good at, and what a plain PHP language server is weakest at. Before building anything, a half-day test on your main Laravel repo, outside Eregion, compares:

| | Intelephense (free) | Intelephense (licence) | Phpactor |
|---|---|---|---|
| Go to definition: plain class and method | | | |
| … through a facade (`Cache::remember`) | | | |
| … on a model property or relation (`$user->team`) | | | |
| … on a container-resolved class | | | |
| Find usages of a method | | | |
| Hover types | | | |
| Indexing time and memory | | | |

Each column is run twice: without and with `barryvdh/laravel-ide-helper`'s generated files (`ide-helper:generate`, and `ide-helper:models --nowrite` if a database is reachable).

The result goes into this file and the build plan's decisions:
- which server to use
- whether ide-helper is needed
- whether this is good enough to drop PhpStorm

If none is good enough, we stop here and keep plans 1 and 2.

## What you'll see

### Clicking through
- In the diff or any file view, **Cmd-click** (Ctrl-click on Windows) a symbol to go to its definition.
- If the definition is in a file the change touches, it opens in the diff view at that line. Otherwise it opens in a read-only file view.
- **Hover** shows the type and the docblock.
- **Find usages** (right-click, or `Shift-F12`) opens a list at the bottom, grouped by file. Each usage is a line with a preview, and usages in changed files are marked "Changed in this branch".
- **Peek definition** (`Alt-F12`) shows the definition inline without leaving the file.

### Getting around
- **Back and Forward** (Cmd-[ / Cmd-] and buttons in the header) step through where you've been, across files.
- **Breadcrumbs** above the code show the path and the class › method you're in.
- **Go to file** (Cmd-P): a fuzzy search over every tracked file in the worktree (`git ls-files`).
- **Go to symbol** (Cmd-Shift-O) in the open file, and **Search symbols** (Cmd-T) across the project.
- **All files:** the plan 1 tree gets a second tab listing the whole worktree, not only the changed files. Changed files are marked in it.

### What the server is doing
- A small status line in the viewer: "Indexing… 42%", then "Ready".
- "PHP navigation isn't set up" with a Set up link when the server isn't installed.
- "Navigation is off for this repo" when it's switched off in the repo's settings.
- While indexing, or when there's no server, Cmd-click falls back to a **text search** for the name (ripgrep, `git grep` if ripgrep is missing). It's labelled "Text matches, may not be exact".

### Settings
- Per repo, under Repos:
  - navigation on or off
  - which language server
  - "Run before indexing", a command such as `composer install --no-scripts && php artisan ide-helper:generate`, run once per worktree before the server starts
- An Intelephense licence key, if you have one, in Settings › Integrations, stored encrypted like the other tokens.

## How

### Two ways to connect Monaco to a language server

| | `monaco-languageclient` | Our own small client (recommended) |
|---|---|---|
| What it is | Brings VS Code's services into Monaco | Monaco providers that call Eregion's API, with the main process passing them on to the server |
| Features | All LSP features for free | Only the handful we need: definition, references, hover, document and workspace symbols |
| Cost | Replaces plan 1's plain `monaco-editor` with `@codingame/monaco-vscode-api`, ties us to its versions, and needs a socket or stream to the renderer | Each feature is a few lines |
| Web preview | Needs extra plumbing | Works unchanged, because everything is ordinary request/response API calls |

### Main process

New folder `src/main/lsp/`:

- **`jsonrpc.ts`:** LSP message framing (`Content-Length` headers) over a child process's stdio, with request ids, timeouts and cancellation. It's small and pure, so it's tested directly.
- **`servers.ts`:** how to start each supported server:
  - Intelephense: `intelephense --stdio`, plus the licence key in initialization options.
  - Phpactor: `phpactor language-server`.
  - Later TypeScript: `typescript-language-server --stdio`, same shape.
- **`manager.ts`:** `LanguageServers`, one server per (worktree, language):
  - started on first use through the repo's **runner** (`runner.spawn`), so WSL repos run their server inside WSL and paths stay runtime paths
  - runs the repo's "Run before indexing" command once per worktree, logging its output
  - `initialize` with `rootUri` = the worktree
  - sends `didOpen` before asking about a file, reading the file through the runner
  - stops a server after 10 minutes unused
  - runs at most 3 servers at once (least recently used goes first), and stops a worktree's server when the worktree is removed
  - reports indexing progress from `$/progress` as a `language-server` event
- **Path ↔ URI mapping** in `src/shared`: `file://` URIs of runtime paths, with Windows/WSL paths handled. The renderer only ever sees `{ subject, repo, path, line, column }`, never URIs.
- **Tool checks:** `checkCommand` (`tools.ts`) for the chosen server in each repo's runtime. Set up offers the install command (`npm i -g intelephense` or the Phpactor steps) in the repo's runtime, and runs it only when you click.

### API

These go on `EregionApi`:
- `navDefinition(subject, repo, path, position)`
- `navReferences(…)`
- `navHover(…)`
- `navDocumentSymbols(subject, repo, path)`
- `navWorkspaceSymbols(subject, repo, query)`
- `navFiles(subject, repo)`
- `navReadFile(subject, repo, path)`
- `navTextSearch(subject, repo, word)`, the fallback

### Renderer

- **Providers:** `registerDefinitionProvider`, `registerReferenceProvider`, `registerHoverProvider` and `registerDocumentSymbolProvider` for `php`, each calling the API above. Monaco's own Cmd-click, peek and hover UI then works.
- **Cross-file jumps:** an editor opener (`registerEditorOpener`) catches jumps to other files and routes them to our viewer, either the diff view (if the file changed) or the read-only `FileView`.
- **New components:** `FileView`, `NavHistory` (back and forward stack), `Breadcrumbs`, `QuickOpen` (Cmd-P and Cmd-T) and `UsagesPanel`.

### Spec

The Screen specs need entries for:
- the viewer's navigation controls
- the status line states
- the "Changed in this branch" and "Text matches, may not be exact" labels
- the repo settings

## Build order

1. Step 0 test and decision.
2. The file view, Go to file, All files, and the text-search fallback. Useful even without a server.
3. JSON-RPC, the manager and go to definition, with back and forward.
4. Find usages, hover, peek, symbols and breadcrumbs.
5. Repo settings, Set up, the licence key and the status line.
6. (Later) TypeScript through the same manager.

## Tests

- **`jsonrpc.ts`:** framing split across chunks, several messages in one chunk, timeouts, cancellation, the server exiting mid-request.
- **Manager**, against a tiny fake language server (a Node script in `src/main/testing/` that answers `initialize`, `definition` and `references` from a fixture):
  - lazy start
  - "Run before indexing" runs once
  - the idle stop
  - the 3-server limit
  - stopping when a worktree goes
- Path ↔ URI mapping for macOS, Linux and WSL paths.
- **Integration:** a temporary git repo with two PHP files, real Intelephense if it's installed (skipped otherwise, like other optional-tool tests). Check definition across files, and references.
- **By hand:** your Laravel repo, through a ticket and through a review, natively and in WSL.

## Left out

- Editing, refactors, rename, run or debug.
- Diagnostics (red squiggles): CI and the Review stage already cover it, and in a review they'd be noise.
- Blade templates and route-string navigation, unless step 0 shows a server handles them.
- Following into `vendor/` needs `composer install` in the worktree. That's what "Run before indexing" is for. Without it, vendor jumps fall back to text search.

## Done when

- In a ticket or review worktree of your Laravel repo, Cmd-click goes to definitions inside the app and into `vendor/`.
- Find usages lists real callers, and Back returns you to where you were.
- Go to file and Search symbols work.
- It works the same for a WSL repo.
- Servers stop on their own when unused.
- `npm test`, `npm run typecheck` and `npm run build` pass.

## Step 0: what the test found (2026-11-30)

Run on PerchPeek's `api` repo (Laravel 13, about 4,800 PHP files, `vendor/` installed), read-only, with Intelephense 1.18.5 (free tier, as VS Code uses without a licence) and Phpactor 2026.10.07.0.

| Case | Intelephense | Phpactor |
|---|---|---|
| Indexing | 16 s, about 1.6 GB | not finished after 15 min, about 700 MB |
| Service method (`$this->approvalService->update`) | ✓ | lands in a `.claude/worktrees` copy |
| Facade (`Log::error`) | ✓ facade and `_ide_helper.php` | a worktree copy's facade |
| Container (`app(X::class)->method()`) | ✓ | ✗ |
| Relation as property (`$user->profile->details`) | ✓ through the Laravel Idea helpers | ✗ |
| Find usages | ✓ the 2 callers ripgrep finds | missed the test, plus worktree copies |
| Hover | full types and docblocks | bare names |

**Decision: Intelephense, free tier.** Phpactor stays selectable per repo, but isn't recommended.

What else the test showed:

- **The repo holds Claude Code worktrees under `.claude/worktrees/`.** Indexed, each answer comes back about 10 times. Eregion always excludes `**/.claude/**` (and `.git`, `node_modules`, caches).
- **Relation properties resolve only through generated helpers.** `$user->profile` works because PhpStorm's Laravel Idea plugin writes model helpers into `vendor/_laravel_idea/`. With those hidden, relations don't resolve and everything else still does. `_ide_helper.php` and `.phpstorm.meta.php` are committed, so facades work in any worktree.
  - Once PhpStorm is gone, nothing regenerates the Laravel Idea helpers. `barryvdh/laravel-ide-helper` (`ide-helper:models`) is the usual replacement, but it needs a database.
  - For now, when the server finds nothing, Eregion falls back to a text search for where the name is declared (`function profile(`), labelled as text matches.
- **Worktrees have no `vendor/`.** Rather than run `composer install` in each one, Eregion has the server also index the main checkout's `vendor/` (Intelephense's `includePaths`). Jumps into packages, and the Laravel Idea helpers kept there, then work from any review or ticket worktree.

## As built

- **Main process:**
  - `src/main/lsp/jsonrpc.ts`: LSP framing, requests with timeouts and cancellation, and answers to the server's own requests.
  - `servers.ts`: `LanguageServers`, one server per worktree:
    - started through the repo's runner (so WSL works)
    - "Run before indexing" run once per worktree
    - progress from `$/progress` or Intelephense's `indexingStarted`/`indexingEnded`
    - files opened once
    - at most 2 servers at once (about 1.6 GB each on `api`), the least recently used stopped first; stopped after 10 minutes unused and on quit
  - `navApi.ts`: definition, usages, hover, symbols, files, reading a file, and text search through `git grep`, which skips vendor, minified and built files.
  - Files outside the worktree can be read only from the main checkout's `vendor/`, or when the server itself pointed to them (its PHP stubs).
- **Settings,** per repo under Repos in project setup, stored as `nav.repo.<id>`:
  - on or off
  - Intelephense or Phpactor
  - borrow the main checkout's `vendor/`
  - Run before indexing
  - a server command, for when it isn't on the PATH
- **Viewer:**
  - Monaco providers call the API; every model has an `eregion://` URI naming the diff, repo and file.
  - An editor opener routes jumps to other files to the viewer: a changed file opens as its diff, any other read-only as "Not changed on this branch".
  - Back and Forward (⌘[ ⌘], and buttons).
  - Go to file (⌘P), with fuzzy matching over `git ls-files`, and Search symbols (⌘T).
  - An All files tab next to Changed.
  - Breadcrumbs (class › method) from document symbols.
  - Monaco's own peek (Alt-F12) and usages (Shift-F12).
  - A status line: not started, Set up, preparing, indexing N%, ready, failed.
- **The server starts** on the first go to definition, or with Start now. A hover only asks a server that's already running, so pointing at code never starts a 1.6 GB process.

Differences from the plan:
- **Find usages** uses Monaco's references peek, which is grouped by file with previews, instead of a panel of our own.
- **Usages in changed files** aren't marked yet.
- **The status line** sits above the diff, rather than inside the viewer.
- **TypeScript** isn't done (plan step 6).

How it was checked:
- Unit tests: framing, URIs (POSIX and Windows), model URIs, fuzzy matching, breadcrumbs, grep parsing.
- An integration test against a fake language server: start, progress, the borrowed `vendor/` and the `.claude` exclusion in its settings, each request, files opened once, the 2-server limit, stopping, not installed, turned off.
- **In the web preview,** on a throwaway clone of `api` sharing its git objects, with a ticket whose branch changes one file:
  - Start now, then "indexing… 26%", "92%", "ready" in about 20 s
  - F12 on `createClientRefundTransaction` opened `ExpenseManagementService.php` read-only at the method, with breadcrumbs
  - Back returned to the diff
  - ⌘P "billingeventcontr" opened `BillingEventController.php`
  - through the API from the worktree, which has no `vendor/`: `app()` jumps into the main checkout's `vendor/`, the 2 usages, the full hover, and symbol search
  - The language server stopped with the preview.

**Not checked:**
- ⌘-click with a real mouse. The test tool's click doesn't send the mouse move Monaco waits for; F12 runs the same command.
- The Electron app and WSL.
- Phpactor beyond step 0.

## Screen specs: draft

> **Following the code** (Diff tab and Review screen):
> - ⌘-click (Ctrl-click) or F12 on a name goes to where it's defined. A file changed on the branch opens as its diff at that line; any other opens read-only, tagged "Not changed on this branch". A package file from the main checkout is shown from `vendor/` on, with "(main checkout)".
> - Alt-F12 peeks at the definition, and Shift-F12 lists usages, grouped by file. Pointing at a name shows its type and docblock once the server is running.
> - ← and → (⌘[ and ⌘]) step back and forward through where you've been.
> - **Go to file** (⌘P) finds any tracked file by part of its name. **Search symbols** (⌘T) finds classes, methods and functions.
> - The left pane has two tabs: **Changed** (the diff's files) and **All files** (the whole worktree, folders closed, with a filter; changed files are marked with their letter).
> - Breadcrumbs above the code show the class and method the cursor is in.
> - **Status line**, per repo with PHP in the diff:
>   - "Code navigation starts when you first go to a definition", with Start now
>   - "<Server> isn't installed. Set up runs: <command>", with Set up
>   - "Preparing the worktree: <command>"
>   - "<Server> is indexing… N%"
>   - "<Server> is ready", with the keys
>   - "<Server> stopped: <why>", with Start again
>   - "Showing text matches, which may not be exact" when the server found nothing and Eregion searched the code instead
>
> **Repos (project setup) › Code navigation:**
> - "Go to definition and usages in this repo's diffs"
> - Intelephense (PHP, recommended) or Phpactor
> - "When a worktree has no vendor folder, read this checkout's"
> - Run before indexing, and Command
