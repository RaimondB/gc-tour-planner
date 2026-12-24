---
name: feature
description: The steps for a gc-tour-planner feature or fix, from an approved brief through build, independent UX review and the owner's acceptance to a merged PR, with the points where you must stop and ask. Use when asked to build, change or fix something users see, or to take such work to a PR.
---

# From brief to merge

Quality over speed: when they conflict, make the scope smaller. One feature per
branch and worktree, and at most two features being built at the same time.
Parallel sessions don't edit the same files at the same time; plan around the overlap.
**Stop** means: ask the owner and wait. There are two stops: the brief and the
acceptance.

Always ask first, whatever was approved and also halfway through the build: a new
dependency, a migration, an ADR change, a release, deleting data, a change to what
runs on UAT. Never touch production; the owner upgrades it.

**Small fix** (no new screen, flow, API or data change): skip step 1, nothing else.

## 1. Brief → stop

At most half a page:

- **Goal:** what the user can do afterwards, in their words.
- **Flow** on phone and on desktop.
- **States:** empty, loading, error, offline.
- **Examples:** two to four concrete cases beyond the main flow, such as going back, reloading halfway or doing it twice, each with what should happen.
- **Out of scope.**
- **Done when:** things someone else can check.
- Any new dependency (with licence), migration or ADR change. Name each one, so the owner can say yes to it.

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

Run the `ux-reviewer` agent with **only** the brief, the branch and the worktree. Don't explain your choices, name weak spots or suggest a verdict. If you can't start an agent, ask for a separate session to do the review with that agent's instructions. Never review your own work instead.

## 4. Fix

Fix every blocker and should-fix item, then have those reviewed again. Minor items: fix them or list them. After two rounds without agreement → **stop** and show the owner both views.

## 5. Accept → stop

Give the owner:

- screenshots of the changed screens, phone and desktop
- what changed, in a few lines
- known limits, open minor findings, and any check that failed or was skipped
- up to five things to try on UAT

Ask before changing what runs on UAT. UAT holds one feature at a time: say which branch and commit it runs now and which it would get, and how you checked that (for example the checkout's branch and commit, and when the containers were built).

Say in the request that a yes covers the push and the PR; the merge gets its own request on green CI (step 7). Ask again only if a check fails or the code changes after the acceptance; a rebase without conflicts doesn't count as a change.

## 6. PR

After acceptance:

- With `pnpm dev` running, [the checks the change needs](../../../docs/sdlc/testing.md#which-checks-a-change-needs) pass on the commit you push. Paste the `pnpm verify` summary in the PR and name the row. A check of that row that was skipped is not a pass: tell the owner which one and why. Push once.
- Tidy the commits; follow the [PR template](../../../.github/PULL_REQUEST_TEMPLATE.md).
- Check the PR title and description before you create or edit the PR. A push check doesn't see them, so run its text mode on them if this machine has one (the `pre-push` hook names the script); otherwise reread them for the next point.
- The repo is public: no deployment details, private repositories, or real tour, cache or place names in code, commits, branch names, PR text or screenshots. If a local push check blocks the push, reword; never use `--no-verify`.

## 7. Merge

On green CI, from an up-to-date checkout of `main`, run `pnpm land:check <pr>` and then the `pnpm land` line it prints, unchanged. The permission request for that line is the owner's approval of the merge, so have the summary of the change in front of them. If it is refused, stop. Never merge another way or set `owner-approval` yourself ([merge policy](../../../docs/sdlc/branching-and-prs.md#merge-policy)). Then:

- Give the owner what this change adds to the next production upgrade: migrations, new or changed settings, jobs to run by hand. Say "nothing" if there is nothing.
- `pnpm dev:slot drop`, and remove the worktree and branch you created.
