# A repeatable test ticket

A tiny change to run through the whole pipeline, including proof of work: Plan, Build, Prove, Review, PR and Watch CI. It is written for Word Magic, which is not live, so nothing in it matters beyond the test.

## Before the first run

1. In the project's **Pipeline**, press **+** after Build and choose **Prove**. Save. Plan then writes `checks.md` too.
2. For the UI check's recording, Prove needs Playwright with Chromium. Eregion looks in the repo first, then in `~/.eregion/tools/playwright`:

   ```bash
   mkdir -p ~/.eregion/tools/playwright/scripts && cd ~/.eregion/tools/playwright
   npm init -y && npm install playwright && npx playwright install chromium
   ```

   Without it the UI check is marked "Not run" and the API check still runs.

## The ticket

Make a new ticket in the project (or an issue in its tracker, assigned to you) with this title and description.

**Title:** Show the build label (pipeline test 1)

**Description:**

```markdown
A tiny change for testing Eregion's pipeline end to end, including proof of work.

## What to build

- `GET /api/v1/home` returns a new `build` field with the text `Build 1`.
- The home page shows the same text in small print at the bottom of the screen.
- The label lives in one place (a `build` value in `config/app.php`), so the API and the page can never disagree.

## Why it is shaped this way

- It touches the API and the page, so there is one API check and one UI check to prove.
- The home API has no build field today, so there is a before and an after to compare.
- It needs no login and changes no data.
```

## What to expect

- **Plan** asks few or no questions and writes `plan.md`, `spec.md` and `checks.md` with one `api` check and one `ui` check. You review all three, then accept.
- **Build** first saves what the home API returns today (`proof/c1-before.json`), then makes the change.
- **Prove** calls the API, records the page, and writes `proof.json`. The ticket's **Proof** tab shows a card per check: the command, status and JSON (with Before and after), and the recording.
- **Review** reads the proof, then it is your turn. The proof cards sit above the Done when list.

## To run it again

Copy the ticket and raise the number: "Build 2", "Build 3". From the second run on it is a one-line change with the same two checks, and the before and after differ only in the number.
