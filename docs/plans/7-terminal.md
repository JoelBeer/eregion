# Plan 7: A terminal inside Eregion

Status: built, not yet committed. Tried on macOS in Electron; not yet inside WSL or in a Windows build. Uses the runners (`src/main/runner/`) and the screens from [plan 2](2-pr-reviews.md) (reviews) and [plan 6](6-git-tree-and-tags.md) (the Git screen) to know where a terminal should start.

## Why

Eregion does the work in worktrees, but the moment you want to look at one yourself you leave the app:
- running `git log`, `php artisan tinker` or the tests in a ticket's worktree means opening iTerm and finding the worktree's folder
- the same for a review's worktree, or your own checkout while you're on the Git screen
- inside WSL it's Windows Terminal, then `cd` into a Linux path
- running Claude Code by hand next to a ticket means a second window you keep switching to

This plan adds:
1. **A terminal panel** along the bottom of the window, opened and hidden with Cmd+` (Ctrl+` on Windows and Linux), as in VS Code.
2. **The right folder:** it starts where you're looking: the ticket's worktree, the review's worktree, the repo's checkout.
3. **Your own shell:** zsh with oh-my-zsh, your prompt, theme, plugins, aliases and history, as in iTerm.
4. **Tabs that keep running** while you move between screens and projects.

## What you'll see

### The panel

- **Cmd+`** opens the panel and puts the cursor in it. If it's open but you're working elsewhere in Eregion, Cmd+` moves the cursor back into it. If the cursor is already in it, Cmd+` hides it. Hiding never stops anything: the programs keep running.
- The panel sits under the screen, right of the sidebar. The screen above gets shorter; conversations and diffs, which fill the space below where they sit, fill down to the panel instead of to the bottom of the window. Focus mode (F on a conversation or diff) fills the space above the panel.
- **Height:** drag the panel's top edge. 40% of the window at first, at least 120 px, and always leaving 200 px for the screen. **Maximise** fills the content area; again puts it back. Height and open or hidden are remembered.
- **Header:** the tabs, then **+** (a new terminal in this screen's folder) with **▾** beside it (pick another folder), Maximise, and Hide.
- The first Cmd+` with no tabs opens one in this screen's folder.

### Where a terminal starts

