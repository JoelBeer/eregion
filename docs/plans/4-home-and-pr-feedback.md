# Plan 4: Home, PR feedback and merge conflicts

Status: built, not yet committed. Builds on [plan 2](2-pr-reviews.md) (PR threads in diffs) and [plan 1](1-diff-viewer.md).

## Why

Eregion runs the work, but what's waiting on you is spread across every project's board, every PR on GitHub, and your own memory:
- which tickets need an answer or a check
- who reviewed which PR and what's still open on it
- which PRs can't merge

Merge conflicts in particular are fixed by hand today: "update from base" gives up on a conflict, and nothing in Eregion asks GitHub whether a PR merges cleanly.

This plan adds four things:
1. **Home:** one screen across all projects listing everything waiting on you, each row linking to the right card and, for PR comments, to the comments themselves.
2. **Send back with PR comments:** pick some or all of a PR's open comments and send the ticket back to Build to act on them.
3. **Merge conflicts:** detected from GitHub, shown on the card and on Home, and resolved by sending the ticket back to Build.
4. **Resolve:** close a comment without acting on it, from Home or from the diff.

## What you'll see

### Home

Home becomes the first screen (`#/home`, and the first item in the sidebar). It covers every project, not just the current one.

For each project with anything waiting, the project's name heads a table, one row per thing. Each row shows:
- what it is, in words ("Max requested changes on api #42")
- the ticket key and title, linking to its board card
- how long ago
- its own actions

Projects with nothing waiting are listed at the end as "Nothing waiting". When nothing waits anywhere, Home says so.

**Rows, and when each goes away:**

| Row | Example | Goes away when |
|---|---|---|
| Ticket needs you | "PP-12 is waiting for your answers to 2 questions" (also: approval of the plan or a stage, a manual review, ready for review, stopped) | The ticket moves on |
| Review with comments | "Max requested changes on api #42 · 3 of 4 comments open" | Every thread from that review is resolved (on GitHub or here) or actioned (sent to Build and the fix pushed) |
| Review without comments | "Max approved api #42" | You open it, or dismiss it |
| PR comment | "Kim commented on api #42" (the PR's conversation, not a line) | You mark it resolved here (GitHub can't resolve these) |
| Merge conflicts | "api #42 has merge conflicts with main" | GitHub says the PR merges cleanly again |
| Review requested | "Sam asked you to review api #57" (from the Reviews screen) | You submit a review, or the PR closes |

**Clicking a row** opens the right place:
- a ticket row opens its card
- a review or comment row opens the ticket's Diff tab with the PR conversation shown, the first open comment's file open and the diff scrolled to that thread
- a conflict row opens the card at its Resolve merge conflicts button
- a review request opens the Review screen

