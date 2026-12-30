---
name: feature
description: The steps for a gc-tour-planner feature or fix, from an approved brief through build, independent UX review and PR to the merge the owner accepts, with the points where you must stop and ask. Use when asked to build, change or fix something users see, or to take such work to a PR.
---

# From brief to merge

Quality over speed: when they conflict, make the scope smaller. One feature per
branch and worktree, and at most two features being built at the same time.
Parallel sessions don't edit the same files at the same time; plan around the overlap.
**Stop** means: ask the owner and wait. Every feature has two stops: the brief and
the acceptance, which is the request to merge. Steps 4 to 6 name the problems that
add one.

Always ask first, whatever was approved and also halfway through the build: a new
dependency, a migration, an ADR change, a release, deleting data, a change to what
runs on UAT. Never touch production; the owner upgrades it.

**Small fix** (no new screen, flow, API or data change): skip step 1. Its review level decides step 3; the rest stays.

## 1. Brief → stop

At most half a page:

- **Goal:** what the user can do afterwards, in their words.
- **Flow** on phone and on desktop.
- **States:** empty, loading, error, offline.
- **Texts:** the exact words people will see, following the [word list](../../../docs/design/words.md).
- **Examples:** two to four concrete cases beyond the main flow, such as going back, reloading halfway or doing it twice, each with what should happen.
- **Out of scope.**
- **Done when:** things someone else can check.
- **Modules:** the ones it changes, and the ones that can reach (`pnpm modules <folder>`). Much more than the goal explains? Look for a smaller design.
- **Cohesion and coupling:** which existing rules or calculations it uses, and where they live. Examples: when a cache counts as available, what to refresh after a find. Does a new one change for the same reason as an existing one? Extend that one. If not, keep them apart. Name each new dependency between modules, and why it is needed.
- **Simplest alternative:** what it is, and why it was or wasn't chosen. Weigh speed and how quickly the screen responds, not only the amount of code. What happens with a large list, on a phone?
- **Misuse:** whether the [questions about misuse](../../../docs/sdlc/security-testing.md#questions-about-misuse) apply, and why. If they do, what the design answers.
- Any new dependency (with licence), migration or ADR change. Name each one, so the owner can say yes to it.

**Design review, before the owner sees the brief.** Someone who didn't write it reads it against the code and builds nothing. They judge two sides:

- Functional and UX: is this the simplest flow, is every step, choice and message needed, are the exact texts short and clear, and does it work when going back, reloading, offline and doing it twice?
- Technical: is this the simplest design, can the problem be avoided instead of handled, what can go wrong, is it fast with a lot of data, does it have high cohesion and low coupling, and does it fit the modules and ADRs?

Work the findings in, then ask the owner; say what was not checked. If a later review keeps finding problems in the same part, stop fixing and propose a simpler design. Small fixes skip this.

Read [ux-strategy.md](../../../docs/design/ux-strategy.md) first; it says where new UI goes. If the brief has two independent parts, propose two features. Write no code before the owner approves the brief.

## 2. Build

- Branch from the latest `main` in its own worktree; `pnpm dev` gives it its own [dev slot](../../../docs/sdlc/release-and-deploy.md#parallel-worktrees-dev-slots).
- Code, tests and docs together. Test level: skill `test-levels`. A bug first gets a test that fails on the reported symptom.
- Service worker, caching, offline or map layers: skill `frontend-pwa-offline` first.
- New screen or state: add it to the [UX checks](../../../docs/sdlc/testing.md#ux-checks-accessibility-touch-targets-screenshots).
- A test that fails and then passes is a finding, not noise: find the cause, or report it by name with the failure output. When the same test does it twice, fix the cause before the next feature.
- Heavy tests take a lock shared by all worktrees. If it is taken, wait; don't bypass it or stop the other run.
- `pnpm dev:down` whenever testing pauses or is done, also after the review.
- Found something else that is broken? Note it for the owner; don't widen the scope.

## 3. Review

Pick the [review level](../../../docs/sdlc/testing.md#how-much-review-a-change-needs) from the changed files.

**Low:** go through its [checklist](../../../docs/sdlc/testing.md#checklist-for-a-low-change) yourself, then step 5.

**Normal and High:** run the `ux-reviewer` agent with **only** the brief, the branch and the worktree. Name the level, but don't explain your choices, name weak spots or suggest a verdict. If you can't start an agent, ask for a separate session to do the review with that agent's instructions. Never review your own work instead at these levels.

## 4. Fix

Fix every blocker and should-fix item, then have those reviewed again: always at High, at Normal only when a fix changes how the app or tool behaves. Minor items: fix them or list them. After two rounds without agreement → **stop** and show the owner both views.

## 5. PR

When the review for the change's level is done with no open blockers or should-fix items, and the checks pass, push and open the PR without asking. Never push work that hasn't had that review; the one exception is a CI fix, below.

- [The checks the change needs](../../../docs/sdlc/testing.md#which-checks-a-change-needs) pass on the commit you push. For the [affected browser tests](../../../docs/sdlc/testing.md#affected-browser-tests) `pnpm dev` must run. Paste the `pnpm verify` summary in the PR and name the browser tests you ran, the row and the review level; for Low, add the checklist's result. A check of that row that was skipped is not a pass: run it before you push, or **stop** and tell the owner why you can't. If they allow the skip, say so in the PR.
- Tidy the commits; follow the [PR template](../../../.github/PULL_REQUEST_TEMPLATE.md). Push the `claude/` branch once.
- Check the PR title and description before you create or edit the PR. A push check doesn't see them, so run its text mode on them if this machine has one (the `pre-push` hook names the script); otherwise reread them for the next point.
- The repo is public: no deployment details, private repositories, or real tour, cache or place names in code, commits, branch names, PR text or screenshots. If a local push check blocks the push, reword; never use `--no-verify`.
- Fix CI errors without asking. Such a fix may be pushed without a new review, unless it changes what the change does or what a test checks. Those go back to step 3 first, and so do conflicts you solved in a rebase.
- Wait until CI is green. [GitHub runs all browser tests](../../../docs/sdlc/testing.md#the-full-set-runs-on-github), unless the PR changes only Markdown. A flaky test makes that run red: find the cause, don't just run it again.

## 6. Accept and merge → stop

Once CI on the PR is green, browser tests included, give the owner in one message:

- screenshots of the changed screens, phone and desktop
- what changed, in a few lines, and the review level; for Low also the checklist's result
- known limits, open minor findings, any needed check that was skipped with their OK, and any test that failed and then passed
- up to five things to try, and the offer to put the branch on UAT for that
- for a new migration: that UAT, or the merge without UAT, makes it [final](../../../docs/sdlc/migrations.md#when-a-migration-is-final)

**UAT** is their choice; don't wait for an answer. If they want it, it comes before the merge, and changing what runs there needs its own yes. UAT holds one feature at a time. From the main folder, on an up-to-date `main`, run `pnpm uat check <branch>`. Give the owner what it says is good to know, what to try and that UAT is offline for a short while. Then run the `pnpm uat deploy` line it prints, unchanged: their Allow on that request is the yes, for the versions and migrations in the line. If it refuses, solve the reason and ask again with the new line; never deploy by hand to get around a refused migration. Report the result, and the `pnpm uat back` line. That line, and restoring a backup, each need their own yes. Details: [`pnpm uat`](../../../docs/sdlc/release-and-deploy.md#putting-a-branch-on-uat-pnpm-uat).

**A PR that changes anything in `packages/db/migrations/`,** also one that skips UAT: run `pnpm uat check <branch>` in the main folder just before `pnpm land:check`. Which of its reasons you must solve first: [merge policy](../../../docs/sdlc/branching-and-prs.md#merge-policy).

For the merge, from an up-to-date checkout of `main`, run `pnpm land:check <pr>` and the `pnpm land` line it prints, unchanged. The owner's Allow on that command is the acceptance and covers this merge. The message just before it holds what changed, the screenshots and the known limits; don't ask with a separate card or for a typed yes. After a new commit, also a rebase, ask again and say what changed.

- **The owner refuses:** stop and ask what they want changed or tried first.
- **The command refuses:** solve the reason it gives and run it again. If it says the mark may still be set, stop and tell the owner.
- Never merge another way or set `owner-approval` yourself ([merge policy](../../../docs/sdlc/branching-and-prs.md#merge-policy)).

After the merge:

- Give the owner what this change adds to the next production upgrade: migrations, new or changed settings, jobs to run by hand. Say "nothing" if there is nothing.
- `pnpm dev:slot drop`, and remove the worktree and branch you created.
