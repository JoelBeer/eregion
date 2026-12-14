# Plan 6: The git tree, branches and tags

Status: built (steps 1 to 7), not yet committed. Pushing a tag and the GitHub release are tested against a local bare origin, not yet on a real GitHub repo. Builds on [plan 1](1-diff-viewer.md) (the diff viewer) and [plan 2](2-pr-reviews.md) (reviews).

## Why

Eregion runs every ticket in its own worktrees, but it never shows you the repo itself:
- there's no history to look at, so you can't see where a ticket's branch sits against `main` or against the last release
- you switch your own checkout's branch in a terminal or PhpStorm
- tags aren't read anywhere, so "what's changed since v1.54.6?" and "is this in a release yet?" mean going to GitHub
- tagging a release means leaving Eregion

This plan adds:
1. **A Git screen** for each project: each repo's commit graph, with its branches and tags.
2. **Tag families with their own colours:** v1.54.6 and v1.54.7 are the same colour, p1.54.6 a different one, the same in every repo of the project.
3. **Previous tag:** where any commit or branch sits ("12 commits since v1.54.6"), and comparing a tag with the one before it.
4. **Switching your own checkout's branch,** with a branch picker that refuses to lose your work.
5. **Tagging a commit** and pushing the tag to GitHub.
6. **The same graph on a ticket,** scoped to its branch.

## Tag families and colours

A tag's **family** is its name with the version taken out. Its **version** is the longest run of numbers joined by dots (on a tie, the first). Anything straight after the version that starts with `-` or `+` is a pre-release or build note, not part of the family.

| Tag | Family | Version | Pre-release |
|---|---|---|---|
| v1.54.6 | `v` | 1.54.6 | |
| v1.54.7 | `v` | 1.54.7 | |
| p1.54.6 | `p` | 1.54.6 | |
| v1.55.0-rc.1 | `v` | 1.55.0 | rc.1 |
| 1.54.6 | (none) | 1.54.6 | |
| api/v2.3.0 | `api/v` | 2.3.0 | |
| release-2024.11.03 | `release-` | 2024.11.03 | |
| build-1234 | `build-` | 1234 | |
| latest | `latest` | (none) | |

A tag with no numbers is a family of its own. The family is shown as the tag with `…` in place of the version (`v…`, `p…`, `release-…`).

**Order within a family:** by version, number by number (1.54.10 after 1.54.9). A pre-release comes before its version (v1.55.0-rc.1 before v1.55.0). Tags with no version are ordered by date.