**Actions on a row:**
- review and comment rows: **Resolve all**, and **Send to Build** (opens the comment picker below, with that review's comments ticked)
- conflict rows: **Resolve conflicts**
- approvals: **Dismiss**

Home checks GitHub when it opens, every 2 minutes while it's open, and when the window gets focus.

### Send back with PR comments

On a ticket in Review, Pull requests or Watch CI with open PR comments, **Send back with PR comments** opens a picker:
- every unresolved thread and PR conversation comment, grouped by PR and file, newest first
- each shows its author, the comment, and the code it was written on
- **Select all**, or tick some
- a box for your own note on top (optional)

**Send to Build** sends the ticket back to Build. Build is told:
- your note
- each chosen comment, with its file, line, the code it's about and the whole thread
- to address each one, or explain in build notes why not

From there the ticket comes back through the stages as any send-back does, and the PR stage pushes to the same PRs.

Once the fix is pushed:
- each comment Build addressed counts as **actioned**, and drops off Home
- Eregion replies on its thread "Addressed in <short sha>", with a link to the commit; Build's reason goes in the reply if it didn't change anything
- Eregion doesn't resolve the thread itself: that's for whoever commented

### Resolve, without actioning

Each thread in the diff and in the picker has **Resolve** (from plan 2), which resolves it on GitHub. A PR conversation comment has **Resolve** too, which marks it resolved in Eregion only, since GitHub has no such thing for them. It says so in its tooltip.

### Merge conflicts

**Detecting:** Eregion asks GitHub for each open PR's merge state (`mergeable`: clean, conflicting or not worked out yet):
- when a ticket's card is opened
- on each Watch CI check
- when Home refreshes

**Showing:**
- a **Merge conflicts** tag on the board card
- a row on Home
- an amber banner on the ticket: "api #42 has merge conflicts with main", with **Resolve merge conflicts**

**Resolving:**
1. Eregion fetches the base branch and starts the merge in the ticket's worktree (`git merge --no-commit origin/<base>`), leaving the conflicted files marked.
2. It sends the ticket back to Build with the list of conflicted files, the plan and the spec. Build resolves every conflict keeping both sides' intent, and runs the checks.
3. Eregion commits the merge ("Merge <base> into <branch>") and pushes as usual. The PR updates on its own, and the tag goes once GitHub says it's clean.

It merges and never rebases, so nobody's comments on the PR lose their place and nothing is force-pushed. If the merge would conflict in a worktree with uncommitted changes, it stops and says so instead.

## How

### Data (one migration)

- `pull_requests.mergeable`: `clean`, `conflicting` or `unknown`, from GitHub, and `mergeable_checked_at`.
- `pr_feedback`: one row per comment sent to Build:

  | Column | |
  |---|---|
  | `ticket_id`, `repo_id` | |
  | `thread_id` or `comment_id` | |
  | `sent_at` | |
  | `loop` | the send-back's loop |
  | `addressed_sha` | set when the fix is pushed |
  | `outcome` | `addressed` or `explained` |
  | `reply_url` | |

- `inbox_marks`: what you've cleared that GitHub doesn't track: a dismissed approval, a resolved conversation comment, an opened review. Keyed by `kind:id` (`review:<id>`, `comment:<id>`), with when.

### Main process

- **GitHub:**
  - `viewPr` adds `mergeable,mergeStateStatus` to its `gh pr view` fields. GitHub works it out lazily, so `UNKNOWN` is kept as unknown and asked again on the next check.
  - The review threads query (plan 2) adds each comment's `pullRequestReview { id }`, so threads can be grouped by the review that started them.
  - A reply mutation for "Addressed in …" (already there: `addPullRequestReviewThreadReply`), and `addComment` for conversation comments.
- **`src/main/inbox.ts`**, `getInbox()`: for every project, its tickets' states (from the cards' existing rules), the GitHub conversation of each open PR, review requests (`listReviewRequests`) and merge states. Every PR in parallel, each cached for 60 seconds, so Home opening doesn't ask GitHub twice for the same PR. A PR that couldn't be read gives its row "Couldn't check GitHub: …" instead of disappearing.
- **Engine:**
  - `sendBackWithComments(ticketId, items, note)` builds the Build note from the chosen comments (as a `## PR comments to address` section, each with an id) and records them in `pr_feedback`. Build notes gain a `## PR comments` section saying, per id, "addressed" or "not changed, because…", which the output check reads like fixes.json.
  - After the PR stage pushes, the recorded comments get their sha and reply.
- **Merge conflicts:** `resolveConflicts(ticketId)` checks the worktree is clean, fetches, runs `git merge --no-commit`, lists the conflicted files (`git diff --name-only --diff-filter=U`), then sends back with a conflict note. Build's output check makes sure no conflict markers or unmerged paths remain before Eregion commits. `updateFromBase` keeps refusing on a conflict, but its error now offers Resolve merge conflicts.
- **Watch CI** saves the merge state on every check, and logs when a PR becomes conflicting.

### API

- `getInbox`
- `dismissInboxItem(key)`
- `resolvePrComment(subject, repo, commentId)` (local)
- `listPrComments(ticketId)`, for the picker
- `sendBackWithComments(ticketId, items, note)`
- `resolveConflicts(ticketId)`
- `refreshPrs(ticketId)`, run when a card opens

Event: `inbox-changed`.

### Renderer

