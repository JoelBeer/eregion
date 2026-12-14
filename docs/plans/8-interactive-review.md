# Plan 8: Interactive review

Status: built (steps 1 to 6), not yet committed. Tried end to end with the scripted agent in tests and in the web preview; not yet on a real ticket with real agents, and not yet inside WSL. Builds on the diff viewer ([plan 1](1-diff-viewer.md)), reviews ([plan 2](2-pr-reviews.md)), send-back with PR comments ([plan 4](4-home-and-pr-feedback.md)), agent reviews (plan 5) and voice (dictation with Whisper, replies read aloud).

## Why

When a ticket's PR is ready, reviewing it means reading 20 files cold and reconstructing why each change is there from the plan, the spec and the build log. When something looks wrong:
- you write a PR comment and send the ticket back to Build, then wait for the whole loop before you can look at anything else
- or you stop reviewing, fix it by hand, and lose your place
- and the agent that wrote the code isn't there to ask "why did you do it this way?"

A colleague's PR is the same, without even a plan to go on.

This plan adds a **walkthrough**: an agent takes you through the change one stop at a time, out loud, saying what changed and why, with the reason taken from the spec, the plan and the build. You can interrupt, ask, and push back. When you agree a change, a sub-agent makes it in the background while the walkthrough carries on, and what it did is added to the end of the walkthrough for you to go through too.

1. **A guided tour** of the diff in a sensible reading order, not alphabetical.
2. **The reason for every change**, tied to a spec behaviour (S3), a plan step, a review fix or a CI failure, or saying plainly that it can't find one.
3. **Voice both ways:** the walkthrough is read aloud (text to voice) and you answer by speaking (voice to text), with captions and typing always there too.
4. **Pushback that turns into changes** made by a sub-agent in the background, one after another, without stopping the walkthrough.
5. **Those changes added to the end** of the walkthrough as new stops.
6. **Nothing is committed to the ticket branch or pushed until you're done:** the walkthrough is a stage before Pull requests. Sub-agents' changes wait for you to approve each one, and only when the walkthrough is finished and every change approved or rejected does Eregion commit them, push, and start watching CI. Later fixes (CI, PR comments) get a walkthrough of just those changes, under the same rule.
7. **Colleagues' PRs** too, where pushback becomes a draft comment in your GitHub review.

## What you'll see

### Where it fits in the pipeline

**Interactive review** is a stage in the default pipeline for new projects, and can be added to an existing pipeline from its template. It comes once the code is built and reviewed: after the Build and Review loop and Intelligent review, and before Pull requests:

`Plan (and spec) → Build ⇄ Review → Intelligent review → Interactive review → Pull requests → Watch CI`

- It never starts the build: by the time a ticket gets here, Build and Review have passed. The walkthrough is of finished, reviewed code.
- When a ticket reaches it, the guide starts preparing straight away, so the walkthrough is ready when you get to it. Home shows the ticket as "Ready for your walkthrough: 11 stops, about 9 minutes".
- **Intelligent review's notes shape the walkthrough** when that stage is in the pipeline: its Start here is where the walkthrough starts, Worth a second look becomes a stop's Worth knowing (and gets a stop of its own if the guide had grouped it away), and Safe to skim goes in the closing skimmed stop.
- The stage waits for you: the ticket doesn't go to Pull requests until you've finished the walkthrough and approved or rejected every change made in it. Only then are the approved changes committed on the ticket branch and the ticket moves on to Pull requests, which pushes, and then Watch CI.
- Changes made in the walkthrough don't go back through Review: you've reviewed and approved each one as its own stop.
- Existing projects' pipelines aren't changed: they get the stage only if you add it. A pipeline without the stage works as it does today (Watch CI commits and pushes its fixes straight away).

The pipeline editor allows at most one Interactive review stage. It must come after Build, Review and Intelligent review (where there is one), and before Pull requests: "Interactive review must come after Build and Review, so there's finished code to walk through" and "Interactive review must come before Pull requests, so nothing is pushed before you've walked through it".

### Only what's new, after the first time

A walkthrough covers the changes since the last one you finished. The first covers everything against the base; after that, only what changed since:

- **A send-back** (with PR comments, a merge conflict, or by hand) comes back through Build and Review to Interactive review as usual, and that walkthrough covers only the send-back's changes. Its reasons are the PR comments it addressed ("Ana's comment on ExportController line 40") or the conflict.
- **Watch CI's fixes** aren't committed or pushed straight away any more when the pipeline has an Interactive review stage. The fixer works on the scratch branch, like a sub-agent (below), so nothing lands on the ticket branch, and the fix waits for a short walkthrough of just that fix: the ticket shows "CI fix ready for your walkthrough: phpunit, 2 files" on its card and on Home. The reason given is the failure: the check, the failing test and the lines of its log that matter. Finishing the walkthrough with the fix approved commits it, pushes, and Watch CI carries on watching. Rejecting it throws it away and the ticket stops as CI needs you. Watch CI doesn't start another fix while one waits for you.

### Getting ready

The guide is the crew member set on the stage, by default the one on the ticket's Review stage. It reads the diff, the plan, the spec, the build notes, the review verdicts and Intelligent review's notes when there are any (and, for a fix, the CI log or the PR comments), and writes the walkthrough **in chunks**, so nothing is written long before you need it, and nothing is wasted when the review takes a turn:

1. **Up front:** the summary, the outline of every stop (its title and lines, so the stop list is complete and every change is known to be covered), and the full text of the stops for Intelligent review's **Start here** items (without reviewer notes, the first three stops). That's what you need to start, and the part of the review most worth hearing.
2. **Then, while you listen:** the rest, a stop or two at a time, in walkthrough order, staying at most two stops ahead of you. Each chunk is written knowing what's happened so far: the questions you asked, the changes you started, "skip the tests". So if change 1 is replacing code a later stop is about, that stop says so, instead of explaining code that's on its way out.
3. **When you jump** to a stop that isn't written yet, it's written next, with a short "Thinking…" spinner.

Its steps show live as for any stage ("Reading the diff", "Ordering the stops", "Writing the Start here stops"). It starts when the ticket enters the stage, so it's usually ready before you get to it.

When it's ready: "11 stops, about 9 minutes. Start" (the time is estimated from the outline until every stop is written).

### The walkthrough

The stage's view is the walkthrough: the diff, with a **walkthrough bar** above it:

`Stop 3 of 11 · Rate limit the export endpoint · ‹ › · ❚❚ · 🎙 Hands-free · Changes: 1 running, 1 done · Finish`