**Previous tag:** the highest-versioned tag in the family below this one. For a release, pre-releases are skipped (v1.55.0's previous is v1.54.7, not v1.55.0-rc.2); for a pre-release they aren't (rc.2's previous is rc.1).

**Colours:** the eight crew colours from the design system (ember, teal, periwinkle, brass, sky, rose, moss, lilac), chip in the tint with the accent as text and border, so they already work in both themes. A family keeps its colour for the whole project, in every repo, once it has one:
- The first time Eregion sees a family in a project, it takes the first colour no other family in that project has. Families seen in the same read take colours in order of their oldest tag.
- Once all eight are taken, a new family gets a colour from a hash of its name, so two families can share one. Hovering a tag always names its family.
- You can change a family's colour from the legend on the Git screen. The choice is kept.
- Pre-releases have their family's colour, drawn outlined instead of filled.

**Release family:** each repo has one family used for "since" lines. It's the family with the most tags unless you pick another in the legend (Use for "since").

## What you'll see

### Git screen

A new **Git** item in the sidebar, per project, between Reviews and Crew (`#/git/<project>?repo=<id>`).

**Header:**
- the repo, as tabs when the project has more than one
- your checkout's branch as a button (`main ▾`) that opens the branch picker
- how it stands against origin: "Up to date with origin", "3 behind origin", "2 ahead, 3 behind origin"
- **Fetch**, and **Pull** when it's behind and not ahead (fast-forward only)
- when your checkout has changes: "4 changed files" (never touched by Eregion)

**History and Tags,** two views of the screen, as tabs beside its title. History has no side panel: branches are picked from the Show dropdown above the graph, and tags are the chips on their commits. Clicking a tag chip opens the tag on the right, where its family's settings are too: its colour (Change colour) and Use for "since".

**Tags** is where tags are managed: a filter, then each family with its colour, tag count, Use for "since", Change colour and **Delete family…**, and under it its tags, newest first (25, then Show all), each with its commit (opens it in History), subject, "only here" when GitHub doesn't have it, when it was made, **Compare** with the previous tag, and **Delete**.

**Deleting tags** (one, or a whole family) asks first. The tags are always deleted from your checkout; **Also delete on GitHub** (shown when some are on GitHub, off until you tick it) deletes them there first. Left unticked, the box says they stay on GitHub and the next fetch brings them back; ticked, that it can't be undone from Eregion, that other people's clones keep their copies until they prune, and that a GitHub release on a deleted tag stays without it. A family asks you to type its name (three dots for the …) before the button works. If GitHub refuses, the tags it still has are left here too, with git's reason.

**Middle: the graph.** One row per commit, newest first, 200 at a time with more as you scroll:
- the lanes and merge lines
- the subject
- its refs as chips: your checked-out branch filled (`er-chip-forge`), other branches neutral, remote branches neutral and outlined, tags in their family's colour
- the ticket key, linking to its card, when the commit is on a ticket's branch or its subject starts with a ticket key Eregion knows
- author, how long ago, short sha

**Show:** one branch's history at a time, from a dropdown above the graph: Current branch (the default), then Local (with the ticket key for a ticket's branch) and Remote, with a search box. The branch you picked is remembered per repo; if it's deleted the graph goes back to the current branch. There's no all-branches view.

**Right: the selected commit** (or tag):
- the full message, author, date, sha (click to copy), parents
- **Since v1.54.6 · first in v1.54.7**: the nearest tag of the release family it comes after, and the first tag that contains it. Before it's in a tag: "Not in a v… tag yet". Every tag on the commit is listed first, whatever its family; other families don't get a since line.
- its changed files, opening the diff against its first parent in the plan 1 viewer
- **Tag this commit…** and **New branch from here…**
- for a tag: its annotation, who tagged it and when, **Previous: v1.54.6 (12 commits)** and **Compare with v1.54.6**

The screen re-reads the repo when the window gets focus, after Fetch, Pull, a switch or a new tag, and with Refresh. A branch switched in a terminal shows up when you come back to Eregion.

### Compare

Compare opens `v1.54.6 → v1.54.7` on its own screen (`#/git/<project>/compare?repo=<id>&from=&to=`). From and to are pickers, so any two tags, branches or commits can be compared; from a tag it starts on the previous tag in its family.

- a line: "12 commits, 3 pull requests, 48 files changed, between 4 Nov and 18 Nov"
- **Pull requests:** found from the commits (GitHub's "Merge pull request #n" and squash "(#n)" subjects), each with its title and author from GitHub, and its ticket when Eregion made it
- **Tickets:** ticket keys in the commits and branch names, linking to their cards
- **Commits:** the graph between the two
- **Files:** the plan 1 diff viewer, from one to the other

### Switching your checkout's branch

The branch picker (from the header's branch button, or a branch's menu in the refs):
- a search box, then Recent (the last five you switched to here), Local, Remote
- picking a local branch switches to it (`git switch <branch>`)
- picking origin/foo with no local foo makes and switches to a local foo tracking it (`git switch --track origin/foo`)
- **New branch…** asks for a name and where from (your current commit by default, or the selected commit or tag), then switches to it
- a tag can't be switched to on its own (that leaves you on no branch): its menu has New branch from v1.54.6 instead
- a branch in a ticket's worktree is shown but can't be picked: "Checked out in PP-123's worktree"

**When Eregion won't switch** (said in the picker, nothing changed):
- "Your checkout of api has 4 changed files. Commit them, or stash them and switch." with **Stash and switch**, which stashes them as "Eregion: before switching to <branch>" (untracked files included) and says where they are once it has switched. It never brings a stash back by itself.
- "api is in the middle of a merge" (or rebase, cherry-pick, bisect)
- whatever git itself says, as it says it

**What else reads your checkout,** named in the picker before you switch when it applies:
- the skills, MCP servers and rules agents get are read from your checkout's files (`.claude/skills`, `.mcp.json`, `.cursor/rules`), so they follow the branch you're on: "Agents read skills, MCP servers and rules from this checkout. Running agents keep what they started with."
- a recipe that uses `{{repo.main_path}}` reads from your checkout: "PP-123's environment reads from this checkout ({{repo.main_path}} in its setup)."

Ticket worktrees, reviews and the plan checkout are separate worktrees, so switching never changes them.

### Tagging a commit

**Tag this commit…** on a commit (in the graph's details or its right-click menu) opens a box:
- **Family:** the repo's families, the release family first, or a new one typed in
- **Name:** filled with the next version in that family after its highest tag, with buttons for each: Patch v1.54.8, Minor v1.55.0, Major v2.0.0. Editable. A name that's already a tag can't be used.
- **Message:** optional; the tag's name when left empty. Tags are always annotated, so they carry who made them and when.
- **Previous in this family:** "v1.54.7, 12 commits before this one". When the commit doesn't come after the family's highest tag: "This commit isn't after v1.54.7. Tagging it v1.54.8 puts the versions out of order."
- **Push to GitHub** (on when the repo has origin), with what it sets off:
  - workflows in `.github/workflows` at that commit whose `on: push: tags` matches the name: "Pushing v1.54.8 starts deploy.yml (tags: v*)"
  - when the commit isn't on any origin branch: "This commit isn't on GitHub yet. Pushing the tag pushes the commit too."
- **Also create a GitHub release** (off by default, only with Push): a release for the tag with notes from the pull requests since the previous tag in its family.

Create tag makes it locally; with Push it then pushes only that tag (`git push origin refs/tags/<name>`). If the push is refused (tag protection, a ruleset, no access), the tag stays local and the box shows git's message with Try again and Delete local tag.

Every tag has **Delete tag…** in its details, which asks as Tags does.

### On a ticket

A **Git** tab on the ticket, after Diff, one section per repo the ticket changes:
- "Branched from main at a1b2c3d, after v1.54.6. main has 5 commits since." (or "main hasn't moved since.")
- the graph from the branch point: the ticket branch's commits beside the base's, the same chips. Eregion's commits show the stage that made them (Build pass 2, CI fix 1) from their subjects.
- clicking a commit opens its diff

### On a review

The Review screen's header adds where the PR's branch sits: "into main · 4 commits since v1.54.6". **Review a PR or branch** gets the branch picker (remote branches of the chosen repo) instead of a text box; typing a name still works.

## How

### Main process (`src/main/git/`)

Every command goes through the repo's runner, as everywhere else.

- `refs.ts`: one `git for-each-ref` over `refs/heads`, `refs/remotes` and `refs/tags` (name, object, peeled commit for annotated tags, upstream, ahead/behind via `%(upstream:track)`, date, tagger or committer). Worktree branches from `git worktree list --porcelain`, matched to tickets by path.
- `log.ts`: `git log --topo-order --format=<sha, parents, author, email, date, subject, refs> -z` with `--skip`/`-n` for pages, scoped to `--all`, `HEAD` or one ref. Big repos (PerchPeek's api) are the test: a page should come back in under 300 ms.
- `describe.ts`: since and first-in for a commit, per family. Since = the highest-versioned tag of the family that's an ancestor (`git tag --merged <sha>` filtered and ordered in TypeScript, so a family's glob isn't needed); first-in = the lowest of `git tag --contains <sha>`. Counts with `git rev-list --count`. Cached per tag-set and sha.
- `checkout.ts`: status (`git status --porcelain=v2 --branch`), merge/rebase in progress (`.git/MERGE_HEAD`, `rebase-merge`, …), switch, track, new branch, stash and switch, fetch (`git fetch origin --prune --tags`, so tags removed on origin are kept), pull (`git merge --ff-only @{u}`).
- `tags.ts`: create (`git tag -a`), push one, delete local, the workflows a tag would start (YAML of `.github/workflows/*` read with `git show <sha>:<path>`, `on.push.tags` globs matched to the name), and the GitHub release through `gh release create <tag> --generate-notes --notes-start-tag <previous>`.
- A lock per repo, so a switch and a fetch never run at once.

### Shared (pure, tested)

- `src/shared/tags.ts`: `tagFamily(name)` → `{ family, version, prerelease }`, `compareVersions`, `previousTag(tags, name)`, `nextVersions(highest)` (patch, minor, major), `assignColours(existing, families)`.
- `src/shared/graph.ts`: lane layout over pages of commits (lanes kept across pages), so the renderer only draws.

### Database

One migration:
- `tag_families` (project_id, family, colour, chosen (by you or assigned), created_at)
- `repos.release_family` (null: the family with the most tags)

### API (`EregionApi`)

`gitRefs(repoId)`, `gitLog(repoId, { scope, ref, skip, limit })`, `gitCommit(repoId, sha)`, `gitTag(repoId, name)`, `gitCompare(repoId, from, to)`, `gitStatus(repoId)`, `gitSwitch(repoId, { branch | track | create, from?, stash? })`, `gitFetch(repoId)`, `gitPull(repoId)`, `tagCheck(repoId, sha, name)` (exists, order, workflows, on origin), `createTag(repoId, { sha, name, message, push, release })`, `deleteTag(repoId, name)`, `tagFamilies(projectId)`, `setFamilyColour(projectId, family, colour)`, `setReleaseFamily(repoId, family)`.

### Renderer

- `screens/git/GitScreen.tsx` (refs, graph, details), `screens/git/Compare.tsx`
- `components/git/Graph.tsx` (SVG lanes per row, virtualised), `components/git/RefChip.tsx` (one place for chip colours), `components/git/BranchPicker.tsx` (used by the header, refs and Reviews), `components/git/TagDialog.tsx`
- Diffs reuse `DiffView` with two new subjects, `commit:<repoId>:<sha>` and `compare:<repoId>:<from>..<to>`, read with `fileAt` from the repo (no worktree, so no go to definition there)

## Build order

Each step is one commit:

1. **Tag families:** `tags.ts`, the migration, colours assigned and kept, refs read. No screen yet.
2. **Git screen, read-only:** sidebar item, refs, graph, commit and tag details, Fetch, legend.
3. **Previous tag:** since and first-in on commits, tags' Previous, the ticket's Git tab, the review header.
4. **Compare:** the screen, PRs and tickets found in the range, the diff subjects.
5. **Switching:** status, the branch picker, switch, track, new branch, stash and switch, Pull, the warnings about what reads your checkout. Then the picker in Review a branch.
6. **Tagging:** the box, next versions, order check, push, the workflows it starts, delete local tag.
7. **GitHub release:** the release checkbox.

## Tests

- **Tag rules, as pure functions:** every row of the families table; version order (1.54.10 after 1.54.9, rc before its release); previous tag within a family only; next versions; colour assignment (first free colour, order of oldest tag, a choice kept, the ninth family hashed, the same family in two repos one colour).
- **Graph layout:** branches, merges, octopus merges, lanes kept across a page break, a branch tip on the second page.
- **Integration, temporary repos:**
  - refs: local, remote, annotated and lightweight tags, a branch in a worktree
  - since and first-in, across two families and a pre-release
  - switch, track, new branch from a tag; refused with changes, during a merge, for a worktree's branch; stash and switch leaves the stash named
  - fetch keeps a tag deleted on origin; pull refuses when diverged
  - create and push a tag to a bare "origin", push refused leaves it local, delete local tag refuses one on origin
  - the workflows a tag starts, from YAML at the commit
- **Faked `gh`:** PRs found from merge and squash subjects; the release command and its start tag.
- **Checked by hand:** the graph on PerchPeek's api (paging speed, lanes), switching in a WSL repo, and one tag pushed to a test repo before a work repo.

## Left out

- Merge, rebase, cherry-pick, push of branches, deleting or renaming branches: the terminal or your IDE does these.
- Choosing a ticket's base branch or tag: tickets still start from the repo's default branch.
- Moving a tag to another commit.
- Blame and file history.
- Lightweight tags: Eregion only makes annotated ones (it reads both).

## Done when

- The Git screen shows each repo's graph with branches and tags, the same family always in the same colour across the project's repos.
- Any commit says which tag it comes after and which first contains it; a tag compares with the one before it in its family.
- You can switch your checkout's branch from Eregion, and it never loses changes or switches a branch a ticket is using.
- You can tag a commit with the next version and push it, seeing what the push will start first.
- A ticket shows where its branch sits against its base and the last release.

## As built

- Step 1: `src/shared/tags.ts` (families, version order, previous and highest tag, next versions, colour assignment, the default release family), `src/main/git/tagFamilies.ts` (the `tag_families` table and `repos.release_family`), `src/main/git/refs.ts` (one `for-each-ref`, plus worktrees) and `getGitRefs`, `listTagFamilies`, `setTagFamilyColour`, `setReleaseFamily`. Family keys are stored as shown (`v…`), so a family's name and its key are the same. Families with no version (`latest`) get colours too. Tags made in the same second are ordered highest version first.

- Steps 2 to 7:
  - **Git screen** (`screens/git/GitScreen.tsx`): repo tabs, your checkout's branch and how it stands, Fetch, Pull (fast-forward only), Refresh; no side panel (a tag opens from its chip in the graph, and its family's colour and Use for "since" are in the tag's details); the graph in the middle, one branch at a time from the Show dropdown (`components/git/BranchSelect.tsx`; the current branch unless you pick another, remembered per repo in local storage), 200 commits a page, more as you scroll; the selected commit or tag on the right. Show diff, or a file, opens the plan 1 viewer in place of the graph. It re-reads the repo on window focus and on a `git-changed` event. The All branches and Local branches views, the left-hand branch lists and then the tags panel were taken out after trying them: the graph shows one branch, and its tags are on its commits.
  - **Graph** (`components/git/Graph.tsx`, `shared/graph.ts`): lanes laid out in TypeScript and drawn as an SVG per row, each lane in a crew colour; lanes carry over page breaks. Not virtualised: thousands of rows are fine, tens of thousands aren't loaded unless you scroll that far. Arrow keys (and j/k) move the selection.
  - A remote branch at the same commit as its local one isn't drawn twice.
  - **Since and first in** come from `git tag --merged` and `--contains`, releases preferred over pre-releases. A commit's details list every tag on it, whatever the family (Tagged 1.54.55, or Tags 1.54.55 p1.54.55), each opening its tag; the since and first-in line is the release family's only, and only when that family hasn't tagged the commit. Other families' lines (the planned More tags) were dropped. On a repo with thousands of tags `--contains` can take a second or two.
  - **Compare** (`screens/git/Compare.tsx`): From and To are text boxes offering every tag and branch. PR titles come from one GitHub GraphQL call through gh (up to 100 PRs); PRs Eregion opened link to their ticket; ticket keys are only shown for tickets the project has. Commits and Files are tabs. The diff is three-dot (from where `to` left `from`), as on tickets.
  - **Diffs without a worktree**: subjects `commit:<repo>:<sha>` and `compare:<repo>:<from>..<to>`, read from your checkout's object store with `head` set on the diff target, so the checkout isn't touched. Go to file, Search symbols and All files are hidden there (`DiffView navigation={false}`) and the language server refuses them.
  - **Branch picker** (`components/git/BranchPicker.tsx`): the readers are shown when the agents' files (`.claude/skills`, `.mcp.json`, `.cursor/rules`, `.cursor/mcp.json`) exist in the checkout, and when the project's setup uses `{{repo.main_path}}` (naming live environments). Recent branches are kept in settings (`git.recent.<repoId>`), five per repo.
  - **Tagging** (`components/git/TagDialog.tsx`): the name is checked as you type (250 ms after you stop). The workflows a tag push starts are read from `.github/workflows` at the commit by a small reader for the `on:` block (`shared/workflows.ts`: block and flow YAML, GitHub's filter patterns with `!`, `tags-ignore`, and a bare `on: push` running for every tag). A tag that's only here can be pushed from its details.
  - **GitHub release**: `gh release create <tag> --verify-tag --generate-notes --notes-start-tag <previous release>`; a failed release leaves the pushed tag and shows gh's message.
  - **Ticket › Git** (`screens/ticket/GitTab.tsx`): one section per repo the ticket changes; base commits and the branch point are dimmed and labelled, Eregion's commits show their stage; clicking a commit opens its diff below.
  - **Review header**: "· N commits since v1.54.6" after "into main", from the review's head commit.
  - **Review a branch** offers origin's branches of the chosen repo as you type.
  - **Tags view** (`screens/git/TagsView.tsx`) and **deleting** (`components/git/DeleteTags.tsx`, `deleteTags` in `main/git/tagging.ts`): which tags GitHub has comes from `git ls-remote --tags --refs origin`, asked when the view or the box opens. Deleting on GitHub is `git push origin --delete refs/tags/…`, 100 at a time, before `git tag -d`; a tag is only deleted here once GitHub no longer has it. Family colours stay with the project after its tags are deleted.
  - Every switch, fetch, pull and tag action takes a per-repo lock and emits `git-changed`.
  - When GitHub can't be asked (no GitHub repo set, or gh fails), a PR's title comes from its commit: the squash subject, or "Merged from <branch>".
  - Tag chips and graph lanes use `--tag-<colour>-text` (theme.css): the crew accent in light, the lighter head colour in dark, where the accent was too dim to read.
  - Under 1100 px wide the details panel moves under the graph, and the graph drops its author, sha and date columns, in that order, before the subject gets squeezed.
  - Checked by hand in the web preview on a demo repo (two families, a pre-release, a merged PR, a ticket branch): the graph, details, a tag's Previous and Compare with its diff, tagging v1.55.0 and pushing it to the demo's origin (with the deploy workflow named), a refused switch then Stash and switch, the ticket's Git tab, dark mode and a narrow window. Not yet tried in Electron, inside WSL, or on a large repo.

## Open questions

- Should Recent branches be per repo on this machine only (local storage), or kept in the database? The plan says database, so it survives a reinstall.
- A family's colour is per project. If two projects share a repo, they may colour it differently. Fine?
- Should the release family's newest tag show on the Board (e.g. "main: 5 commits since v1.54.7")? Left out for now.

## Screen specs: draft

> **Git** (sidebar, per project, between Reviews and Crew). One repo at a time, as tabs. Header: your checkout's branch (opens the branch picker), how it stands against origin ("Up to date with origin", "N behind origin", "N ahead, N behind origin"), Fetch, Pull (only when behind and not ahead; fast-forward only), and "N changed files" when your checkout has changes. Left: one branch's graph, newest first, 200 commits at a time; a Show dropdown above it picks the branch (Current, Local, Remote, searchable), remembered per repo. Right: the selected commit, or the tag whose chip you clicked, with its family's colour and Use for "since".
>
> **Tag family** (rule): a tag's name with its version (the longest run of numbers joined by dots; on a tie, the first) taken out, and any `-…` or `+…` straight after the version. Tags with no numbers are each their own family. Shown as the name with `…` for the version (`v…`).
>
> **Tag chip colour** (rule): the family's colour, one of the eight crew colours, the same in every repo of the project. A new family takes the first colour no family in the project has (oldest tag first); after eight, one from a hash of its name. You can change it from the legend. Pre-releases are outlined.
>
> **Ref chips:** your checked-out branch filled; other local branches neutral; remote branches neutral and outlined; tags in their family's colour. A commit on a ticket's branch, or whose subject starts with a ticket key, shows the key.
>
> **Since / first in** (rule): "Since <tag>" is the highest-versioned tag of the repo's release family that the commit comes after; "first in <tag>" the lowest-versioned that contains it; "Not in a <family> tag yet" when none does. The release family is the one with the most tags unless you pick another. "N commits since" counts commits after that tag up to the commit or branch.
>
> **Previous tag** (rule): the highest-versioned tag in the same family below this one. Pre-releases sort before their version. A release skips pre-releases (v1.55.0 → v1.54.7); a pre-release doesn't (v1.55.0-rc.2 → v1.55.0-rc.1).
>
> **Branch picker:** search, Recent (last five), Local, Remote. Remote branches with no local one are made into tracking branches. A ticket worktree's branch can't be picked ("Checked out in <KEY>'s worktree"). Refusals: changed files (with Stash and switch), a merge or rebase in progress, or git's own message. Warns when agents' skills, MCP servers and rules, or a running environment's `{{repo.main_path}}`, read from the checkout.
>
> **Tags** (a view of the Git screen beside History): each family with its colour, count, Use for "since", Change colour and Delete family…; its tags newest first (25, Show all) with commit, subject, "only here" when GitHub doesn't have them, age, Compare (with the previous tag) and Delete.
>
> **Delete tags** (one, or a family): always from your checkout; Also delete on GitHub (off by default, shown when some are there) deletes them there first. A family needs its name typed to confirm. Says what stays: on GitHub until a fetch brings them back, or, when deleted there, other clones' copies and any GitHub release.
>
> **Tag this commit:** family, name (next patch, minor or major after the family's highest tag; must be new), optional message, previous in this family, an out-of-order warning, Push to GitHub with the workflows it starts and whether the commit is on GitHub yet, and Also create a GitHub release. A refused push leaves the tag local with git's message.
>
> **Compare <from> → <to>:** "N commits, N pull requests, N files changed, between <date> and <date>", then pull requests, tickets, commits and the diff.
>
> **Ticket › Git:** per changed repo, "Branched from <base> at <sha>, after <tag>. <base> has N commits since.", and the graph from the branch point, Eregion's commits named by their stage.
