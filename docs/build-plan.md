# Eregion build plan

Source of truth for the design: the design doc (main tab, Screen specs, Stage prompts) at
https://claude.ai/code/artifact/8246795b-206a-419f-95de-e1fa04cbacdf, the screens canvas at
https://claude.ai/artifact/Qv9ro17FQoMrhRFzBqs6NJ and the design system at
https://claude.ai/artifact/4G6q5KWFx7XnjbrH2q3WoR.

## Decisions made while building

- Development and first use run inside WSL Ubuntu, with the window shown on Windows through WSLg. All tools (git, gh, Claude Code, PHP) live in WSL. A native Windows build reaching WSL through `wsl.exe` stays supported in code (`WslRunner`).
- Plan runs as a conversation in the session panel over Claude Code's stream-json, like every other stage. No embedded terminal, so no node-pty.
- One local commit per working, tested phase on `main`. Nothing is pushed.
- A web preview (`npm run preview:web`) serves the built UI and the real API over HTTP from plain Node, so screens can be checked in a browser without Electron.
- Agent runs use the CLIs headless (`claude -p --input-format stream-json --output-format stream-json --verbose`), checked against Claude Code 2.1.303. Cost is the last result's running `total_cost_usd`; tokens are summed per turn. The Cursor adapter follows Cursor's documented stream-json format but is unverified until the Cursor CLI is installed.
- Costs come from what Claude Code reports (`total_cost_usd`); Cursor runs record tokens only.
- Linear is reached with plain GraphQL over fetch (no @linear/sdk): a dozen queries, easy to fake in tests. Sign-in is the user's own private OAuth app with PKCE and a loopback redirect on 127.0.0.1:47321 to 47323; a client secret is optional, for apps that insist. Tokens are encrypted with Electron's safeStorage.
- GitHub goes through gh in each repo's runtime. PR bodies are updated through the REST API (`gh pr edit` breaks on classic projects in gh 2.63), drafts are marked ready through GraphQL, and failed job logs come from the REST job-logs endpoint (`gh run view --log-failed` prints nothing for some runs on gh 2.63).
- Inside WSL, links open in the Windows browser through wslview or explorer.exe.
- Watch CI polls every 15 seconds and checks each ticket at its stage's interval. A ticket watching CI is `idle` in the `ci` stage, so a restart doesn't stop it.
- Linear documents: the approved plan and the build log go in the issue's resources as Linear documents (`documentCreate` with `issueId`), titled "Approved plan" and "Build log". Eregion finds its own by title and updates them, so approving a plan again or reopening PRs doesn't add copies. Both switches are on by default, next to the plan comment and description ones.
- Build log: written by the PR stage once the PRs are open (`build-log.md` in the outputs, then Linear). It covers every run from the stage after Plan up to the PR, with review verdicts from history/ and the build notes in an appendix. Stage prompts are left out, command output is clipped to 12 lines, output of commands that may print secrets or live data is withheld, and tokens, secret values, emails and home folders are redacted.
- Reset to Plan: from any stage after Plan until a PR exists, a ticket can go back to Plan as if the plan had just been written. Its runs since are taken off the ticket (`runs.reset_at`, so Costs still counts them), the log from the plan approval on and every output but the plan are deleted, the environment is torn down and the ticket branch deleted (on origin too, if it was pushed), and the plan waits for approval again without the planner running.
- Carrying on a conversation: only a ticket's latest run can be carried on once it has ended, by resuming the agent's saved session (`--resume <session id>`, started in the same folder, since that's where the agent keeps it). In Plan and the stages that run from their fields, when the run is the current stage's, the stage itself picks up again and checks its output as usual. Anywhere else (PR, Watch CI, done) it's a read-only talk with whoever ran it: the ticket isn't touched, nothing is committed or pushed.
- Send to Forge: a Forge chat about a ticket (`chats.ticket_id`) with the crew member of the run you're looking at, or of the ticket's stage. Each message it's told the ticket, its PRs and CI state (ignored checks left out), its outputs folder, and its code: the worktrees if the environment is up, otherwise the repos at their base plus the branch's diff against the base, written into the chat's folder.
- Spec: Plan writes spec.md beside plan.md (what must be true, as numbered behaviours S1, S2…; the plan says how). It's a switch on the Plan stage, on unless switched off, so pipelines made before it get it too. Eregion adds the spec instructions to each stage's own prompt (`SPEC_PROMPTS`), so custom prompts get them: Plan writes it, a stage that changes files is held to it (spec wins on what, plan on how), Review audits every behaviour in review.json's `spec` list (one not met fails the review as a high issue), PR writes How to test from it, and the rest get it for context. Approval waits for a valid spec. It goes to Linear as an "Approved spec" document, is kept through a reset to Plan, and the build log's appendix shows it with each review's audit. Tickets without spec.md carry on as before.
- Commit messages: each repo has a commit setting, by default following its commitlint config (commitlint.config.*, .commitlintrc*, or package.json's "commitlint"). A conventional config means every commit and PR title is "<type>(PP-123): <summary>" with the config's types, since a commit-msg hook and CI tools like Danger lint them: the builder gives each pass's subject under "## Commit" in build-notes.md and Eregion checks it before committing (one fix request, as for any output), Watch CI's fixes are "fix(PP-123): fix <check> (ci attempt n)", and the PR stage's titles are checked the same way. Repos without such a config keep "PP-123: <title> (build pass 1)".
- Intelligent review: an opt-in stage, added from its template (not in the default pipeline), that tells the PR reviewer where to focus. It's read-only, reads the ticket's diff, ranks the changes by impact and checks the core logic, writing reviewer-notes.md with a `## <repo>` section each (Start here, Worth a second look, Safe to skim). It never fails, so it never sends the ticket back: concerns go in the notes. The PR stage puts each repo's section in that PR's description under "## Reviewer notes", right after the Summary, when a stage before it writes the notes. There's at most one, and it must come before Pull requests. Notes aren't refreshed after Watch CI fixes.
- Complete: a ticket in Watch CI can be finished by hand, for when Eregion doesn't see a merge (a ticket stopped with CI needs you isn't polled, so a merge after that goes unnoticed). It stops any running fix, tears down the environment and frees the slot, marks the ticket done and moves it to the tracker's mapped done state, exactly as a merge would. PRs and the branch are left as they are.
- Code navigation uses Intelephense (free tier) by default, chosen by a test on PerchPeek's api repo (see plans/3-code-navigation.md): 16 s to index and right on services, facades, the container, relations (through the Laravel Idea helpers) and usages, where Phpactor hadn't finished indexing after 15 minutes. Servers start on the first go to definition, at most 2 run at once (about 1.6 GB each), and a worktree without vendor/ reads the main checkout's.
- Themes: Settings › Appearance offers Light (the design system's own), Dark, or Match the system. Dark redefines the design tokens under `[data-theme="dark"]` in `src/renderer/src/theme.css`, so every screen built on tokens follows; a few tokens the design system lacks (info text, the neutral chip, the conversation's colours, code backgrounds) are defined there for both themes. The dark values were made in Eregion and should move into the design system's tokens.json. Code views (diffs, patches, command output) stay dark in both themes. The choice is a setting (`appearance.theme`), kept in the browser too so the window opens in the right theme.
- The agent conversation reads like Claude's: prose in IBM Plex Sans with Markdown (lists, bold, italics, code, links), monospace only for commands and code, your messages as bubbles, and each thing the agent said as a step with the commands it ran folded into it (click the step to see them, each opening to its output; the step's dot shows running, done or failed).
- Native modules: better-sqlite3 only. Version 13 ships N-API prebuilds for every platform, so the same binary runs in Node (tests) and Electron, with no rebuild and no C++ build tools.

