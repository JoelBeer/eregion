# Plan 2: Reviewing other people's PRs

Status: built (steps 1 to 4), not yet committed. Builds on [plan 1](1-diff-viewer.md). Second of three:
1. [A better diff viewer](1-diff-viewer.md)
2. Reviewing other people's PRs (this plan)
3. [Following the code](3-code-navigation.md)

## Why

Eregion only knows about your own tickets. To review a colleague's PR you either read it on GitHub, or pull it down into PhpStorm. This plan lets you:

- point Eregion at a PR (or a plain branch) and get its own worktree and the plan 1 diff viewer
- read and write GitHub review comments inline, both ways
- submit your review to GitHub from Eregion

The same comment threads also show on your own tickets' PRs, so colleagues' comments on Eregion's PRs are visible where you review them.

## What you'll see

### Reviews screen

A new **Reviews** item in the sidebar, per project, between Board and Crew. It has three parts:

- **Waiting for your review.** Open PRs on this project's repos where your review was requested, each with its title, author, repo, age and size. Click Start review to open one.
- **Your reviews.** PRs you've opened in Eregion, each showing:
  - new comments since you last looked
  - "Updated: 3 new commits" when the author has pushed
  - viewed progress ("12 of 30 files")
  - the PR's state
- **Review a PR or branch.** Paste a PR link, or pick a repo and type a branch name.

### Review screen

Opening a review shows:
- **Header:** title, author, PR link, the base and head branches, and the review buttons.
- **Diff:** the plan 1 viewer (`DiffView` with `subject = review:<id>`), with comment threads drawn in.
- **Conversation panel,** on the right and collapsible:
  - the PR description
  - comments not tied to a line
  - review summaries ("Approved", "Changes requested" and their text)
  - a section called "On code that has since changed"

### Comment threads in the diff

- Each GitHub thread shows under the line it's on: author, time and the comment as Markdown, with replies under it.
- Each thread has Reply and Resolve (or Unresolve). Resolved threads are folded to one line, and open with a click.
- To write a comment, hover a line and click the + in the margin. Select several lines first to comment on a range.
- What you write is a **draft**, marked "Draft, only you can see this", until you submit the review. Drafts can be edited or deleted.
- An outdated thread (its lines changed in a later push) moves out of the diff to the conversation panel's "On code that has since changed", with the code it was about (GitHub's diff hunk). A comment is never drawn against the wrong line.
- A comment on a whole file shows at the top of that file.

### Submitting

Submit review opens a box:
- a summary
- Comment, Approve or Request changes
- a count of your drafts: "Submitting 4 comments as Joel"

Nothing goes to GitHub until you press Submit there. Replies and Resolve post straight away, as they do on GitHub, but only after you click them.

### Keeping up to date

Eregion checks the PR when you open the review, when the window gets focus, and every 2 minutes while the review screen is open. Two things can change:
- **New comments** appear in place, marked new until you've seen them.
- **New commits** don't swap the code under you. A bar says "The author pushed 3 commits" with Pull latest. Pulling moves the worktree forward, and plan 1's viewed ticks clear only for files that changed.

### Starting the app for a review (optional, own step)

**Start environment** on a review sets it up with the project's recipe (setup steps and services), so you can run the branch. It takes a slot like a ticket does, and Stop environment frees it. This is a separate step at the end and can be dropped.

### When the PR closes

Once the PR is merged or closed, the review shows that state and offers Remove. Remove deletes the worktree and keeps a one-line record. It never happens without your click.

### Threads on your own tickets

A ticket's Diff tab shows its PR's threads the same way: read, reply, resolve. Your new comments there post as replies or single comments, not as a review.

**Later, not in this plan:** a "Send to agent" button on a colleague's comment, which adds it to the fix loop like a review issue.

## How

### Data

New table `reviews` (a new migration):