- **The diff follows the walkthrough.** Each stop is a file, or a group of related hunks across files ("The new job and where it's queued"). The diff opens there and the lines being talked about are highlighted, moving through the stop sentence by sentence as it's read.
- **Each stop is read aloud** and shown as captions in the side panel, the sentence being read in bold. A stop says:
  - **What changed**, in a sentence or two.
  - **Why:** the reason, with where it comes from: "Spec S3 says exports over 10,000 rows run in the background", "Plan step 2", "Review fix 4: the first pass didn't close the file". When the guide can't find a reason in any of them, it says so: "I can't find a reason for this in the plan or spec." It never makes one up.
  - **Worth knowing**, only when there is something: a risk, an assumption, an alternative Build chose not to take and why (from the build notes).
- **Sources are links.** Each "Spec S3" or "Plan step 2" in the captions opens that part of the spec or plan beside the diff.
- **The reading order** is the guide's: where the change starts (a route, a command, a job), then the core logic, then what it touches, then tests, then config and generated files. Generated files, lock files and snapshots are one closing stop, skimmed ("composer.lock: two packages updated for the new queue driver").
- **Moving around:** next and previous, pause, and the stop list (click the bar's title) to jump anywhere. Visited stops are ticked, and the diff's viewed marks are set for the files in a stop once you move past it.
- **You can leave** at any time (another screen, closing Eregion). The walkthrough stays where it was: "Resume walkthrough at stop 3 of 11".

### Talking back

At any moment you can speak or type. **Ctrl+Space** (hold to talk, as everywhere in Eregion) pauses the narration while you talk.

What you say is handled in one of two ways:

1. **Moving around**, handled at once without asking the guide: "next", "go on", "back", "previous", "repeat that", "say that again", "pause", "stop", "skip the tests", "go to stop 7", "go to the controller", "cancel that change", and on a change stop "approve" and "reject". A short fixed list, matched on what Whisper heard.
2. **Everything else goes to the guide:** questions ("why a job and not a command?", "what calls this?", "is this tested?"), pushback ("this should use the existing RateLimiter"), and asides. The guide answers out loud, looking at the code in a read-only copy (below), and may move the diff to show you something ("Here, in ExportController line 40"). When it's done, it asks "Shall I carry on?" and "yes" or "go on" returns to the walkthrough where it left off.

The guide defends a change once, with its reason, when it thinks you've missed something. If you still disagree, it's your call: it doesn't argue twice.

**Hands-free** (the bar's 🎙 switch, off by default) needs headphones: it's only offered once Settings › Voice › I use headphones is on, and otherwise says "Hands-free needs headphones: turn on I use headphones in Settings › Voice." With it on, the microphone stays open, Eregion notices when you start and stop speaking so you don't hold a key, and you can talk over the narration: it stops reading as soon as you start. Hands-free ends when you leave the walkthrough.

**Keys:** Space pauses and resumes, → and ← next and previous stop, Escape stops reading, Ctrl+Space talks. In the message box they type, as usual.

**Without voice:** with replies never read aloud, or dictation left to the system's own, the walkthrough still works: captions, next, and typing to the guide.

### Asking for a change

When you push back and the guide agrees, or you just ask ("rename this to exportRows", "add a test for an empty export"), the guide writes it up as a **change request**, and a sub-agent starts on it straight away. The guide only writes one once you've both landed on what to do (not while you're still thinking aloud), and says in one sentence what it's started:

> "I'll ask a sub-agent to use the existing RateLimiter in ExportController and remove the new ExportThrottle class, keeping S3's limit of 5 an hour. That's started; carrying on."

A card shows the same, with **Cancel**. If that isn't what you meant, "cancel that change" or Cancel stops the sub-agent and throws its work away (nothing was committed), and you carry on talking it through.

When a change goes against the spec (pushback can change your mind about what the ticket should do), the guide says which behaviour it changes, and the change request carries the new wording: "S3 becomes: exports over 5,000 rows run in the background". The spec is updated when the change is made, and the change is listed under the spec's own "Changed in walkthrough" heading.

### Changes while you keep going

A started change request goes to a **sub-agent** that works in the background while the walkthrough carries on. This isn't the Build stage running again: the ticket stays in Interactive review, and the sub-agent makes only the change you agreed, nothing else. It's the ticket's Build stage's crew member, since that's who wrote the code.
- **The walkthrough stays on the version it started with.** Sub-agents change the ticket's worktrees, but the diff you're walking through, and the copy the guide reads, are fixed at the commit the walkthrough started from. Nothing moves under you; what the sub-agents did only shows up as new stops at the end.
- **Nothing a sub-agent does is committed to the ticket branch** until you've approved it and finished the walkthrough. While the walkthrough is open, the ticket's worktrees are on a scratch branch (`eregion/walkthrough/PP-123`, local only, never pushed), so the ticket branch stays exactly where the walkthrough started. Sub-agents work there, so they have the ticket's environment (its dependencies, .env and services) to run the checks.
- Sub-agents work **one at a time**, in the order you agreed them. A second change waits for the first ("Queued").
- Each works like a Build pass on a send-back: it's given the request, what you and the guide said about it, the stop's code, the plan and the spec, and runs the repo's checks. Eregion checks its build notes, including the commit subject it will use later (`fix(PP-123): use the existing RateLimiter for exports` under a conventional commit setting), and saves the change as a checkpoint on the scratch branch, so each change can be shown, approved or rejected on its own.
- The bar shows each change's state: Queued, Running (with its current step), Checking, Ready for you, Approved, Rejected, Failed. Click one to see its conversation, as for any stage.
- **The walkthrough isn't interrupted** when a change finishes. The bar's count changes and a quiet chime plays (off in Settings › Voice).

### Changes added to the end

Each finished change is added to the end of the walkthrough as a new stop, "Change 1: Use the existing RateLimiter", showing just that change's diff (the commit it made). The guide prepares it while you carry on, and when you get there it says what was asked, what the sub-agent did, and anything it did differently or couldn't do (from the sub-agent's notes).

**Each change stop ends with Approve or Reject.** The guide asks "Approve this change?": "yes", "approve" or Approve approves it; "reject" or Reject undoes it on the scratch branch, so later changes are made without it. You can push back on a change stop too, which makes another change request ("Change 3: on top of change 1") instead of approving or rejecting it there and then. Rejecting a change that a later one was built on says so ("Change 3 was built on change 1. Reject both, or ask a sub-agent to take change 1 out and keep change 3?").

- **A file you haven't reached yet** that a change has since touched: its stop still shows the code as it was when the walkthrough started, with a note: "Changed by change 1. Covered at the end."
- **A failed change** (its checks fail, or the sub-agent says it couldn't) is a stop too: what went wrong, with **Try again** (back to the same sub-agent, with your note) and **Drop** (its work is thrown away).

### Finishing

At the last stop, or with **Finish**:
- Finish waits until every change is settled: approved, rejected, cancelled or dropped. If one is still running: "Change 3 is still running (Checking, 2 minutes). Wait for it?" If one isn't approved or rejected yet, Finish takes you to its stop. Nothing is committed or pushed before then.
- A summary: stops seen, changes approved, rejected, cancelled or dropped, and questions the guide couldn't answer.
- **Then, and only then, Eregion commits:** each approved change becomes one commit on the ticket branch, in order, with the subject its sub-agent gave (`fix(PP-123): use the existing RateLimiter for exports (walkthrough change 1)`). Rejected changes leave nothing behind. If two approved changes can't be separated cleanly, they go in as one commit naming both. The scratch branch is deleted and the worktrees go back to the ticket branch.
- **Then the ticket moves on:** from the stage, to Pull requests, which opens the PRs (or pushes to the ones already open, after a send-back), then Watch CI. From a CI fix walkthrough, the fix and the changes you approved are committed and pushed, and Watch CI carries on.

The walkthrough, its captions and conversation are kept on the ticket (History lists it as "Walkthrough, 3 changes"), and its changes go in the build log.

### Colleagues' PRs

**Walk me through it** on a Review screen (plan 2) does the same for a colleague's PR or a branch, with three differences:

- **The guide** is the first Reviewer in the crew unless you pick another, as for an agent review. The reasons come from what there is: the PR description, its commit messages, the linked issue (a Linear key or a GitHub issue in the title, branch or description), and comments already on the PR. Without a spec, "I can't find a reason for this in the PR or its issue" is more common, and that's useful to know too. If an agent review has run on the PR, its findings are mentioned in the stops they're on.
- **Pushback becomes a draft comment**, not a change: Eregion can't change someone else's branch. When you and the guide agree on something, the guide writes it as a comment and reads it back ("I'll leave a comment on ExportController line 40: this duplicates RateLimiter; could it use that instead?"). It's added to your pending GitHub review at once, on its line where GitHub takes it there, otherwise on its file, as agent review findings are. The card has Edit and Delete. Nothing is submitted.
- **New commits** from the author during a walkthrough don't move the code under you: the bar says "The author pushed 3 commits" and, once you Pull latest, they're added at the end as stops of their own ("New: 3 commits from Ana").

Finish ends with the usual Submit review box (summary, Comment, Approve or Request changes, "Submitting 4 comments as Joel").

## How

### The pieces

- **The guide**: one agent run per walkthrough, read-only. It writes the outline and the Start here stops, then stays open as a conversation for your questions. Carried on with `--resume` if you leave and come back.
- **Writing the rest**: each later chunk is a turn in a fork of the guide's session (`--resume <id> --fork-session`), so it has everything the guide read, without re-reading, and your questions to the guide never wait for a chunk. Eregion starts the next chunk when you're within two stops of the last written one, and gives it what's happened since the guide started: your questions and its answers, change requests and their states, stops skipped.
- **The range**: from the last finished walkthrough's commit (or the base, the first time) to the ticket branch's head when this one starts, per repo. Build's passes are local commits on the ticket branch, as today (that's what the walkthrough walks through; none is pushed before the walkthrough is finished); a CI fix is held as a checkpoint on the scratch branch and walked through from there. The walkthrough is of that range, never of the working tree, so sub-agents changing files don't move the code under you. The guide reads its own detached worktree at the range's end (`git worktree add --detach`, as reviews do), so it never sees a sub-agent's half-done work.
- **Sub-agents**: Build's crew member, one change request per run, in the ticket's worktrees on the scratch branch, one at a time.
- **The scratch branch**: `eregion/walkthrough/<KEY>` in each of the ticket's repos, made at the range's end when the walkthrough starts and checked out in the ticket's worktrees. Each settled change is a checkpoint commit there. It's local only (the push code refuses any `eregion/walkthrough/` branch) and deleted at Finish.
- **Eregion** drives the walkthrough itself: moving between stops, reading aloud and highlighting are all in the app, from the written stops. The guide is only asked when you say something it has to answer. So next is instant once a stop is written, and the guide's cost is the outline, the stops you actually reach, and your questions: a review that ends early or turns into a send-back doesn't pay for the stops after it.

### The stage

- A new `StageKind`, `'interactive-review'`, with a template (`interactiveReviewStage()`). It's in `defaultPipeline()`, between Review and Pull requests, so new projects get it; existing pipelines aren't migrated, and it's added to them from Add stage as Intelligent review and Prove are. A pipeline test checks the default pipeline still passes validation.
- `DoneWhen` gains `'walkthrough'`: the stage is done when its walkthrough is finished. Its access is read-only (the guide); sub-agents run under Build's permission profile.
- Its crew member defaults to the Review stage's. Its fields: the guide's prompt (editable, like other stages') and the crew member. No goal: the prompt is the goal.
- Validation: at most one; after every Build, Review and Intelligent review stage; before Pull requests.
- The guide's prompt is given reviewer-notes.md when a stage before it wrote one, and told to follow its Start here, Worth a second look and Safe to skim.
- Entering the stage starts preparing. A send-back passes through it again; a ticket reset to Plan starts over (the next walkthrough covers everything again).

### Watch CI

With an Interactive review stage in the pipeline, the CI fix loop changes in one place: the fixer works on the scratch branch, and when its checks pass, instead of committing and pushing, the ticket stays in the `ci` stage as `idle` with a new stop state `walkthrough` ("CI fix ready for your walkthrough"), and a walkthrough of that fix's commits starts preparing. Polling carries on, but no new fix starts while one waits. Finishing the walkthrough with the fix approved commits it (and any changes you approved) to the ticket branch, pushes, and clears the stop state; rejecting the fix stops the ticket as CI needs you. Merges are still noticed while it waits. A ticket stopped this way survives a restart as any idle `ci` ticket does.

### walkthrough.json (the guide's output)

Written to the walkthrough's outputs folder beside the worktrees, never in one (as agent reviews do). The first chunk writes the file with every stop's outline and the Start here stops in full; each later chunk writes `chunk-<n>.json` with the stops it filled in, which Eregion merges. Parsed leniently, like progress.json, and checked: every range must exist in the range's diff, and every diff hunk must be in some stop (a hunk left out is added to a closing "Not covered" stop by Eregion, so nothing is skipped silently).

```ts
interface Walkthrough {
  summary: string                // read before stop 1: what the ticket (or the fix) does, in two or three sentences
  stops: WalkthroughStop[]
}

interface WalkthroughStop {
  id: string                     // "s1"…; change stops "c1"…; new-commit stops "n1"…
  title: string                  // "Rate limit the export endpoint"
  /** What to show, in order. A stop may cover several files. */
  ranges: { repo: string; path: string; start: number; end: number }[]   // new-file line numbers; deletions by the old file's
  /** Read aloud one after another; each highlights its own range in the diff. Absent until the stop's chunk is written. */
  beats?: { text: string; range?: number }[]   // `range` indexes into `ranges`
  why?: { text: string; sources: Source[] } | { text: string; sources: []; unexplained: true }
  notes?: string[]               // "Worth knowing": one point per entry, each read on its own
  skim?: boolean                 // generated, lock files, snapshots
}

type Source =
  | { kind: 'spec'; id: string }                      // "S3": must be in spec.md
  | { kind: 'plan'; step: string }                    // a step's number or heading in plan.md ("6", "Docs"), not its text
  | { kind: 'review'; fix: string }                   // an issue id in a review verdict
  | { kind: 'build-notes'; quote: string }            // must be found in build-notes.md
  | { kind: 'ticket' }                                // the Linear issue's description
  | { kind: 'reviewer-notes'; quote: string }         // must be found in reviewer-notes.md (Intelligent review)
  | { kind: 'ci'; check: string; quote: string }      // must be found in that check's failed log
  | { kind: 'pr-comment'; thread: string }            // a PR thread id the send-back addressed
  // colleagues' PRs
  | { kind: 'pr-description'; quote: string }
  | { kind: 'commit'; sha: string }
  | { kind: 'issue'; ref: string }
  | { kind: 'agent-review'; finding: string }
```

Sources are checked against the files and data they name: a spec id that isn't in spec.md, a quote that isn't in the build notes or the CI log, a thread or commit that doesn't exist, is dropped, and a `why` left with no sources is marked unexplained. That's what lets the captions show "Spec S3" as a link: it comes from real data, never the guide's say-so.

### Change requests

The guide is read-only, so it doesn't make changes: it writes `change-requests.json` in its outputs folder (a list it appends to), and the session's turn ends. Eregion reads it after each turn and shows the card.

```ts
interface ChangeRequest {
  id: string                     // "c1"
  stopId: string                 // the stop it was raised on
  summary: string                // the sentence read back
  instructions: string           // what the sub-agent is told in full; for a colleague's PR, the comment's text
  files: { repo: string; path: string; line?: number }[]   // where it should land; a hint for sub-agents, the comment's place for PRs
  specChange?: { id: string; wording: string }[]
}
```

Started requests go in a queue in the main process (`WalkthroughManager`). Each sub-agent run gets the Build stage's prompt and permissions with a **change request** section in place of a stage goal: the request, the conversation excerpt it came from (your words and the guide's, back to the stop), the stop's ranges, plan, spec (with the change's new wording) and house rules. Its output check is Build's: build notes with `## Commit` and a `## Change request` section saying done, or not done and why; the repo's checks pass; no conflict markers. Eregion saves it as a checkpoint commit per repo it touched on the scratch branch, records them on the request, and keeps its `## Commit` subject for Finish.

The change's stop is the diff of those checkpoints. Eregion asks the guide to write it (one turn: "Change c1 is done; here is its diff and the sub-agent's notes; add stop c1") while the walkthrough goes on. If you're mid-question with the guide when a change finishes, it waits for that turn to end.

On a colleague's PR there are no sub-agents: the request is posted as a draft comment as soon as the guide writes it, through `GitHubReviews`, placed by `findingPlacement` as agent review findings are.

### Voice

What exists: Whisper dictation (hold Ctrl+Space; `voice.tsx` and its worker), and replies read aloud (`speak`, `speakable`, `speechChunks`) in the **Qwen voice** (Qwen3-TTS through mlx-audio, `src/main/voice/qwen.ts`, on Apple chips, installed from Settings › Voice) or a system voice.

**The walkthrough's voice is the Qwen voice** when it's chosen and installed, and a system voice otherwise (inside WSL, on Windows, or before it's installed).

- **Audio is made as it's needed, not up front.** The Qwen voice makes a sentence's audio as it plays, streaming it in pieces (`speak(id, text…)`, audio back through `onAudio`). The walkthrough sends a stop's sentences when the stop before it starts, so the next stop's first sentence is ready when you get there. Nothing is made for stops you never reach, and moving to another stop clears what was queued (`clearQwen`).
- **The model is loaded when the walkthrough opens** (the voice's existing preload), so the first stop doesn't wait for it. While a stop's text is still being written, or its first audio hasn't come, the bar shows "Thinking…".
- **Reading by beats:** each beat is one or more sentences, each sent with its own id. When a sentence's first audio starts playing, its beat's range is highlighted and its caption bolded; with a system voice, the same happens on each utterance's `onstart` (step 0: 15 ms after the one before ends). Pause stops the audio and clears the queue; resume reads the current beat again from its start (`speechSynthesis.pause` is unreliable on Chromium for Linux, and the Qwen voice can't pause mid-sentence).
- **If the Qwen voice fails** part way (the model stops, or runs out of memory), the sentences still to come are read in a system voice, as replies are today, and the bar says "Reading in the system voice: the Qwen voice stopped".
- **Saying code:** `speakable` already reads paths as file names. It also splits identifiers so they're said as words: `exportRows` "export rows", `MAX_EXPORT_ROWS` "max export rows", `ExportController::store` "export controller store". A pure function in `speech.ts`, tested.
- **Moving-around phrases:** `walkthroughCommand(text): Command | null` in `src/shared/walkthrough.ts`, matched on Whisper's text in lowercase without punctuation, whole utterance only ("next" moves on; "next time use a job" goes to the guide). Tested with the phrases above and near misses.
- **Hands-free (headphones only):** a voice activity detector in the Whisper worker (Silero VAD, an ONNX model of about 2 MB run by the same onnxruntime, so nothing new to install): speech starts recording, 700 ms of silence ends it, and it's sent to Whisper. Clips under 300 ms are ignored (a cough, a click). Speech detected while reading stops the reading at once. Requiring headphones means the voice never reaches the microphone, so there's no echo to cancel.
- **Replies read aloud** in a walkthrough ignore Settings › Voice › Read replies: the guide is always read unless replies are muted, since being read to is the point. Sub-agents are never read.

### Data (one migration)

`walkthroughs`:

| Column | |
|---|---|
| `id` | |
| `ticket_id` or `review_id` | one of them |
| `kind` | `stage` (the Interactive review stage), `ci-fix`, or `pr` (a colleague's PR or branch) |
| `guide_crew_id`, `guide_run_id` | |
| `from_shas`, `to_shas` | JSON: repo id → commit; the range walked through |
| `state` | `preparing`, `ready`, `open`, `finishing`, `finished`, `failed` |
| `stop_id` | where you are |
| `seen` | JSON list of stop ids |
| `created_at`, `finished_at` | |

The next walkthrough's `from_shas` is the last finished one's `to_shas` plus the commits of its changes.

`walkthrough_changes`:

| Column | |
|---|---|
| `id`, `walkthrough_id`, `request_id` (`c1`) | |
| `stop_id` | raised on |
| `request` | the change request JSON |
| `state` | `queued`, `running`, `checking`, `ready` (waiting for Approve or Reject), `approved`, `rejected`, `failed`, `cancelled`, `dropped`; for a PR, `posted`, `deleted` |
| `run_id` | the sub-agent's run |
| `checkpoints` | JSON: repo id → sha on the scratch branch |
| `subject` | the commit subject for Finish |
| `commits` | JSON: repo id → sha on the ticket branch, set at Finish |
| `comment_id` | the draft comment, for a PR |
| `note` | why it failed, or your note on Try again |

The walkthrough itself (walkthrough.json and its added stops) stays in its outputs folder, as findings.json does. A ticket's runs belong to the ticket (`runs.ticket_id`) under the stage's id, so History and Costs count them: Costs shows "Interactive review" for the guide and "Walkthrough change" for sub-agents. A colleague's PR's runs belong to the review (`runs.review_id`) and count with Agent reviews.

### Main process (`src/main/walkthroughs/`)

`WalkthroughManager`, made in `createBackend`:
- `prepare(ticketId, kind)`: called by the engine on entering the stage, and by Watch CI after committing a fix. Works out the range, adds the guide's worktree, starts the guide.
- `prepareForReview(reviewId, guideCrewId?)`: the same for a colleague's PR, from the Review screen.
- `say(walkthroughId, text, dictated)`: sends to the guide, with the current stop and the highlighted beat, so "why this?" means this.
- `move(walkthroughId, stopId)`, `seen(...)`: the bar's state.
- After each guide turn, new entries in change-requests.json go straight into the queue (one sub-agent at a time per ticket), or are posted as draft comments for a PR.
- `cancelChange` (stops a queued or running one and cleans its files from the worktree), `approveChange`, `rejectChange` (`git revert` of its checkpoints on the scratch branch; when that conflicts with a later change, the question above), `retryChange`, `dropChange` (a failed one), `editChange` (a PR's draft comment).
- `finish(walkthroughId)`: refuses while any change is queued, running, checking or waiting for Approve or Reject. Then, per repo: checks out the ticket branch in the worktree, cherry-picks each approved change's checkpoints in order as one commit each with its subject (falling back to one commit of the scratch branch's final state, naming every approved change, when a cherry-pick doesn't apply), deletes the scratch branch. Only then does it move the ticket on (the engine's stage done, so Pull requests pushes and Watch CI watches), or push a CI fix and clear the stop state, or open Submit review for a PR. Removes the guide's worktree.
- Pushing refuses any `eregion/walkthrough/` branch, and the PR stage and Watch CI refuse to push a ticket with an open walkthrough.
- On startup, walkthroughs left `preparing` start preparing again; a sub-agent left running is `failed` with Try again, and its uncommitted changes are cleaned from the worktree (`git checkout` and `git clean` on the files it touched only, after checking the worktree was clean at its start).
- Tearing down a ticket's environment or Reset to Plan ends its walkthrough first, saying so where teardown asks.

### API

```ts
getWalkthrough(subject: { ticketId: number } | { reviewId: number }): Promise<WalkthroughView | null>
startReviewWalkthrough(reviewId: number, guideCrewId?: number): Promise<WalkthroughView>
sayToGuide(walkthroughId: number, text: string, dictated: boolean): Promise<void>
moveWalkthrough(walkthroughId: number, stopId: string): Promise<void>
cancelChange / approveChange / rejectChange / retryChange / dropChange / editChange(walkthroughId: number, requestId: string, ...)
finishWalkthrough(walkthroughId: number): Promise<void>
```

Tickets' walkthroughs start themselves (the stage, Watch CI), so there's no start call for them. Changes in state come through the existing `event` channel as `walkthrough` events.

### Renderer

- `screens/ticket/Walkthrough.tsx`: the stage's view and the CI fix's: the bar, the stop list, the side panel (captions, the guide conversation and change cards in one column), Finish. Reused on the Review screen.
- `DiffView` gains a `focus` prop: the ranges to show and the one to highlight. It already scrolls to a line for threads and go to definition; this adds a highlight band and, for a stop across files, shows those files one after another.
- `voice.tsx`: chunk callbacks, stopping at a beat, hands-free (VAD) and the headphones setting.
- Captions' source links open the spec, plan, CI log or PR thread in the side panel.
- Home and the board: "Ready for your walkthrough" and "CI fix ready for your walkthrough".
- The pipeline editor: the Interactive review template and its validation.

### Spec

- Stage prompts tab: the guide's prompt (`WALKTHROUGH_PROMPT`, with its fix and PR variants) and the change request section for sub-agents.
- Screen specs tab: the entry drafted at the end of this plan.

## Build order

0. **Spike, before anything else:**
   - The guide on two real tickets (a small one, and one of 25 files or more): time to prepare, and whether its order and reasons read well. Under two minutes for 30 files, or the plan changes (prepare stops in batches and start reading the first while the rest are written).
   - Beat timing: `onstart` per chunk on macOS and in WSL's Chromium, and whether stop-and-resume feels right.
   - Hands-free with headphones: Silero VAD in the worker, and how quickly talking over the voice stops it.
1. **The stage and preparing:** `src/shared/walkthrough.ts` (types, lenient parse, merging chunks, the checks against the diff and the sources), the first chunk (outline and Start here stops) and later chunks in a forked session, two stops ahead, the stage kind, template and validation, the guide's prompt, its worktree at the range's end, the migration, Getting ready, Home's "Ready for your walkthrough".
2. **Walking through:** the bar, `DiffView` focus, stop list, reading by beats in the Qwen voice (a system voice as the fallback), "Thinking…", captions, keys, viewed marks, leaving and resuming, Finish moving the ticket on.
3. **Talking back:** the guide conversation, moving-around phrases, saying code, hands-free.
4. **Changes:** change requests and their card, the scratch branch, the queue and sub-agents, checkpoints, change stops, Approve and Reject, commits at Finish, failed changes, spec changes, History, Costs, build log.
5. **Only what's new:** walkthroughs of a send-back's changes, and Watch CI holding each fix uncommitted for its walkthrough.
6. **Colleagues' PRs:** Walk me through it on the Review screen, the PR's sources, draft comments, new commits as stops, Submit review on Finish.

Each step is a working, tested commit.

## Step 0 results (4 December 2026)

Run with a draft guide prompt (Rich, Claude Opus 5.5, read-only tools) on two real PerchPeek tickets, and a speech test in Eregion's Electron on macOS. The scripts and outputs were kept outside the repo.

**The guide:**

| | PP-676 | PP-543 |
|---|---|---|
| Size | 31 files, 2 repos, about 1,000 lines | 56 files, 1 repo, about 3,400 lines |
| Time to prepare | 117 s | 258 s |
| Cost | $1.23 | $2.03 |
| Stops | 9 (1 skimmed), about 5½ minutes aloud | 8 (1 skimmed), about 7½ minutes aloud |
| Hunks covered | 53 of 53 | 89 of 89 |
| Ranges outside the diff | 0 of 56 | 0 of 93 |
| Sources found in the ticket's files | 21 of 21 | 31 of 31 |
| Stops with no reason found | 0 | 0 |

- **Order and reasons read well.** Both followed Intelligent review's Start here in order, put every Worth a second look item in the stop it's about, and found reasons a reviewer would want: PP-676's cascade clause traced to review fix r1-2 and the build notes saying so, PP-543's "Out-of-scope edits from the Larastan generics" given its own stop instead of being skimmed.
- **Too slow for big tickets to wait on:** under two minutes for 30 files, but over four for 55. Since the stage prepares when the ticket arrives, that's usually hidden. For when it isn't, and so a review that changes course doesn't pay for stops nobody hears, the walkthrough is written in chunks: the outline and the Start here stops up front, then the rest a stop or two ahead of you (Getting ready). Most of the time went on writing, not reading (PP-543: 33,800 tokens written against 1.3 million read from the cache), so writing less up front is what shortens the wait. Step 1 also gives the guide the diff's file list and the ticket's files in its prompt, to save the turns it spent finding them (15 and 32).
- **Changes to the prompt and format:** Worth knowing becomes a list, one point each (PP-676's first stop had four points in one 120-word paragraph, too long to follow by ear). Plan sources give the step's number or heading, not its text (they quoted whole paragraphs). The prompt says Eregion checks the file, since the guide tried to check its JSON and wasn't allowed to. The skimmed stop can hold 40 to 60 ranges, so the diff there shows files one after another without moving the highlight per range.
- **Progress** came in four coarse steps ("Reading the diff", "Ordering the stops", "Writing the walkthrough"), not per stop, because the file was written in one go. With chunks, the steps are the outline, the Start here stops, then each chunk.

**Reading aloud in a system voice** (Electron on macOS, the Daniel voice; this is the fallback now, see Voice):
- Each sentence's `onstart` fires 14 to 16 ms after the one before it ends, so the highlight can follow each sentence.
- Stopping is instant (`cancel()` ends the sentence in 1 ms, as an `interrupted` error, which isn't a failure), and reading the same sentence again starts in 36 ms. So pausing as stop-and-read-the-sentence-again feels right.
- The first sentence took 2 s to start while the voice loaded. The walkthrough loads the voice when it opens, by speaking an empty sentence, so the first stop starts at once.

**Not done yet:**
- Chunks: how long the outline and Start here stops take on PP-543, and how long a later chunk of two stops takes in a forked session (it should be well under the time it takes to hear two stops, about a minute). To measure at the start of step 1.
- The Qwen voice: how soon a stop's first sentence plays after it's sent, with the model loaded, on a plain M2. To measure at the start of step 2.
- Voice detection for hands-free (Silero VAD in the Whisper worker): waiting on permission to download its model (silero_vad.onnx, about 2 MB). Talking over the voice with headphones needs trying by hand.
- Reading aloud inside WSL: not tried (this was on macOS).

## As built

- **Shared** (`src/shared/walkthrough.ts`, tested): the walkthrough's shape, lenient parsing of walkthrough.json and chunk files, merging chunks (a chunk never moves a stop's lines, and a stop you've heard keeps its words), `diffHunks` and `checkAgainstDiff` (ranges outside the diff dropped; hunks no stop covers go in a closing "Changes the walkthrough left out" stop), `checkSources` against the ticket's files, change requests and sub-agents' notes, the moving-around phrases (`walkthroughCommand`, "yes" and "ok" carry on too), `stopsToWrite` (the stop you're on and two ahead), `finishBlocker`. `sayCode` in `speech.ts` says code names as words. A change's stop cites its change request (`{ kind: 'change' }`), which Eregion adds.
- **Prompts** (`src/shared/walkthroughPrompts.ts`): the guide's (the stage's goal, editable), its CI fix and send-back additions, the colleague's PR variant, a later chunk's, and a change's sub-agent's.
- **Pipeline**: `interactive-review` stage kind and template, in `defaultPipeline()` between Review and Pull requests; `DoneWhen` `walkthrough`; validation (after Build, Review and Intelligent review, before Pull requests, at most one); `holdsPushes` (a stage before an Interactive review commits but doesn't push: "Not pushed yet: Interactive review comes first") and `walksThroughFixes`. Existing pipelines aren't migrated. The pipeline editor offers it in Add stage.
- **Main** (`src/main/walkthroughs/manager.ts`): as planned. Chunks run in a fork of the guide's Claude Code session (`--resume <id> --fork-session`, a new `forkSession` start option); for Cursor and Codex guides a chunk starts fresh, given the outline and the original prompt. Chunk runs show in History as "Walkthrough stops", sub-agents as "Walkthrough change". Sub-agents run on the scratch branch in the ticket's worktrees with Build's crew member and profile; each settled change is a checkpoint commit there (`--no-verify`, since it never leaves the machine). Reject is `git revert` on the scratch branch, refused with an explanation when a later change was built on it. Finish cherry-picks each approved change onto the ticket branch as one commit with its sub-agent's subject, falling back to one commit of the scratch branch's final state (`git restore --source`) when they don't come apart. Diffs are the subjects `walkthrough:<id>` (the range) and `walkthrough:<id>:<change>` (one change), through the same diff targets as reviews. The engine calls `beforeLeave` (ends an open walkthrough without committing) before a send-back and any teardown, so Reset to Plan and Back to Backlog are covered. A ticket can be sent back from a walkthrough.
- **Watch CI**: with an Interactive review stage, the fixer runs on the scratch branch; its fix is committed there and held (`holdFix`), the ticket waits for a walkthrough of just that fix, and Watch CI neither checks nor fixes it meanwhile. Push the fix commits it to the ticket branch and pushes; Drop the fix throws it away and stops the ticket as CI needs you.
- **Colleagues' PRs**: Walk me through it on the Review screen (the first Reviewer guides). Agreed comments are added to your pending GitHub review at once, placed as agent review findings are. Sources: the PR description, its commits, issue keys found in its title, branch or description, and agent review findings.
- **Screen** (`src/renderer/src/screens/walkthrough/Walkthrough.tsx`): the bar (stop, ‹ ›, Play and Pause, Thinking…, changes, Finish, or Push the fix and Drop the fix), the stop list, the diff with the lines being read highlighted (`highlight` on `DiffView`, a band in Monaco), and the side panel: what's read (click a line to read from there), Why with its sources (click one for the quote or the spec line), Worth knowing, the change card (Approve, Reject, Try again with a note, Drop), the changes, and the guide's conversation. The conversation is the usual one, so Ctrl+Space dictation and talk mode work in it, and what you say goes through the moving-around phrases first. The guide's replies are read whenever you sent it something. Keys: Space, ← →, Escape.
- **Voice**: `speakLines` in `voice.tsx` reads lines and says when each starts to be heard: when its first audio plays for the Qwen voice, on `onstart` for a system voice. With replies muted nothing is read and the walkthrough waits for you.
- **Hands-free** is the talk mode that already exists (Silero VAD, turn detection, talking over the voice), not a new one. It follows talk mode's rule for talking over: allowed when the voice plays in the app (the Qwen voice, where echo cancelling takes it out) or Settings says you wear headphones; otherwise it waits while the voice reads. That's looser than "hands-free needs headphones" (decision 5) where the Qwen voice is used.
- **Tests**: `src/shared/walkthrough.test.ts`, `speech.test.ts`, `pipeline.test.ts`, and `src/main/walkthroughs/walkthrough.test.ts` end to end with the scripted agent: no push before the walkthrough, sources checked, the next stop written in a fork, a change made on the scratch branch and shown at the end, Finish refused until it's approved, one commit at Finish, then Pull requests pushes; and a CI fix held, not pushed or rechecked, then pushed at Finish. Older integration tests save the pipeline without Interactive review (they test Build pushing and the reset deleting the branch on origin).
- **Left out for now**: the guide moving the diff to show you something (it can only say where); the chime when a change is done; author pushes added as stops on a colleague's PR (Pull latest still works, outside the walkthrough); spec changes are appended under "Changed in walkthrough" rather than replacing the behaviour's line; Costs shows the runs under their stage names, not grouped as "Interactive review".

## Tests

- **Pure (`walkthrough.test.ts`, `speech.test.ts`, `pipeline.test.ts`):**
  - parsing walkthrough.json and chunk files leniently, and merging them (a chunk never overwrites a stop's outline or a stop already heard); ranges outside the diff dropped; uncovered hunks gathered into a closing stop; sources checked against spec.md, plan.md, build notes, review verdicts, CI logs, PR threads and commits, with unfound ones dropped and the why marked unexplained
  - `walkthroughCommand` for each phrase, and near misses that must go to the guide ("next time…", "go back to what you said about the job")
  - identifiers said as words; paths as file names
  - the estimated length from beats and speed
  - which stops a change touches ("Changed by change 1")
  - the range: everything the first time, only what's new after a finished walkthrough and its changes
  - validation: at most one Interactive review, after Build, Review and Intelligent review, before Pull requests
  - Intelligent review's notes: Start here becomes the first stop, Worth a second look is never folded into a skimmed stop, Safe to skim goes in the closing one
- **Main (fakes for the agents and gh, a temporary git repo for the rest):**
  - entering the stage writes the outline and Start here stops; the next chunk starts when you're within two stops of the last written one, in a forked session, with what's happened since; jumping to an unwritten stop writes it next; a guide question doesn't wait for a chunk;
  - entering the stage prepares; the stage isn't done until finish; finish refuses with a change running or a change stop unseen
  - the guide's detached worktree; a sub-agent's edits don't show in it
  - change requests read from the guide's file after a turn start a sub-agent at once; cancelling one running leaves a clean worktree
  - while a walkthrough is open the ticket branch doesn't move: sub-agents' work is only on the scratch branch, and nothing is pushed (the push refuses the scratch branch and the open walkthrough)
  - two started changes run one after another, each a checkpoint; rejecting one reverts it, and rejecting one a later change built on asks first
  - finish refuses until every change is approved, rejected, cancelled or dropped; then each approved change is one commit on the ticket branch with the right message under both commit settings, rejected ones leave nothing, and the scratch branch is gone
  - a sub-agent whose checks fail leaves a clean worktree; Try again passes the note
  - a spec change updates spec.md and is listed
  - a send-back's walkthrough covers only its changes
  - Watch CI with the stage: a fix is neither committed nor pushed until its walkthrough finishes with it approved, no second fix starts, rejecting it stops the ticket as CI needs you; without the stage it commits and pushes as before
  - a colleague's PR: a started request becomes a draft comment (fake `gh`); new commits become stops after Pull latest
  - restart: preparing starts again, a running sub-agent becomes failed and its files are cleaned
- **Renderer (stubbed API):** the bar's states; the diff following the stop and the beat; next, previous, the stop list, resuming; the change card's Cancel, Approve and Reject on a change stop, Try again and Drop on a failed one; a change finishing mid-stop doesn't interrupt; Finish waiting for a running change and taking you to an unapproved one; Hands-free offered only with headphones on.

## Left out

- **Sub-agents in parallel.** Two changes to different files could run at once in separate worktrees and be merged, but one at a time is simpler and a change rarely takes longer than the stops between it and the next.
- **Voices other than the system's** (cloud text-to-speech). Everything stays on the machine, as voice does today.
- **Hands-free through speakers.** It needs headphones, so the voice never reaches the microphone.
- **Editing code yourself** inside the walkthrough. The terminal (plan 7) and your editor are there for that; the walkthrough doesn't track it.

## Done when

- A ticket reaching Interactive review has its walkthrough ready, and doesn't go to Pull requests until you've finished it.
- The walkthrough is read aloud stop by stop, with the diff following and the lines highlighted as they're talked about.
- Every reason given names where it comes from, as a link, or says there isn't one.
- You can move around, ask, and push back by voice or by typing, and moving around needs no wait for the guide.
- An agreed change runs in the background while the walkthrough carries on and appears at the end as its own stop, to approve or reject.
- Nothing is committed to the ticket branch, pushed or watched in CI until the walkthrough is finished and every change approved or rejected; then each approved change is one commit.
- Later send-backs and CI fixes get a walkthrough of only their changes, and CI fixes aren't pushed until it's finished.
- On a colleague's PR, pushback ends up as draft comments in your pending GitHub review.
- `npm test`, `npm run typecheck` and `npm run build` pass.

## Decisions

1. **Colleagues' PRs** are in this plan (step 6); pushback there becomes a draft comment.
2. **The guide** is the Review stage's crew member by default (the first Reviewer for colleagues' PRs).
3. **Where it sits:** once the code is built and reviewed: Plan (and spec) → Build ⇄ Review → Intelligent review → Interactive review → Pull requests → Watch CI. It never starts the build, and nothing reaches a PR or CI before you've walked through it. After that, send-backs and CI fixes get a walkthrough of only their changes. This replaces the button-on-any-ticket idea and the freeze it needed.
4. **No Review again** after a walkthrough: its changes are reviewed as their own stops.
5. **Hands-free needs headphones.**
6. **Agreed changes start at once:** once you and the guide agree, a sub-agent starts on it and the guide says what it started; you can cancel it. The walkthrough stays on the version it started from, so this never moves code under you. A sub-agent makes only that change; it isn't the Build stage running again.
7. **Nothing is committed or pushed until the walkthrough is finished:** sub-agents' changes stay on a local scratch branch until you approve or reject each one. Only when the walkthrough is finished and every change settled are the approved ones committed to the ticket branch, pushed to the PRs, and watched in CI. The same goes for CI fixes, which wait for your walkthrough however long that takes. Build's own passes are still local commits on the ticket branch, as today (never pushed before the walkthrough).

8. **In the default pipeline** for new projects, between Review and Pull requests. Existing pipelines are left as they are; it's added to them from its template.

## Open questions

None left.

## Screen specs: draft

> **Interactive review stage** (pipeline): in the default pipeline for new projects; added to others from its template. After Build, Review and Intelligent review, before Pull requests; at most one. Uses Intelligent review's notes when there are any. Fields: crew member (the Review stage's by default) and its prompt. Entering it prepares the walkthrough; done when you finish it. Card and Home: "Ready for your walkthrough: <n> stops, about <m> minutes", or "Getting ready" with the guide's step. Ready once the outline and the Start here stops are written; the rest is written as you go, at most two stops ahead.
>
> **Range** (rule): the first walkthrough covers the ticket's changes against its base; each later one only what changed since the last finished walkthrough (its changes included).
>
> **Walkthrough bar** (above the diff): "Stop <n> of <total> · <stop title>" (click for the stop list, seen stops ticked), "Thinking…" while the stop's text is being written or its first sentence's audio is being made, ‹ ›, pause, Hands-free switch (only with Settings › Voice › I use headphones on; otherwise "Hands-free needs headphones: turn on I use headphones in Settings › Voice."), "Changes: <n> running, <n> done" (click for the list), Finish. Leaving keeps the place: "Resume walkthrough at stop <n> of <total>".
>
> **A stop** (rule): its files' ranges in the diff, the range being read highlighted. Read aloud and captioned: what changed; Why, with each source as a link (Spec S<n>, Plan step, Review fix, Build notes, Ticket, CI check, PR comment; for a colleague's PR: PR description, Commit, Issue, Agent review), or "I can't find a reason for this in the plan or spec." ("…in the PR or its issue." for a colleague's PR); Worth knowing when there is something. A file a change has since touched: "Changed by change <n>. Covered at the end."
>
> **Talking back:** Ctrl+Space or Hands-free. "next", "back", "repeat that", "pause", "skip the tests", "go to stop <n>" move at once, and "cancel that change" cancels the latest change; anything else goes to the guide, which answers aloud and asks "Shall I carry on?". Keys: Space pause, → ← stops, Escape stop reading.
>
> **Change request card:** what the sub-agent was asked, and any spec behaviour it changes ("S3 becomes: …"). Starts as soon as you and the guide agree; Cancel (or "cancel that change") stops it and throws its work away. States: Queued, Running (its step), Checking, Ready for you, Approved, Rejected, Failed. Ready adds "Change <n>: <title>" at the end of the walkthrough, ending with "Approve this change?" (Approve, Reject; "yes", "approve", "reject"); Failed adds a stop with what went wrong, Try again and Drop. On a colleague's PR the card is the comment and its place, added to your pending review at once ("Draft, only you can see this"), with Edit and Delete.
>
> **Finish:** waits until every change is approved, rejected, cancelled or dropped: "Change <n> is still running (<state>, <time>). Wait for it?", or it takes you to a change stop not yet approved or rejected. Nothing is committed or pushed before then. Then a summary (stops seen, changes approved, rejected, cancelled or dropped, questions not answered); each approved change is committed to the ticket branch; and: the ticket moves to Pull requests (which pushes) and Watch CI; or, for a CI fix, "Pushed <n> commits to <repo> #<n>" and Watch CI carries on; or, for a colleague's PR, Submit review.
>
> **Watch CI with an Interactive review stage:** a fix is held, not committed or pushed: "CI fix ready for your walkthrough: <check>, <n> files". No other fix starts until its walkthrough is finished. Approved: committed and pushed, and Watch CI carries on. Rejected: thrown away, and the ticket stops as CI needs you.
>
> **Review screen:** Walk me through it, with the crew member (first Reviewer by default). The author pushing mid-walkthrough: "The author pushed <n> commits"; Pull latest adds them as stops at the end.
>
> **Voice** (rule): the Qwen voice when it's chosen and installed in Settings › Voice, otherwise a system voice; "Reading in the system voice: the Qwen voice stopped" if it fails part way.
>
> **Settings › Voice:** I use headphones (needed for Hands-free), Chime when a change is done (on).