- **`screens/Home.tsx`:** project sections with tables; rows with their actions.
- **Routing:** a route for `#/home`; the sidebar's first item; the app opens on Home.
- **Deep link:** `#/projects/<id>/tickets/<id>/diff?thread=<threadId>` opens the Diff tab with the PR conversation shown and the thread's file open, scrolled so the thread is at the top. `DiffView` already takes `openFile`; it gains `openThread`.
- **Picker:** `CommentPicker` (ticket screen), used by Send back with PR comments and by Home's Send to Build.
- **Board card:** the Merge conflicts tag. **Ticket screen:** the conflict banner and button.

### Spec

Screen specs entries are needed for:
- Home and its rows
- the "Merge conflicts" tag (rule: GitHub reports the PR as conflicting)
- "N of M comments open"
- the picker
- the conflict banner

As before, I'll draft them in this file for you to paste.

## Build order

Each step is one commit:

1. **Merge state:** read from GitHub, stored, tagged on the card, with the banner. No resolving yet.
2. **Resolve merge conflicts:** start the merge, send back to Build, check for markers, commit and push.
3. **The comment picker:** Send back with PR comments, Build's PR comments section, the record, and the "Addressed in" replies once pushed.
4. **Resolve:** for conversation comments (local), plus GitHub threads (already there), shown in the picker and in the diff.
5. **Home:** inbox, rows, actions, deep links to threads, and the sidebar and route.

## Tests

- **Merge state:** parsing `mergeable`/`mergeStateStatus`, unknown kept as unknown, the tag rule, Watch CI saving it.
- **Conflicts** (integration, temporary repos):
  - a ticket branch and a base that both change the same line
  - `resolveConflicts` leaves the merge started with the file listed
  - a fake Build resolves it, and Eregion's commit is a merge commit with both parents
  - markers left in a file fail the output check
  - a dirty worktree refuses
- **Picker and send-back:** the note's contents (file, line, hunk, thread), the record, the build notes section check, replies sent once with the pushed sha (fake `gh`).
- **Inbox rules, as pure functions over fixtures:**
  - a review stays while any of its threads is unresolved and not actioned
  - an approval goes when opened or dismissed
  - conversation comments go when resolved locally
  - ticket rows follow ticket state
  - a GitHub error keeps the row with its error
  - grouping by project, with empty projects last
- **Checked by hand:** in the web preview with stubbed GitHub data, then one real conflict on a test repo before it's used on a work repo.

## Left out

- Notifications outside the app (desktop or email): Home is the place to look.
- GitLab merge requests: GitHub only, as plan 2.
- Rebasing to resolve conflicts.
- Acting on comments on other people's PRs: those are yours to answer in the Review screen, so Home shows them as review requests only.

## Done when

- Home lists, across projects:
  - tickets waiting on you
  - reviews with open comments
  - PR comments
  - conflicts
  - review requests
- Each row goes away by its rule, and clicking a comment row lands on that thread in the diff.
- From a card in Review or Watch CI, you can send back with some or all PR comments. Build addresses them, the fix is pushed to the same PR, and each comment gets its "Addressed in" reply.
- A PR with conflicts shows it on the card and on Home, and Resolve merge conflicts gets it merging cleanly again without a force-push.
- `npm test`, `npm run typecheck` and `npm run build` pass.

## As built

All five steps are built. Differences from the plan above:

- **Only inline review comments are tracked (changed after review).** Comments on a PR's conversation, outside any review, are ignored: they aren't rows on Home, aren't in the picker, and get no Resolve in Eregion. They're still shown, read-only, in the conversation panel. So the "PR comment" row and Eregion's own "Resolved" mark from the plan are gone; reviews and their threads, approvals included, work as planned.

