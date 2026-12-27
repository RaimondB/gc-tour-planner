# ADR-0060 — Modules don't import each other in a circle, and a unit test checks it

- **Status:** Accepted
- **Date:** 2026-12-27
- **Deciders:** Raimond Brookman (owner)
- **Related:** [backend.md](../architecture/backend.md), [repo-layout.md](../architecture/repo-layout.md), [testing.md](../sdlc/testing.md#the-module-rule).

## Context

The code is split into modules: folders in `apps/web/src/features`, `apps/api/src`
and `packages/shared/src`. Nothing kept them apart. Pages that combine many
features lived inside one of them, the base (`lib`) imported the walk feature, and
job payload types lived with the workers. Modules came to import each other in
circles. Then a change in one module can reach all others in the circle, so it is
unclear what to test and review, and two people can't work apart.

## Decision

1. **No circles.** If module A imports module B, B doesn't import A, directly or
   through others. Type-only imports count: they tie the modules together too.
2. **The base stays the base.** `lib` (web), `config`, `database` and `queues`
   (API) and the shared package never import a feature.
3. **A page or panel that combines features gets its own folder,** so that no
   feature depends on it. People check this one in the review; the test can't.

A module is the first folder under `src` or `src/features`; deeper folders belong
to it. Files directly in `src` are the top: they import everything, and no module
imports them.

**The check** is one file, [`module-rule.mjs`](../../packages/config/module-rule.mjs).
A unit test in web, API and shared runs it, with the TypeScript parser that each of
them already has. It leaves out tests, `bench` folders and the API's `src/scripts`.
There is **no list of exceptions**. It also fails when it can't do its work: it finds
no files, or an import it can't follow. And it reports a `vi.mock` of a file that
doesn't exist, because such a test silently runs the real file, which is what
moving a file causes.

`pnpm modules <folder>` uses the same code to print which modules a change in that
folder can reach.

## Consequences

- A circle fails the unit tests, with the files and lines that make it.
- What two modules both need moves to the base, or to a module that both import.
- **Not covered:** a module that writes to another module's tables (the API's
  `activities` removes tours, for example), and calls from web to the API. The
  reach list says so too.
- **Not seen as an import:** a file named with `new URL(…)`, such as the planner's
  worker, and `require(…)`, `import.meta.glob(…)` and imports in JSDoc comments. Of
  these, the checked code uses only `new URL(…)`.

## Alternatives considered

- **dependency-cruiser:** does this and much more, with a configuration of its own.
  Rejected: a new dependency to keep up to date, for a check this small.
- **An ESLint rule for circles** (`eslint-plugin-import`): also a new dependency, and
  it looks at files, not at modules.
- **Only a written rule:** the circles came about while people meant well.
- **Allow the circles that exist and forbid new ones:** a list of exceptions grows.
  Moving a few files removed all of them.
