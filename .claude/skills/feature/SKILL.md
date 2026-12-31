---
name: feature
description: The steps for a gc-tour-planner feature or fix, from an approved brief through build, independent UX review and PR to the merge the owner accepts, with the points where you must stop and ask. Use when asked to build, change or fix something users see, or to take such work to a PR.
---

# From brief to merge

Quality over speed: when they conflict, make the scope smaller. One feature per
branch and worktree, and at most two builders in this repo at the same time.
Parallel sessions may touch the same files, but not when both change a lot there;
agree beforehand who merges first.
**Stop** means: ask the owner and wait. Every feature has two stops: the brief and
the acceptance, which is the request to merge. Steps 4 to 6 name the problems that
add one.

[What needs the owner's yes](../../../CLAUDE.md#working-alongside-other-sessions) also needs it halfway through the build, unless they said yes to it in this feature's list of decisions. Never touch production; the owner upgrades it.

**Small fix** (no new screen, flow, API or data change): skip step 1. Its review level decides step 3; the rest stays.

## 1. Brief → stop

At most half a page, without the pictures and the list of decisions:

- **Goal:** what the user can do afterwards, in their words.
- **Flow** on phone and on desktop.
- **Pictures:** each new or changed screen with its longest text, 360 px wide.
- **States:** empty, loading, error, offline.
- **Texts:** the exact words people will see, following the [word list](../../../docs/design/words.md).
- **Examples:** two to four concrete cases beyond the main flow, such as going back, reloading halfway or doing it twice, each with what should happen.
- **Out of scope.**
- **Done when:** things someone else can check.
- **Modules:** the ones it changes, and the ones that can reach (`pnpm modules <folder>`). Much more than the goal explains? Look for a smaller design.
- **Cohesion and coupling:** which existing rules or calculations it uses, and where they live. Examples: when a cache counts as available, what to refresh after a find. Does a new one change for the same reason as an existing one? Extend that one. If not, keep them apart. Name each new dependency between modules, and why it is needed.
- **Simplest alternative:** what it is, and why it was or wasn't chosen. Weigh speed and how quickly the screen responds, not only the amount of code. What happens with a large list, on a phone?
- **Misuse:** whether the [questions about misuse](../../../docs/sdlc/security-testing.md#questions-about-misuse) apply, and why. If they do, what the design answers.
- **Decisions, as one list at the end,** each with your advice: ADR sentences, privacy and Account texts, the attack test, also when it [has to run again after taking in `main`](../../../docs/sdlc/branching-and-prs.md#what-to-test-after-taking-in-main), UAT yes or no, new packages (with licence) and migrations. A "yes to all" covers this feature only. The Allow on `pnpm uat deploy` and on `pnpm land` stays.

**Design review, before the owner sees the brief.** Someone who didn't write it reads it against the code and builds nothing. They judge two sides:

- Functional and UX: is this the simplest flow, is every step, choice and message needed, are the exact texts short and clear, do they follow the word list and fit in the pictures, and does it work when going back, reloading, offline and doing it twice?
- Technical: is this the simplest design, can the problem be avoided instead of handled, what can go wrong, is it fast with a lot of data, does it have high cohesion and low coupling, and does it fit the modules and ADRs?

Work the findings in, then ask the owner; say what was not checked. If a later review keeps finding problems in the same part, stop fixing and propose a simpler design. Small fixes skip this.

Read [ux-strategy.md](../../../docs/design/ux-strategy.md) first; it says where new UI goes. If the brief has two independent parts, propose two features. Write no code before the owner approves the brief.

## 2. Build

- Branch from the latest `main` in its own worktree; `pnpm dev` gives it its own [dev slot](../../../docs/sdlc/release-and-deploy.md#parallel-worktrees-dev-slots).
- Code, tests and docs together. Test level: skill `test-levels`. A bug: [reproduce it first](../../../docs/sdlc/testing.md#bugs-reproduce-first-then-fix).
- Service worker, caching, offline or map layers: skill `frontend-pwa-offline` first.
- New screen or state: add it to the [UX checks](../../../docs/sdlc/testing.md#ux-checks-accessibility-touch-targets-screenshots).
- A test that fails and then passes [is a finding](../../../docs/sdlc/testing.md#when-tests-are-flaky).
- Heavy tests share [a lock](../../../docs/sdlc/testing.md#e2e-tests--playwright).
- `pnpm dev:down` whenever testing pauses or is done, also after the review.
- Found something else that is broken? Note it for the owner; don't widen the scope.

### Rough conditions

At Normal and High, try these yourself before the review. At Low, the [checklist](../../../docs/sdlc/testing.md#checklist-for-a-low-change) replaces them. Write down the result of each line that applies, for the reviewer and the PR:

1. A slow answer, and one that never comes. Being offline is a different case.
2. Closing, reloading or going back halfway.
3. Doing it twice quickly, and in a second tab.
4. Browser storage that is full or refuses.
5. The largest realistic amount of data.
6. Every other screen that shows the same data.
7. Focus, and whether each message is in view at 360 px wide.
8. For each promise in the brief: break the code once and see a test fail. A stand-in must answer like the real server.
9. Every document that states the same fact, including the privacy page.

## 3. Review

Pick the [review level](../../../docs/sdlc/testing.md#how-much-review-a-change-needs) from the changed files.

**Low:** go through its [checklist](../../../docs/sdlc/testing.md#checklist-for-a-low-change) yourself, then step 5.

**Normal and High:** run the `ux-reviewer` agent with **only** the brief, the branch, the worktree and your results for the rough conditions. Name the level, but don't explain your choices, name weak spots or suggest a verdict. If you can't start an agent, ask for a separate session to do the review with that agent's instructions. Never review your own work instead at these levels.

## 4. Fix

Fix every blocker and should-fix item; testing.md says when the reviewer takes [a second look](../../../docs/sdlc/testing.md#how-much-review-a-change-needs). Minor items: fix them or list them. After two rounds without agreement → **stop** and show the owner both views.

## 5. PR

When the change is [ready to push](../../../docs/sdlc/testing.md#how-much-review-a-change-needs), push and open the PR, by the [rules for pushing](../../../docs/sdlc/branching-and-prs.md#pushing).

- Put in the PR [what testing.md asks for](../../../docs/sdlc/testing.md#which-checks-a-change-needs), and at Normal and High your results for the rough conditions. A check that the change needs was skipped, and you can't run it? **Stop** and tell the owner why.
- Tidy the commits; follow the [PR template](../../../.github/PULL_REQUEST_TEMPLATE.md). Push the `claude/` branch once.
- [Scan everything that becomes public](../../../CLAUDE.md#working-alongside-other-sessions) before you push, and the PR title and description before you create or edit the PR. A push check doesn't see those two, so run its text mode on them if this machine has one (the `pre-push` hook names the script); otherwise reread them. If a push check blocks the push, reword.
- Fix CI errors without asking.
- Wait until CI is [green](../../../docs/sdlc/testing.md#the-full-set-runs-on-github).

## 6. Accept and merge → stop

Once CI on the PR is green, browser tests included, give the owner in one message:

- screenshots of the changed screens, phone and desktop
- what changed, in a few lines, and the review level; for Low also the checklist's result
- known limits, open minor findings, any needed check that was skipped with their OK, and any test that failed and then passed
- up to five things to try, and the offer to put the branch on UAT for that
- for a new migration: that UAT, or the merge without UAT, makes it [final](../../../docs/sdlc/migrations.md#when-a-migration-is-final)

**UAT** is their choice; don't wait for an answer. If they want it, it comes before the merge, with [`pnpm uat`](../../../docs/sdlc/release-and-deploy.md#putting-a-branch-on-uat-pnpm-uat). Run the line that `check` prints unchanged. If it refuses, solve the reason and ask again with the new line. Report the result, and the `pnpm uat back` line.

**Merge** with `pnpm land`, as the [merge policy](../../../docs/sdlc/branching-and-prs.md#merge-policy) says, also for the extra look at a PR with migrations. Run the line that `land:check` prints unchanged. If the owner refuses, stop and ask what they want changed or tried first.

After the merge:

- Give the owner what this change adds to the next production upgrade: migrations, new or changed settings, jobs to run by hand. Say "nothing" if there is nothing.
- [Clean up](../../../docs/sdlc/branching-and-prs.md#several-prs-in-flight) the dev slot, worktree and branch you created.