- **The merge commit uses Build's usual commit subject.** It isn't "Merge <base> into <branch>", so repos that lint commit messages accept it. It's still a real two-parent merge.
- **Send back with PR comments and Resolve merge conflicts work where sending back already works:** from Pull requests, from Watch CI, and from a stage waiting for your check or approval. Elsewhere the button is greyed out, with a tooltip saying so.
- **"Addressed in" replies go out when the card is opened or Home refreshes,** once the PR's head has moved past the commit the comments were sent at and the ticket is back in Watch CI or done. Not on Watch CI's own timer.
- **Watch CI stores the merge state on every check,** since it's part of the PR query it already makes. The log line "has merge conflicts" is written when a card is opened or Home refreshes.
- **`resolvePrComment` takes just the comment's id.**
- **Home's ticket rows open the card's Conversation tab.** Review and comment rows open the Diff tab at the thread (`…/diff/<thread id>`).
- **Every submitted review now comes back from GitHub,** including ones that only left line comments, so Home can count them. The conversation panel still shows only the reviews with something to say.

How it was checked:
- **Integration, through the whole pipeline with real git:**
  - A ticket reaches Watch CI with a PR, then main gets a conflicting change. The card's tag, the PR's merge state and Home's row all show it.
  - Resolve merge conflicts merges main in, and Build's first attempt (conflict markers left in) is refused by the output check. The second attempt is committed as a two-parent merge and pushed to the same branch, with main as an ancestor and nothing rebased.
  - Once clean, the tag goes and resolving again is refused.
- **Integration for comments:**
  - Home lists Kim's conversation comment and Max's review with "1 of 1 comment open".
  - Both are sent to Build, which addresses one and explains the other in its notes.
  - After the push, Eregion replies "Addressed in [sha]" on the thread and "Not changed: …" on the comment, exactly once, and both rows leave Home.
  - Resolving a conversation comment in Eregion, and the thread on GitHub, clears the rows.
- **Unit:** row rules (what stays, what clears, your own reviews and comments left out), ticket states, ordering, the comment list, Build's note, and reading Build's answers.
- **Web preview:**
  - Home against the real backend.
  - With stubbed rows: every kind of row and its actions; a review row opening the diff at its thread with the conversation shown; the picker from Send to Build with that review's comments ticked, Select all, a note, and the call it makes; the conflict banner.

**Not yet done:**
- Posting to GitHub for real: replies, and resolving from Home.
- A conflict on a real repo.
- The Electron app.

## Screen specs: draft

> **Home** (first in the sidebar; where the app opens). For each project, its name and "N waiting" (or "Nothing waiting"), then one row per thing waiting on you, newest first, with ticket states at the top. Each row has: its kind, what it is in words (with a line of what was said), the ticket key (opens the card), how long ago, and its actions. Check now asks GitHub again; it also does every 2 minutes and when the window gets focus.
> - **Needs you:** "<KEY> is waiting for your answers to the plan's questions", "…for you to approve <stage>", "…for your check of <stage>", "<KEY>'s PRs are open as drafts…", "<KEY> stopped in <stage>: <reason>", "<KEY> is paused in <stage>". Goes when the ticket moves on.
> - **Review:** "<name> requested changes on / reviewed / approved <repo> #<n>: X of Y comments open". Stays while any thread that review started is neither resolved (here or on GitHub) nor addressed by Build. Actions: Resolve all, Send to Build. A review with no comments shows without the count until you open it or Dismiss it.
> - **Conflicts:** "<repo> #<n> has merge conflicts with <base>", while GitHub says so. Action: Resolve conflicts.
> - **Review request:** "<author> asked for your review of <repo> #<n>". Opens (or starts) the review.
> - A row that couldn't be checked shows "Couldn't check GitHub…" with why.
>
> **Merge conflicts tag** (board card): an open PR of the ticket that GitHub reports as conflicting with its base. **Ticket banner:** "<repo> #<n> has merge conflicts with <base>. Build can merge <base> in and resolve them; nothing is rebased or force-pushed.", with Resolve merge conflicts.
>
> **Send back to Build with PR comments** (from the ticket, or Send to Build on Home):
> - The ticket's open inline review comments (unresolved threads), by PR and file, newest first, each with its author, line, the code it was written on, its replies, and whether it's "Sent to Build, waiting for the fix". Comments on the PR's conversation aren't included.
> - Select all, a checkbox per group, Resolve on each, and an optional note.
> - "Send N to Build".
> - Once Build's fix is pushed, Eregion replies on each comment: "Addressed in <sha>", or "Not changed: <why>". The comments then show "Build addressed this in <sha>".