A new terminal starts in the folder of what you're looking at, in that repo's runtime (a WSL repo's terminal runs inside WSL):

| You're on | It starts in | Tab name |
|---|---|---|
| A ticket, with its environment up | The worktree of the repo you're looking at (the Diff tab's open file, the Git tab's section), otherwise the ticket's first repo | `PP-123 · api` |
| A ticket without an environment (before Build, or torn down) | The repo's checkout | `api` |
| A review | The review's worktree | `Review · api #57` (`Review · api feature/foo` for a branch) |
| The Git screen or Compare | That repo's checkout | `api` |
| Board, Pipeline, project setup, Reviews, Costs, Forge | The project's first repo's checkout | `api` |
| Home, Projects, Crew, Settings | The current project's first repo; with no projects, your home folder | `api`, or `~` |

**▾** lists, for this screen: each repo's worktree of the ticket (or the review), each repo's checkout in the project, and your home folder.

A tab's name is Eregion's, not the shell's: oh-my-zsh sets the terminal title to `user@host: ~/path`, which says little when every worktree is called `api`. The shell's title shows when you hover the tab. When a program other than the shell is running, it's added: `PP-123 · api — vim`. Double-click a tab to rename it.

### Tabs

- Tabs belong to the window, not to a screen. Opening a ticket, switching project or going to Settings leaves every tab as it was and running. A tab doesn't follow you: it stays in the folder it started in.
- **Closing a tab** (its ×, or `exit`): if only the shell is running, it closes. If a program is running in it: "vim is still running in PP-123 · api. Close the tab and stop it?" with **Close** and **Cancel**.
- **When the shell exits by itself:** with code 0 the tab closes. Otherwise it stays, showing "The shell exited with code 1." and **Start again**, so you can read what happened.
- A program you started with `nohup` or `disown` keeps running after its tab closes, as it would after closing iTerm.
- **When a ticket's environment is torn down** (Reset to Plan, Complete, a merge in Watch CI, Tear down): terminals in its worktrees are closed first, since the folder is about to go. Where teardown asks first, it says so: "1 terminal open in PP-123's worktree will be closed." The tab stays, showing "PP-123's worktree was removed.", until you close it.
- **Quitting Eregion** stops every terminal. If a program is running in any of them, Eregion asks first: "2 terminals have programs running: vim in PP-123 · api, php artisan serve in api. Quit anyway?" (Quit, Cancel; a setting turns this off).
- On macOS, closing the window doesn't quit Eregion, so the terminals keep running and come back, with what they showed, when you open the window again. The same after the window reloads.
- Tabs don't come back after quitting.

### Your shell

The terminal runs your login shell the way iTerm and Terminal do: logged in and interactive (`$SHELL -il`), so it reads /etc/zprofile, ~/.zprofile and ~/.zshrc itself. oh-my-zsh, its theme (powerlevel10k included), plugins, aliases and ~/.zsh_history are the ones you already have. Nothing is configured for Eregion.

It's a real terminal (a PTY), so programs that take the whole screen work: vim, less, htop, git's pager, tmux, and Claude Code itself. They resize with the panel.

Two variables say where you are, for your ~/.zshrc if you want them: `TERM_PROGRAM=Eregion` and `EREGION_TERMINAL=1`.

### How it looks

- **Colours follow Eregion's theme,** light or dark, and change with it. The background, text, cursor and selection come from the theme's tokens; the 16 terminal colours are new tokens in both themes (below). In light, text too faint against white (a theme's bright yellow) is darkened until it reads (a minimum contrast of 4.5 to 1). Programs using 24-bit colour get it.
- **Font:** MesloLGS NF at 13 px, included with Eregion. It's the font powerlevel10k recommends, with the Nerd Font glyphs oh-my-zsh themes draw (branch, folder, git status icons), so the prompt looks right without installing anything. That matters inside WSL most: Eregion there is a Linux app and can't see the fonts installed on Windows. Settings › Appearance › Terminal changes the font and size.
- Wide characters and emoji take two cells, as they do in iTerm.

### Keyboard

**Anywhere in Eregion:**

| Keys (macOS / Windows and Linux) | |
|---|---|
| Cmd+` / Ctrl+` | Open, go to, or hide the terminal (above) |
| Ctrl+` (macOS too) | The same, for when macOS keeps Cmd+` (below) |
| Cmd+Shift+` / Ctrl+Shift+` | New terminal in this screen's folder |

**In the terminal,** every key goes to the shell except these:

| Keys (macOS / Windows and Linux) | |
|---|---|
| Cmd+C / Ctrl+Shift+C | Copy the selection |
| Cmd+V / Ctrl+Shift+V | Paste (as one paste, so zsh doesn't run pasted lines one by one) |
| Cmd+A / Ctrl+Shift+A | Select everything in the terminal |
| Cmd+K / Ctrl+Shift+K | Clear the screen and what's scrolled off, keeping the prompt |
| Cmd+F / Ctrl+Shift+F | Find in the terminal: a box at the panel's top right, Enter and Shift+Enter for next and previous, Escape closes it |
| Cmd+Shift+[ and ] / Ctrl+PageUp and PageDown | Previous and next tab |
| Cmd+← and → (macOS) | Start and end of the line |
| Option+← and → (macOS) | Back and forward a word |
| Cmd+Backspace, Option+Backspace (macOS) | Delete to the start of the line, delete a word |

Ctrl+C is always the shell's interrupt. On macOS the Option key types characters as usual (# is Option+3 on a UK keyboard); a setting makes it Meta instead, for Emacs-style shortcuts.

**Links:** web addresses the terminal prints are underlined on hover and open with Cmd+click (Ctrl+click elsewhere), through the same opener as the rest of Eregion (the Windows browser inside WSL). Only http and https.

**Right-click:** Copy, Paste, Select all, Clear.

**Eregion's own shortcuts leave the terminal alone.** While the cursor is in the terminal:
- F (focus mode), j, k, n, p, v, t (the diff), and Shift twice (Search everywhere) do nothing: the terminal counts as typing, as the message box does. Typing two capitals quickly doesn't open Search everywhere.
- The diff viewer's Cmd+P, Cmd+T, Cmd+[ and Cmd+] (Ctrl elsewhere) go to the shell. They matter there on Windows and Linux: Ctrl+P is the previous command, Ctrl+T swaps two letters, and Ctrl+[ is Escape in vim.
- Escape goes to the program (vim needs it), never to Eregion's popovers and boxes behind it.

Clicking anywhere else in Eregion (the conversation's message box, the diff) takes the cursor out of the terminal and Eregion's shortcuts work again there.

**Cmd+` on macOS:** macOS uses Cmd+` for "Move focus to next window" (System Settings › Keyboard › Keyboard Shortcuts › Keyboard), and Chromium keeps the keys macOS reserves away from the page, so the page never sees them. Eregion catches Cmd+` as a menu shortcut instead (a hidden Toggle terminal item in the Window menu), which macOS checks before cycling windows. Eregion has one window, so nothing is lost there. Step 0 checks this by hand with the macOS shortcut on. If the menu doesn't get it either, Ctrl+` (VS Code's own default on the Mac, for this reason) always works, and the empty panel says how to switch off the macOS shortcut. Keys are matched by the key itself (`Backquote`), so it's the key left of Z on a UK Mac keyboard and left of 1 on a US one.

## How

### Why node-pty now

The build plan records "No embedded terminal, so no node-pty" and "Native modules: better-sqlite3 only". The first was about agents: Plan runs as a conversation over Claude Code's stream-json rather than in a terminal, and that stays true. Agents keep running headless through `runner.spawn`. This terminal is for you, and it can't be done with `child_process`:
- without a TTY, zsh doesn't start its line editor, so there's no prompt editing, completion, history search or autosuggestions
- vim, less, htop, git's pager and Claude Code's interface need a terminal to draw on, and refuse or fall back to plain output without one
- there's no window size to tell them about, so nothing resizes

So the decisions become: "Agents run headless; the terminal panel uses node-pty" and "Native modules: better-sqlite3 and node-pty".

**Building node-pty for Electron:**
- `node-pty` (Microsoft's, the one VS Code uses), 1.1 or later. It's an N-API module, so like better-sqlite3 13 one binary loads in both Node (Vitest) and Electron, with no `electron-rebuild` per Electron version.
- Prebuilt binaries: node-pty ships them for macOS (arm64, x64) and Windows (x64, arm64, with ConPTY). For Linux, inside WSL, step 0 checks whether there's one; if not, `npm install` compiles it, which needs `build-essential` and `python3` in WSL (`sudo apt install build-essential python3`), and the README says so. If that's too much to ask, `@homebridge/node-pty-prebuilt-multiarch` has Linux prebuilds with the same API. Don't add `@electron/rebuild` unless step 0 shows a binary that's tied to Electron's version.
- Main process only. `electron-vite`'s `externalizeDepsPlugin` already keeps dependencies out of the main bundle, so node-pty is loaded from node_modules as better-sqlite3 is.
- Packaging, once installers are built (they're still on the polish list): node-pty goes in electron-builder's `asarUnpack`, since its `.node` file and helpers have to be real files to run. On macOS its `spawn-helper` must keep its executable bit (a known cause of "posix_spawnp failed") and is signed and notarised with the app. On Windows, its `conpty.dll` and `OpenConsole.exe` go unpacked too.
- The renderer gets xterm.js (`@xterm/xterm`, plain JavaScript, bundled by Vite) with its addons: fit (sizes to the panel), web-links, search, unicode11 (character widths) and webgl (drawing, falling back to xterm's own when WebGL isn't there or is lost, which can happen under WSLg). The main process uses `@xterm/headless` and `@xterm/addon-serialize` to keep each tab's screen for when the window comes back.

### The runner gains a terminal

Every process goes through its repo's runner, and node-pty is no exception. `src/main/runner/pty.ts` is the only file that imports node-pty, as `process.ts` is for `child_process`. `Runner` gets one method:

```ts
/** Starts the user's own shell, logged in and interactive, on a pseudo-terminal. `cwd` is a path inside the runtime. */
openTerminal(options: { cwd: string; cols: number; rows: number }): Pty

interface Pty {
  readonly pid: number
  /** The program in the foreground, e.g. "vim"; the shell's name when nothing else is running. */
  readonly process: string
  onData(listener: (data: string) => void): void
  onExit(listener: (exit: { code: number; signal?: number }) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  pause(): void
  resume(): void
  /** Hangs up, as closing a terminal window does. */
  kill(): void
}
```

It's the user's shell rather than any argv, so nothing can ask for a terminal running something else.

**NativeRunner** (macOS, Linux, and Eregion running inside WSL, which is a Linux app there):
- The shell is `$SHELL`, else the account's shell (`os.userInfo().shell`), else `defaultShell()`. Started as `<shell> -il`, the way iTerm starts one.
- Its environment is **not** `commandEnvironment()`. Commands start from the login environment Eregion read at startup, in plain `bash -c`, because a login bash on macOS reruns path_helper and puts the system folders back in front of ~/.zshrc's PATH. The terminal is the opposite case: it is the login shell, and reads ~/.zshrc itself, as iTerm's does, after /etc/zprofile's path_helper. Layering the environment read at startup on top would put every PATH entry in twice and carry over another shell's state.
- So it starts from the environment Eregion was opened with (`withoutAppOnly(process.env)`), less what describes another terminal (`TERM_PROGRAM`, `TERM_PROGRAM_VERSION`, `TERM_SESSION_ID`, `ITERM_*`, `LC_TERMINAL*`, `VSCODE_*`, `WT_*`, `COLORTERM`), then sets:
  - `TERM=xterm-256color`, `COLORTERM=truecolor`
  - `TERM_PROGRAM=Eregion`, `TERM_PROGRAM_VERSION=<app version>`, `EREGION_TERMINAL=1`
  - `LANG=<your locale>.UTF-8` (from Electron's locale, `en_GB.UTF-8`; `en_US.UTF-8` if that isn't installed) when none of `LANG`, `LC_ALL` and `LC_CTYPE` is set. Apps opened from the Dock get none, and without UTF-8 zsh and powerlevel10k can't draw their glyphs. iTerm and VS Code set it the same way.
- On Windows, for repos that live on Windows: PowerShell (`pwsh.exe` when it's on PATH, else `powershell.exe`) through ConPTY.

**WslRunner** (a Windows build reaching a WSL distro):
- `wsl.exe -d <distro> --cd <path>` with no command, which starts your default shell in that distro, logged in, as Windows Terminal does. Through ConPTY, so it's a real terminal on the Linux side.
- Windows variables don't cross into WSL unless `WSLENV` names them, so the variables above are set on `wsl.exe` and listed in `WSLENV` (`TERM/u:COLORTERM/u:TERM_PROGRAM/u:TERM_PROGRAM_VERSION/u:EREGION_TERMINAL/u`).
- `pid` is the Windows `wsl.exe`, not the Linux shell. Stopping what the shell started needs the Linux pid; step 0 settles how to get it (likely by finding the shell on the terminal's tty with a one-off `wsl.exe` call). Until then, closing relies on the hang-up WSL sends when `wsl.exe` goes.

### Main process (`src/main/terminal/`)

`TerminalManager`, one per app, made in `createBackend`:
- **Tabs:** id, place, label, runner, the `Pty`, and a headless xterm mirroring its output (10,000 lines, as on screen).
- **Places, not paths:** the renderer asks for a place (`{ kind: 'ticket', ticketId, repoId? } | { kind: 'review', reviewId, repoId? } | { kind: 'repo', repoId } | { kind: 'home' }`). The manager finds the folder and the runner from the database. The renderer never sends a path or a command.
- **Output:** each tab's output is gathered for up to 8 ms and sent as one message, so `cat` of a large file is hundreds of messages, not hundreds of thousands.
- **Flow control:** the renderer acknowledges output once xterm has drawn it. When a tab has more than 1 MB unacknowledged, its PTY is paused; under 256 KB it's resumed. So `yes` or a runaway log neither freezes the window nor fills memory.
- **Closing a tab:** `kill()` hangs up the shell (SIGHUP, or closing the pseudo-console on Windows), and zsh passes the hang-up on to its jobs, as when an iTerm tab is closed. Anything still running after 3 seconds is stopped with the runner's `killTree` (inside WSL with the Linux pid).
- **Teardown:** `closeIn(path)` closes the terminals in a worktree. Environment teardown and Reset to Plan call it before removing worktrees (on Windows a shell sitting in a folder stops it being deleted).
- **Quit:** `runningPrograms()` lists tabs whose foreground program isn't the shell, for the quit question, asked from `before-quit` before `backend.shutdown()`. `shutdown()` then closes every terminal, with the same 3-second rule.
- If Eregion itself crashes, the system hangs up every terminal it had (their pseudo-terminals close), so nothing is left behind but what you `nohup`ed.
- Output is kept in memory only, for the tab's life. It's never written to the database, to logs, or to a ticket's build log. Eregion never types into a terminal: what reaches a shell is your keys and your pastes.

### IPC

Terminal output is too busy for the general `event` channel, which every screen's queries listen to. It gets its own channels, and the preload a second bridge, `window.eregionTerminal`, like `eregionWindow`:

```ts
interface TerminalBridge {
  open(place: TerminalPlace, size: { cols: number; rows: number }): Promise<TerminalTab>
  /** Every open tab with its screen so far, to draw after the window opens or reloads. */
  list(): Promise<Array<TerminalTab & { screen: string }>>
  write(id: string, data: string): void          // ipcRenderer.send('terminal-input'): no reply, keys arrive in order
  resize(id: string, cols: number, rows: number): void
  ack(id: string, bytes: number): void
  close(id: string, options?: { force?: boolean }): Promise<{ closed: true } | { closed: false; running: string }>
  rename(id: string, label: string): Promise<void>
  onOutput(listener: (message: TerminalMessage) => void): () => void
  onToggle(listener: (action: 'toggle' | 'new') => void): () => void
}

type TerminalMessage =
  | { id: string; data: string }
  | { id: string; exit: { code: number; signal?: number } }
  | { id: string; title: string }          // the shell's title, for the tab's hover
  | { id: string; program: string }        // checked when the title changes and once a second while a tab is on screen
  | { id: string; closed: 'teardown' | 'quit' }
```

Main checks every `terminal-input` message (a known tab id, a string, at most 1 MB) and drops the rest. The web preview has no `eregionTerminal`, so there the panel says "The terminal works in the Eregion app, not in the web preview."

The toggle reaches the renderer from the main process: on macOS from the hidden Window menu item; on Windows and Linux, which have no menu, from the window's `before-input-event`, which sees keys before the page does. Both send `onToggle`, so it works wherever the cursor is.

### Shared (pure, tested)

`src/shared/terminal.ts`:
- `terminalPlace(route, screenState)`: the place for a new terminal on each screen (the table above).
- `tabLabel(place, names, program)`: `PP-123 · api — vim`.
- `terminalEnvironment(base, { appVersion, locale })`: what's removed and what's set.
- `terminalKey(event, platform)`: which keys the terminal keeps for itself, and which go to the shell.
- `terminalTheme(tokens, mode)`: xterm's theme from the token values.

### Renderer

- `components/terminal/TerminalPanel.tsx`: in `App`'s frame below the screen, outside the screen switch, so changing screens never unmounts a tab. Hidden tabs are hidden, not unmounted. It sets `--terminal-height` on the root, which the conversation and diff boxes and focus mode use for where the bottom is.
- `components/terminal/TerminalView.tsx`: one xterm per tab, sized with fit on panel resize (debounced, then `resize`), theme updated when the theme changes.
- **Keys:** the panel stops keydown and keyup from inside it going further, which covers the handlers that listen as keys bubble up (Escape in the environment popover and Git's boxes, focus mode's F). Handlers that listen first (the diff's Cmd+P, T, [ and ], and Shift twice) check `inTerminal(event.target)` and leave those keys alone. xterm's own key handler passes the keys in the table above to the panel instead of the shell.
- **Tokens:** `--term-bg`, `--term-fg`, `--term-cursor`, `--term-selection`, and `--term-black` to `--term-bright-white` (16), in `theme.css` for light and dark, made from the design system's colours (red, amber, moss, primary, lilac, teal). Like the theme's other additions, they should move into the design system's tokens.json.
- **Font:** MesloLGS NF's four styles in `src/renderer/src/fonts/` (about 2.6 MB, Apache 2.0), loaded with `@font-face`; the terminal waits for them before drawing, or xterm measures the wrong cell size.

### Settings (no migration)

`terminal.fontFamily` (MesloLGS NF), `terminal.fontSize` (13), `terminal.optionIsMeta` (off, macOS only), `terminal.askBeforeQuit` (on). Shown in Settings › Appearance › Terminal. The panel's height and whether it's open are kept in local storage, as the current project is.

## Build order

Each step is one commit:

0. **Go or no-go, by hand:**
   - node-pty installs and loads in Electron 44 and in Vitest's Node on macOS (arm64) and inside WSL (Linux x64), and what it takes there (prebuild, or a compiler).
   - Cmd+` reaches the hidden menu item with macOS's "Move focus to next window" on.
   - A Windows build: `wsl.exe --cd` starts a logged-in shell, `WSLENV` carries TERM through, and how to find the Linux shell's pid.
   - oh-my-zsh with powerlevel10k in xterm.js with MesloLGS NF under WSLg, with WebGL.
   The answers go in the build plan's Decisions, with the reversed node-pty decision.
1. **The PTY in the runners:** `pty.ts`, `openTerminal` on both runners, `terminalEnvironment`.
2. **TerminalManager and IPC:** the bridge, batching, flow control, closing, shutdown. No screen yet.
3. **The panel, one tab:** Cmd+`, fit, theme tokens, the font, copy and paste, clear, links, find; Eregion's shortcuts leaving the terminal alone; the screens measuring the space above the panel.
4. **Tabs and places:** where each screen starts, + and ▾, labels, the close question, exit codes, coming back after the window closes or reloads.
5. **Teardown, quit and settings:** closing terminals in a removed worktree, the quit question, Settings › Appearance › Terminal.
6. **Docs:** the build plan's decisions, the README (anything step 0 says WSL needs), the Screen specs entry, and the "What Eregion does today" tab.

## Tests

- **Pure:**
  - `terminalEnvironment`: drops `NODE_ENV`, `npm_*`, npm's PATH folders and other terminals' variables; sets TERM, COLORTERM, TERM_PROGRAM; sets LANG only when no locale is set.
  - `terminalPlace` for every row of the table: a ticket with and without its environment, the Diff tab's file in the second repo, a review of a branch, the Git screen's repo tab, Home with no projects.
  - `tabLabel`, with and without a program.
  - `terminalKey`: Cmd+` on macOS, Ctrl+` elsewhere, matched by `Backquote` on a UK layout; Ctrl+P, Ctrl+T and Ctrl+[ go to the shell on Linux; Ctrl+C is never copy.
  - `terminalTheme`: both themes complete, minimum contrast in light only.
- **Runners, with node-pty faked:** the native shell and its arguments (`$SHELL`, then the account's shell, then the default), the WSL command line with `--cd` and `WSLENV`, pwsh or powershell on Windows.
- **Integration, with a real PTY in a temporary folder** (zsh, or bash where there's no zsh, with a temporary HOME and ZDOTDIR so the developer's own startup files aren't read):
  - it's a terminal (`[ -t 0 ]`), TERM is xterm-256color, and `tput cols` follows a resize
  - it starts in the folder asked for
  - both .zprofile and .zshrc ran
  - Ctrl+C stops a `sleep`; exit codes come back
  - closing stops the shell and a `sleep 1000` it started, within 3 seconds; a shell ignoring the hang-up is stopped after the wait
  - `yes` with nothing acknowledged pauses the PTY and memory stays bounded; acknowledging resumes it
  - a tab's screen, serialised and drawn again, reads the same
  - `closeIn(path)` closes only the terminals in that worktree; `shutdown()` closes them all
- **Checked by hand,** on macOS, then inside WSL under WSLg, then a Windows build reaching WSL:
  - the prompt next to iTerm's: powerlevel10k's glyphs and colours, oh-my-zsh's git aliases (`gst`), zsh-autosuggestions, history from earlier shells on the up arrow
  - vim, less, htop, `git log`'s pager, tmux, and `claude` full screen, resizing with the panel
  - 24-bit colour, emoji, a link, Cmd+K, copy and paste, find, Option+3 typing #
  - the F, Shift twice and diff shortcuts on a ticket's Diff tab with the cursor in the terminal, and after clicking back into the diff
  - tabs kept running across screens and projects; macOS window closed and reopened; quit with vim running
  - light and dark, switched while a terminal is open

## Left out

- Splitting a tab into panes: tmux does that.
- Bringing tabs back after Eregion restarts.
- The terminal in the web preview.
- Shell integration: marking each command, a tab following `cd`, rerunning a recent command.
- Opening a file path the terminal prints (`app/Models/User.php:42`) in your editor.
- Choosing a different shell per tab. Your login shell is the one used; change it with `chsh`.
- Moving the panel to the side or its own window.
- Font ligatures.
- Agents in terminals: stages, Forge and agent reviews stay headless. Claude Code you start in a terminal is yours: Eregion doesn't track it and Costs doesn't count it.

## Done when

- Cmd+` (Ctrl+` on Windows and Linux) opens a terminal along the bottom, in the folder of the ticket, review or repo you're on, and hides it again.
- It's your shell as iTerm shows it: prompt, theme, plugins, aliases and history, on macOS and inside WSL, powerlevel10k's glyphs included, without installing a font.
- vim, less, htop, git's pager, tmux and Claude Code work full screen and resize with the panel.
- Several tabs run at once and keep running while you move around Eregion; closing a tab, tearing down its worktree or quitting stops what's in it.
- No Eregion shortcut takes a key from the terminal, apart from the ones listed, and the terminal takes none of Eregion's elsewhere.
- Light and dark follow Eregion's theme.
- `npm test`, `npm run typecheck` and `npm run build` pass.

## As built

Decisions taken before building: **Ctrl+`** is the shortcut on every platform, macOS too (Cmd+` stays macOS's own window switcher, so no hidden menu item); **colours follow the theme**; **MesloLGS NF is bundled**. The other open questions took the plan's defaults: Ctrl+` with the panel open but the cursor elsewhere moves the cursor into it; quitting asks while programs run (a setting turns it off); a ticket's project variables are not exported into its terminals.

- **Runners** (`src/main/runner/pty.ts`, `openTerminal` on both runners): `$SHELL -il` (else the account's shell, else the default) natively, PowerShell on Windows, `wsl.exe -d <distro> --cd <path>` with the variables in `WSLENV` for a Windows build reaching WSL. `openTerminal` is optional on `Runner`, so wrappers and fakes needn't have it. The environment is `terminalEnvironment` (`src/shared/terminal.ts`) on what Eregion was opened with.
- **TerminalManager** (`src/main/terminal/manager.ts`) and **places** (`places.ts`): as planned (8 ms batches, pause past 1 MB unacknowledged and resume under 256 KB, the close question, SIGHUP then the runner's `killTree` after 3 s, `closeIn` before a worktree is removed, `shutdown` on quit). A tab's screen for drawing again is the raw output it printed (the last 2 MB), replayed into a fresh xterm sized first, rather than a headless xterm; so `@xterm/headless` and the serialize addon aren't used. Places add `{ kind: 'project' }` (the project's first repo). Which program is running comes from node-pty's foreground process, checked once a second. Teardown and removing a review's worktree call `workspaces.beforeRemove`.
- **IPC**: one `terminal` invoke channel (open, list, places, close, restart, rename), `terminal-input`, `terminal-resize` and `terminal-ack` sends, and `terminal` messages back, through `window.eregionTerminal`. The toggle is a window keydown listener in the renderer (Ctrl+` reaches the page on every platform), not `before-input-event`.
- **Panel** (`components/terminal/TerminalPanel.tsx`, `TerminalView.tsx`): in `App` under the screen, hidden rather than unmounted. `--terminal-height` on the root moves conversations', diffs' and both focus modes' bottom edge above it. Keys typed in it stop there; the diff's capture-phase shortcuts and the conversation's F check for `.er-terminal`. Copy and paste on macOS come from the Edit menu (Cmd+C, Cmd+V); Cmd+K clears, Cmd+F finds, Cmd+Shift+[ and ] change tab, Cmd+← → and Backspace send line start, end and delete-line. Elsewhere Ctrl+Shift+C, V, A, K, F and Ctrl+PageUp/PageDown. Links open with Cmd+click (Ctrl+click elsewhere), http and https only. WebGL drawing, falling back to xterm's DOM drawing.
- **Font**: MesloLGS NF Regular and Bold only, copied from the font powerlevel10k installs (each file is about 2.6 MB, not 2.6 MB for all four as planned); italics are slanted by the browser. `src/renderer/src/fonts/README.md` says where it's from and its licence.
- **Settings › Appearance › Terminal**: font size (live) and Ask before quitting. Font family and Option as Meta were left out.
- **Left out for now**: Maximise isn't remembered; the panel's ▾ lists each worktree of a ticket with its environment up, each checkout, and home (not the Diff tab's open file or the Git tab's section, which `terminalPlace` was to read); teardown doesn't yet say beforehand how many terminals it will close.
- **Checked by hand on macOS in Electron**, in a copy with its own data folder: Ctrl+` opens a terminal in the Git screen's repo running the real zsh with oh-my-zsh and powerlevel10k, glyphs and truecolor right, `TERM_PROGRAM=Eregion`; vim full screen with the tab reading "api — vim"; the theme switching to dark while open; Ctrl+` hiding it from inside and bringing it back with the cursor in it; the tab still running after moving to the Board; a reload bringing the tab back with what it showed. Not tried: inside WSL (node-pty compiles there), a Windows build, the quit question, tmux and Claude Code full screen.

## Open questions

1. **Cmd+` on macOS:** if step 0 shows macOS keeps Cmd+` while "Move focus to next window" is on, is Ctrl+` (VS Code's own default on the Mac) enough, or should Eregion offer to switch the macOS shortcut off for you? That setting is for every app, not just Eregion.
2. **Colours:** the terminal follows light and dark, as asked, but Eregion's other code views (diffs, command output) stay dark in both themes, and powerlevel10k's colours were probably picked on a dark background. Follow the theme, always dark, or a setting?
3. **A ticket's variables:** should a terminal in a ticket's worktree have the ticket's resolved project variables (`app_port` = 8101 and the rest) exported? It helps commands that read them, but anything already in the worktree's .env would be overridden (Laravel never replaces a variable that's already set).
4. **The font:** include MesloLGS NF (about 2.6 MB) as planned, or ask you to install a Nerd Font? Inside WSL it would have to be installed in Linux, not Windows.
5. **Cmd+` when the panel is open but the cursor is elsewhere:** move the cursor into it (as planned) or hide it, as a plain toggle would?
6. **Asking before quitting** when programs are running: on by default, as planned, or off?

## Screen specs: draft

> **Terminal panel** (any screen, along the bottom, right of the sidebar). Ctrl+` (on every platform) opens it with the cursor in it, moves the cursor back to it if it's open, and hides it if the cursor is already there. Ctrl+Shift+` opens a new terminal. Header: the tabs, + (new terminal in this screen's folder) and ▾ (each worktree and checkout of this ticket, review or project, and your home folder), Maximise, Hide. The top edge drags to resize; height and open or hidden are remembered. Hiding stops nothing. In the web preview it says "The terminal works in the Eregion app, not in the web preview."
>
> **Where a terminal starts** (rule): a ticket with its environment up: the worktree of the repo on screen (the Diff tab's file, the Git tab's section), else the ticket's first repo. A ticket without an environment: that repo's checkout. A review: its worktree. Git and Compare: that repo's checkout. Board, Pipeline, setup, Reviews, Costs, Forge: the project's first repo's checkout. Home, Projects, Crew, Settings: the current project's first repo, or your home folder when there are no projects. In the repo's runtime (inside WSL for a WSL repo).
>
> **Tab name** (rule): `<KEY> · <repo>` for a ticket's worktree, `Review · <repo> #<n>` (or the branch) for a review's, `<repo>` for a checkout, `~` for your home folder; ` — <program>` added while a program other than the shell runs. The shell's own title on hover. Double-click to rename.
>
> **Closing:** × or `exit`. With a program running: "<program> is still running in <tab>. Close the tab and stop it?" (Close, Cancel). A shell that exits with code 0 closes its tab; any other code leaves "The shell exited with code <n>." with Start again. A torn-down worktree's tabs show "<KEY>'s worktree was removed." Teardown that asks first adds "N terminals open in <KEY>'s worktree will be closed." Quitting with programs running asks "N terminals have programs running: <program> in <tab>, …. Quit anyway?" unless switched off.
>
> **In the terminal:** your login shell (`$SHELL -il`; inside WSL your default shell), with your own startup files, as in iTerm. Every key goes to it except: copy, paste, select all, clear (Cmd+K), find (Cmd+F), previous and next tab, toggle; on macOS Cmd+←/→ and Option+←/→ move by line and word. Links open with Cmd+click. Colours follow the theme; font MesloLGS NF (included) 13 px unless changed in Settings › Appearance › Terminal.
>
> **Settings › Appearance › Terminal:** Font size, Ask before quitting when programs are running (on).