| Column | |
|---|---|
| `id`, `project_id`, `repo_id` | |
| `kind` | `pr` or `branch` |
| `pr_number`, `pr_url`, `title`, `author` | |
| `base_ref` | |
| `head_ref` | the branch name, for display |
| `head_sha` | what the worktree is on |
| `remote_head_sha` | the latest seen on GitHub |
| `state` | `open`, `merged`, `closed` or `removed` |
| `last_seen_at` | for new-comment counts |
| `slot` | null unless the environment is up |
| `created_at` | |

Viewed state uses plan 1's `diff_views` with `subject = review:<id>`.

Drafts are not stored in Eregion. GitHub keeps one **pending review** per person per PR, so drafts live there. They survive a restart and show on github.com as your pending review too. There's one copy and nothing to sync.

### Choosing the repo

A PR link gives `owner/name`, matched against `Repo.githubRepo` in the current project. If no repo matches, the screen says "This PR's repo isn't in <project>" and names the project that has it, if any.

### The worktree

- Path: `~/.eregion/<project>/reviews/<repo>-pr-<number>`, or `<repo>-<branch-slug>` for a branch.
- It's added through a new `Workspaces.createReviewWorktree`, using the same repo lock, runner and root as tickets.
- For a PR, fetch the pull ref and check it out **detached**:

  ```
  git fetch origin +refs/pull/<n>/head:refs/eregion/reviews/<n>
  git worktree add --detach <path> refs/eregion/reviews/<n>
  ```

  This works for PRs from forks, creates no local branch that could clash with yours, and leaves nothing to push by accident.
- For a branch, fetch `origin/<branch>` and check it out detached the same way.
- Pull latest fetches again and runs `git checkout --detach <new sha>` in the worktree.
- The diff base is `origin/<base_ref>`, fetched first, and compared three-dot. That matches what GitHub shows.

### GitHub

New module `src/main/integrations/githubReviews.ts`. Everything runs through `gh api graphql` in the repo's runner, with the project's GitHub account (`RunnerFor` with the project), as the rest of GitHub does today.

- **List PRs waiting for you:**

  ```
  gh search prs --review-requested=@me --state=open --json number,title,url,repository,author,updatedAt,additions,deletions
  ```

  filtered to the project's repos.
- **Read a PR** with one GraphQL query:
  - head and base refs and shas, state, body
  - `reviewThreads`: `id`, `isResolved`, `isOutdated`, `path`, `line`, `startLine`, `diffSide`, `subjectType`, and comments with `diffHunk`, author, body, `createdAt`, `url` and whether it's pending
  - `comments` (the conversation) and `reviews` (summaries)
  - Paged, so long PRs aren't cut off.
- **Write:**

  | Action | Mutation |
  |---|---|
  | First draft | `addPullRequestReview` (creates the pending review), then `addPullRequestReviewThread` |
  | More drafts | `addPullRequestReviewThread` on the same pending review |
  | Edit or delete a draft | `updatePullRequestReviewComment` or `deletePullRequestReviewComment` |
  | Reply | `addPullRequestReviewThreadReply` |
  | Resolve | `resolveReviewThread` or `unresolveReviewThread` |
  | Submit | `submitPullRequestReview` with `COMMENT`, `APPROVE` or `REQUEST_CHANGES` |

- **Polling:** a `ReviewWatcher` in main, started when a review or ticket Diff tab opens (a new `watchReview` / `unwatchReview` API pair) and stopped when it closes. It sends a new `review-changed` event. The 2-minute pace and the focus check come from the renderer.

### Drawing threads in Monaco

- Threads are **view zones** (blocks between lines) on the modified editor, with each zone's DOM node rendered by React through a portal.
- The + is a glyph-margin decoration. Selecting lines and clicking it makes a range comment.
- Line mapping:
  - `diffSide: RIGHT` → the modified line.
  - `LEFT` → the original line. In side by side it goes on the original editor. Inline, the removed lines are themselves drawn as zones, so a LEFT thread is placed after the nearest modified line and labelled "On removed line 42".
- This mapping is the riskiest part of the plan. It gets its own pure function in `src/shared` and thorough tests.

### API and screens