## Phases

1. Foundation: Electron + React shell, SQLite schema and data access, native and WSL runners, tool checks, First run screen.
2. Projects and recipes: projects, repos, variables, setup steps, services, teardown; the project setup screens; Projects index; import and export.
3. Ticket workspaces: slots, worktrees, the plan checkout, services, teardown.
4. Agents: Claude Code and Cursor adapters, prompt templates, messages (send now and queue), the session panel.
5. Pipeline and board: stages, output checks, review loops, stop states, Eregion's commits and pushes, Board and Ticket screens.
6. Integrations: Linear (own-app OAuth with PKCE, or API key; import, plan comment, status), GitHub through gh (push, PRs, checks, merges), PR stage, Watch CI.
7. Crew, Forge, Costs, Settings (skills, MCP, rules, integrations, agents, voice) and voice dictation.
8. Polish, README and run instructions.

## Progress

- [x] 1. Foundation
- [x] 2. Projects and recipes (steps 5 to 7 of setup arrive with phases 3, 5 and 6)
- [x] 3. Ticket workspaces
- [x] 4. Agents
- [x] 5. Pipeline and board
- [x] 6. Integrations (proven end to end on Word Magic: WM-1 went from Linear through PR #2 to merged and Done)
- [x] 7. Crew, Forge, Costs, Settings, voice (left for later: per-stage skill modes such as "always run" and "ask me first", allowing single tools of an MCP server, and MCP choices for Cursor runs)
- [x] 8. Polish and run instructions (the window, icon and launcher; pipeline history; README and MIT licence. Still to do: make the repo public, and installers)

## Reviewing code in Eregion (planned)

Turning the Diff tab into a place to review any code, yours or a colleague's, with PhpStorm-style click-through. Three plans, built in order, each after it's reviewed:

- [x] 1. [A better diff viewer](plans/1-diff-viewer.md): Monaco inline diff, file tree, viewed marks, keyboard. (Built; the Screen specs entry is drafted in the plan.)
- [x] 2. [Reviewing other people's PRs](plans/2-pr-reviews.md): a worktree for any PR or branch, GitHub comment threads both ways, submitting reviews. (Built without the optional Start environment; the Screen specs entry is drafted in the plan. Posting to GitHub not yet tried on a real PR.)
- [x] 3. [Following the code](plans/3-code-navigation.md): go to definition, find usages and back/forward through a language server, after a go/no-go test on a Laravel repo. (Step 0 chose Intelephense's free tier; TypeScript not done; the Screen specs entry is drafted in the plan. Shift twice opens Search everywhere, as in PhpStorm: file names first, then the language server's symbols, from two letters.)

## Home and PR feedback (planned)

- [x] 4. [Home, PR feedback and merge conflicts](plans/4-home-and-pr-feedback.md): a cross-project inbox of what's waiting on you, sending a ticket back with chosen PR comments, resolving comments, and resolving merge conflicts through Build. (Built; posting to GitHub and a real-repo conflict not yet tried; the Screen specs entry is drafted in the plan.)
- [x] 5. Agent reviews: on a PR waiting for your review, Agent review has a crew member (the first Reviewer unless you pick one) review it read-only in the review's worktree. Its steps (progress.json) show live on the Review screen, with its conversation behind "Show what it's doing". When it finishes, each finding in findings.json becomes a draft comment in your pending GitHub review: on its line when the diff shows that line and the worktree is on the PR's latest commit, otherwise on the file with its line named. Nothing is submitted. A branch's findings stay in Eregion. Runs belong to the review (`runs.review_id`; the runs table was rebuilt to allow it) and Costs counts them as Agent reviews. The Reviews screen is now one list, Waiting for your review: requested PRs, then reviews you started from a link or branch, until you submit a review on GitHub or the PR is merged or closed. (Posting drafts not yet tried on a real PR.)

## Polish list (phase 8)

- Window: open full screen (maximised); remove the File / Edit / View menu bar; one clean title bar with the Eregion name and the window controls on the same row (frameless window with our own drag region, or a hidden title bar with overlay controls). Done: frameless with our own title bar. Inside WSL, `npm start` runs Electron as a Wayland client (`scripts/electron-flags.mjs`), because under X11 WSLg can't drag or minimise a frameless window.
- App icon: the anvil mark from the design system, for the window, the taskbar and the WSLg launcher, instead of the default Electron / Linux penguin icon. Done: the window and title bar; the taskbar needs the launcher installed (see V1 fixes).
- Pipeline versions: restore an older pipeline version (saved as a new version), or pull a single stage's settings from an older version, with a diff of what changes.
- README (including the Linear app steps), licence, run instructions; then make JoelBeer/eregion public.
- Packaging: leave onnxruntime-node (about 550 MB, pulled in by transformers.js) out of installers; dictation uses the WebAssembly runtime bundled in the renderer.

## V1 fixes (from using it)

Places where V1 didn't match its own design. New features are in the design doc's V2 tab.

- [x] Forge chats on Cursor never answered: `cursor-agent -p` exits at once in a folder it hasn't been told to trust ("Workspace Trust Required"), and only stages passed --force. The Forge now passes `--trust --mode ask` (trusted, read-only). And any agent that fails before saying why now gets a failed result with the reason (its stderr), so the conversation shows it instead of sitting on Starting.
- [x] Plan questions are one card, a question at a time: ‹ Question 2 of 7 › with a dot per question (filled once answered). Answering moves on to the next open one, and once all are answered the card says so with Next: review the plan. The "N questions waiting for you" box above the conversation is gone.
- [x] A stage's steps (progress.json) are pinned to the bottom of its conversation, above the message box: one line with the step it's on, a progress bar, and All steps for the whole list. The conversation is at the top.
- [x] Every conversation (a ticket's stages, the Forge, an agent review) is a box that fills the screen below where it sits (at least 480 px), so the page doesn't grow as the agent talks. Only the messages scroll; the question card (up to half the box, scrolling on its own past that), the steps and the message box stay at the bottom. New messages keep you at the end unless you've scrolled up, which shows Jump to latest.
- [x] F (or F11, or the Focus button in its header) fills the window with a conversation, as it does for the diff: the header, stages and tabs go, and the questions, steps and message box come too. F or Escape puts it back; F is a letter while you're typing. Where a diff shares the page (an agent review), F goes to whichever the pointer is over.
- [x] checks.md's Not checked list takes a note after the behaviour ("- S5 (part): why") and several behaviours on a line ("- S4, S5: why"). Only "- S5: why" was read before, so a planner's "(part)" blocked Accept.
- [x] Skim reading has one switch, in Settings › Appearance. The switches on the conversation, Outputs, Proof and plan review are gone; they all follow the setting.
- [x] Board tiles open the ticket from a click anywhere on the tile, not just the title (the title link stretches over the card; the PR and Open app links keep their own action).
- [x] Taskbar icon: WSLg only reads app entries from the system folders (`/usr/share/applications`, `/usr/local/share/applications`), and matches them to the window's app id (`eregion`). `npm run install-launcher` now installs the entry and icons into `/usr/local/share` inside WSL (it asks for your password), so the taskbar shows the anvil instead of the penguin.
- [x] Voice: a status line shows listening (level meter and timer) and then transcribing (spinner and timer), so it never looks as if nothing happened. A downloaded model loads in the background and dictation can start while it loads; the words wait for it. The Small model takes about 13 s for a 2 s clip on this machine; Base is quicker.
- [x] Pipeline editor matches the screens canvas: stage cards with a drag handle, a + between stages to insert one there, Add stage at the end (before Watch CI), the Watch CI switch on its card, and a dashed outline on the drop target.
- [x] Costs: 25 tickets at a time, more as you scroll, with a search by key or title; a ticket's runs open under its row. The totals always cover the whole period.
- [x] The window could stop appearing inside WSL: it was created hidden and shown on ready-to-show, but under Wayland a window that was never shown gets no frames, so a heavy page may never paint and the window never appeared (the first launch after a WSL restart often still worked, which made it look like WSLg was stuck). It is now shown at once, with the blue background until the page draws. (X11 is no way out: WSLg puts an invisible title strip of its own over the top of a frameless window there, which takes every click on our title bar.)
- [x] One Eregion at a time: opening it again from the Start menu or taskbar brings the open window back instead of starting a second copy on the same database.
- [x] Commands run with the user's own terminal environment. At startup Eregion reads the login shell's environment once (`$SHELL -ilc`, so ~/.zshrc counts too: nvm, Herd, Homebrew), and every command and agent starts from it. What only Eregion needs stays out: `NODE_ENV=production` (it made `yarn install` skip devDependencies, so a worktree had no turbo), npm's `npm_*` variables (nvm won't load while `npm_config_prefix` is set) and the `node_modules/.bin` folders `npm run` puts on PATH. Commands and agents then start in plain `bash -c`, not a login shell: on macOS a login bash runs /etc/profile, whose path_helper moved /usr/local/bin and the system folders back in front of ~/.zshrc's PATH, so Homebrew's php beat Herd's. Only when the environment couldn't be read (startup files slower than 5 s), and inside WSL, does bash log in.
