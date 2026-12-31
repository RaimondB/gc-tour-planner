## Summary

What does this PR change? Keep it to a few bullets.

## Motivation

Why now? Link the issue this closes:

Closes #

## Approach

Brief description of how. Call out anything non-obvious. If this touches an ADR-level decision, link the new or amended ADR.

## Roadmap

Which milestone (M1–M8 in [docs/requirements/roadmap.md](../docs/requirements/roadmap.md)) does this contribute to?

## Docs checklist

Docs and code change together — see [docs/sdlc/docs-policy.md](../docs/sdlc/docs-policy.md). Tick everything that applies, or pick the last option and explain.

- [ ] Updated `docs/requirements/<area>.md` for any user-visible change
- [ ] Updated `docs/design/` or `docs/architecture/` for any structural change
- [ ] Updated [docs/requirements/roadmap.md](../docs/requirements/roadmap.md) if milestone scope or status changed
- [ ] Updated [docs/PLANNER_TUNING.md](../docs/PLANNER_TUNING.md) for any new / changed `PLANNER_*` env knob
- [ ] Added or updated an ADR (`docs/adr/NNNN-...md`) if a design decision changed
- [ ] Updated [CLAUDE.md](../CLAUDE.md) if agent guidance changed
- [ ] Alters what users can do? Looked at the public [welcome page](../docs/design/frontend.md#the-welcome-page) (`/welcome`), and changed a line, replaced a picture, or left it alone because all of it is still true
- [ ] Stores a new kind of personal data, or changes why? Updated `/privacy` (`PrivacyPage.tsx`), bumped `PRIVACY_VERSION`, listed new user tables in `personal-data.ts`; consent-based data registers a purge ([ADR-0045](../docs/adr/0045-privacy-policy-consent-and-data-deletion.md))
- [ ] PWA/caching change? Followed [ADR-0029](../docs/adr/0029-frontend-offline-resilience-caching-and-state.md): SW `navigateFallbackDenylist` covers new origin/edge paths; stable-named assets stay `no-cache`; bumped `?v=N` on manifest icon `src`s for any icon byte change
- [ ] No docs change needed (explain): <why>

## Verification

- [ ] The checks [this change needs](../docs/sdlc/testing.md#which-checks-a-change-needs) ran on the final version, with nothing failed, and [what taking in `main` later needs](../docs/sdlc/branching-and-prs.md#what-to-test-after-taking-in-main) ran after it; the row and the `pnpm verify` summary are pasted below
- [ ] The [affected browser tests](../docs/sdlc/testing.md#affected-browser-tests) passed locally on the same version and are named below, or the change affects none. GitHub runs the full set on this PR
- [ ] It had the review [its level](../docs/sdlc/testing.md#how-much-review-a-change-needs) asks for: Low / Normal / High. For Low, the checklist's result is pasted below
- [ ] Normal or High: the results for the [rough conditions](../.claude/skills/feature/SKILL.md#rough-conditions) are pasted below
- [ ] The review, or for a Low change the builder, answered the [questions about misuse](../docs/sdlc/security-testing.md#questions-about-misuse), or they don't apply. A weakness that production still has goes to the owner, never in this PR
- [ ] Bug fix: the repro test was written first and seen failing on the pre-fix code (name it + paste the failure line below)
- [ ] No Groundspeak icons added; OSM attribution preserved on any map view changed

Paste the `pnpm verify` summary here, and name the browser tests you ran with their result.

## Notes for reviewer

Anything specific you want a second pair of eyes on, alternatives you considered, or follow-ups that intentionally stay out of scope.