- New routes `#/projects/<id>/reviews` and `#/projects/<id>/reviews/<reviewId>`.
- New sidebar entry.
- New API methods: `listReviewRequests`, `listReviews`, `startReview`, `getReview`, `getReviewDiff`, `pullReview`, `removeReview`, the thread actions above, and `submitReview`.
- Ticket Diff tab: when the ticket has PRs (`pull_requests`), it loads their threads too.

### Spec

Screen specs entries are needed before building:
- the Reviews screen and the Review screen
- the tags "Draft", "New", "Outdated" and "Updated"
- the copy for the submit box

Same offer as plan 1: I draft them, or I edit the design doc.

## Build order

Each step is one commit, and is useful on its own:

1. Reviews table, worktree from a PR link or branch, the Reviews and Review screens with the plan 1 diff. Read-only, no comments yet.
2. Reading threads and the conversation panel. This step also shows threads on ticket PRs.
3. Drafts, replies, resolve and submit.
4. Polling, new-comment marks, Pull latest, and closing.
5. (Optional) Start environment for a review.

## Tests

- Fake `gh`, as the existing GitHub tests do:
  - parsing the PR query, including paging and outdated or file-level threads
  - the exact mutations sent for each action
  - the search results filtered to the project's repos
- Thread line mapping: RIGHT and LEFT, ranges, inline and side by side, threads on lines hidden in folds (the fold must open, or the thread shows in a "comments in hidden lines" note).
- Integration, with temporary git repos: a bare "origin" with a `refs/pull/7/head` ref made by hand, a fork-like head, then:
  - `startReview` creates the detached worktree
  - Pull latest moves it forward
  - Remove cleans it up
  - your own branches are never touched
- Checked by hand against a real PR on a test repo before step 3 ships: post a draft, see it on github.com as pending, submit, reply, resolve.

## Left out

- Send to agent from a comment (noted above as later).
- Suggested changes (```` ```suggestion ```` blocks): shown as plain Markdown for now.
- Reactions, editing other people's comments, and requesting reviewers.
- GitLab: the project also supports GitLab, but this plan is GitHub only. Reviews on a GitLab repo say so.

## Done when

- You can paste a colleague's PR link, read it in the plan 1 viewer from a detached worktree, see every open thread on the right line, and leave drafts.
- You can submit an Approve or Request changes review that shows correctly on GitHub.
- New pushes and new comments show up within about 2 minutes, or straight away when you focus the window.
- A ticket's Diff tab shows the threads on its PRs.
- `npm test`, `npm run typecheck` and `npm run build` pass.

## As built

Steps 1 to 4 are built. Step 5 (Start environment for a review) isn't: it was optional, and can follow on its own.

Differences from the plan above:

- **Polling is in the renderer, not a `ReviewWatcher` in main.** The Reviews screen, a review and a ticket's Diff tab check GitHub when they open, every 2 minutes, and when the window gets focus. It's simpler, needs no event stream, and works the same in the web preview. A `reviews-changed` event refreshes the lists after a review starts, pulls or is removed.
- **Comments go only on lines in the PR's diff.** GitHub only takes line comments on lines in its diff hunks, so the + shows only on those lines (`hunkLines`).
- **Comments on lines are only possible when the diff is of the PR's latest commit.** If the worktree is behind (not pulled) or ahead (unpushed), line numbers may not match GitHub's. In that case the threads are listed above the code, not drawn on lines, and new line comments are off until the commits match. File comments still work.
- **New comments go on the new side only.** Existing threads on removed lines are drawn under the removed line, marked "On removed line N". The one exception is a deleted file, shown whole, where comments go on the old side.
- **Thread content sits in an overlay widget over a view zone.** Monaco draws its text layer above view zones, so nothing inside a zone can be clicked; VS Code's own zone widgets work the same way. Overlays whose zone has scrolled away are hidden. A thread on a removed line is ordered after Monaco's block of removed lines; one on a new line is ordered before it.
- **Replies** join your pending review as drafts when you have one ("Add reply to review"). Otherwise they're posted straight away ("Reply").
- **Your own PR:** Approve and Request changes are greyed out, since GitHub refuses them.
- **The Reviews list** shows a draft PR as Draft, but not its +/− (`gh search prs` doesn't return them). It doesn't show viewed progress per review, which would need each review's diff.
- **Narrow windows:** under 1280 px wide, the conversation panel starts hidden.

How it was checked:
- Unit tests: hunk lines, thread placement, link parsing, new-comment rules; the GitHub module against a fake `gh` (paging, pending reviews, the exact mutation inputs, error messages).
- An integration test with temporary repos and a hand-made `refs/pull/7/head`:
  - start a review
  - detached worktree, with no branch created in your checkout
  - diff and file contents
  - a new push, then new comments
  - Pull latest
  - a branch review
  - Remove, which deletes the worktree and its ref
- GitHub's live API, read-only:
  - the three queries, run against cli/cli#9000
  - every mutation, sent with made-up IDs, which passes GitHub's schema check and fails only with "not found"
- The web preview:
  - a real review of JoelBeer/eregion#2 fetched from GitHub, with its real description
  - with thread data stubbed in the page: threads drawn on their lines, the + and the comment box, replying, resolving and submitting, each calling the API with the right arguments; no console errors

**Not yet done against GitHub:** posting a draft, submitting, replying and resolving. The first real use should be on a test PR.

## Screen specs: draft

> **Reviews** (sidebar, per project). Three panels.
> - **Waiting for your review:** open PRs on the project's GitHub repos where your review is requested. Each shows the repo, number, title, author, when it was last updated, and Draft for a draft PR, with Start review (or Open review when one is open).
> - **Your reviews:** each review, with:
>   - Merged or Closed
>   - "Updated: N new commits" when the author has pushed since the worktree was last fetched ("Updated" when the count isn't known yet)
>   - "N new comments": comments by other people since you last opened the review
> - **Review a PR or branch:** a PR link, or a repo and branch name. A link to a repo that isn't in the project says so, and names the project that has it.
>
> Each review is fetched into ~/.eregion/<project>/reviews/<repo>-pr-<n> (or <repo>-<branch>), detached, from GitHub's pull ref, so it works for forks. None of your branches change.
>
> **Review screen.** The title, author, "<author> wants to merge <head> into <base>", Open on GitHub, Show/Hide conversation and Remove ("Delete this review's worktree? The PR isn't touched."). When the author has pushed, an amber bar says "The author pushed N commits since you opened this. The code here is still what you started reviewing." with Pull latest. A merged or closed PR says so and suggests removing the review. The diff is the Diff tab's (Screen specs: Diff tab).
>
> **Threads in a diff** (a review's PR, or a ticket's PRs in its Diff tab):
> - Each thread sits under its line, or under a removed line ("On removed line N"). A resolved thread folds to "Resolved · N comments · <author>".
> - Comments show:
>   - **Draft, only you can see this:** your pending review's comments, with Edit and Delete
>   - **New:** by someone else, since you last opened this diff
> - Threads on the whole file, and threads on lines this diff doesn't show, are listed above the code.
> - When the diff isn't of the PR's latest commit: "This diff isn't of the PR's latest commit, so comments are listed here rather than on their lines, and new ones are off until it is."
> - To comment, point at a line in the PR's diff and click the + in the margin; select several lines first to comment on all of them. Comment on file comments on the whole file. Both become drafts in your pending review ("A draft only you can see until you submit your review").
> - Reply adds to your pending review when you have one ("Add reply to review"); otherwise it's posted straight away.
>
> **Conversation panel**, beside the diff:
> - **Submit review**, with the number of drafts. It opens a box with a summary, Comment, Approve or Request changes (only Comment on your own PR), and "Submitting N comments as <you>. Everyone on the PR will see it."
> - The description (reviews only), submitted reviews (Approved, Changes requested, Commented with a summary), the PR's comments, and a box to comment on the PR ("Posted on GitHub straight away").
> - **On code that has since changed:** outdated threads, each with the last lines of the code it was written on.
>
> GitHub is checked when the screen opens, every 2 minutes while it's open, and when the window gets focus.
