# Docs policy

Docs and code change together. A PR that ships a behaviour change without a docs change is incomplete.

## The rule

Any PR that adds or changes:

- a functional requirement,
- an external API surface (endpoints, request/response shapes, error semantics),
- an env knob or feature flag,
- a user-visible behaviour,
- a runtime dependency or framework choice,

MUST update the matching file under [requirements/](../requirements/index.md), [design/](../design/index.md), or [architecture/](../architecture/index.md) **in the same PR**.

The [PR template](../../.github/PULL_REQUEST_TEMPLATE.md) has a docs checklist. Skipping it requires an explicit "no docs change needed" justification in the PR body. Examples of legitimate "no docs change needed":

- Pure bug fixes that restore documented behaviour (the doc was already right; code was wrong).
- Internal refactors with no externally-visible effect.
- Test-only changes.
- Comment / typo / formatting changes.

## Where things go

| You're changing                                   | Update                                                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A user-visible feature (FR-\*)                    | The matching `docs/requirements/<area>.md`                                                         |
| What users can do, as pitched to visitors         | The public [welcome page](../design/frontend.md#the-welcome-page) (`/welcome`): change a line in `apps/web/src/features/landing/landing-texts.ts`, replace a picture, or leave the page alone. Most changes leave it alone; what it says must stay true |
| What personal data is stored, or why              | The privacy policy page (`apps/web/src/features/privacy/PrivacyPage.tsx`, `/privacy`) + bump `PRIVACY_VERSION`; add the table to `apps/api/src/privacy/personal-data.ts` ([ADR-0045](../adr/0045-privacy-policy-consent-and-data-deletion.md)) |
| The companion-device integration (pairing, device API, course contract, walk sync) | [requirements/devices.md](../requirements/devices.md) (FR-D\*), [design/devices.md](../design/devices.md), [ADR-0043](../adr/0043-garmin-companion-app.md) when a decision changes — brand-neutral. The device apps' own design (screens, settings, platform specifics) lives with the apps, outside this repository |
| PWA / service-worker / caching behaviour          | [architecture/frontend.md](../architecture/frontend.md) + [ADR-0029](../adr/0029-frontend-offline-resilience-caching-and-state.md) |
| A non-functional property (NFR-\*)                | [requirements/non-functional.md](../requirements/non-functional.md)                                |
| The roadmap (milestone status, scope)             | [requirements/roadmap.md](../requirements/roadmap.md)                                              |
| An API endpoint shape                             | [design/api-surface.md](../design/api-surface.md)                                                  |
| A DB schema                                       | [design/data-model.md](../design/data-model.md) + a migration (see [migrations.md](migrations.md)) |
| An algorithm                                      | The matching file under `docs/design/` (e.g. [tour-planning.md](../design/tour-planning.md))       |
| A new module or backend boundary                  | [architecture/backend.md](../architecture/backend.md)                                              |
| A new background job or queue                     | [architecture/background-and-deploy.md](../architecture/background-and-deploy.md)                  |
| Why we picked X over Y for a non-obvious decision | A new ADR under `docs/adr/`                                                                        |
| An env knob that tunes the planner                | [PLANNER_TUNING.md](../PLANNER_TUNING.md)                                                          |
| Agent / Claude instructions                       | [CLAUDE.md](../../CLAUDE.md)                                                                       |

## Requirement IDs

- Each FR/NFR has a stable ID: `FR-<area-letter><number>` (e.g. `FR-I8`, `FR-T7`) or `NFR-<number>`.
- IDs are append-only — never re-number. If a requirement is removed, leave a one-line tombstone: `~~FR-X3.~~ Removed in M6; see ADR-0009.`
- New IDs claim the next free number in their section. Check the relevant `docs/requirements/<area>.md` for the current max.

## ADRs

Lightweight Nygard format. Write one when a future contributor would reasonably ask "why was X chosen?" — framework, license, algorithm class, replacing a popular tool with a less popular one. Don't write one for naming, formatting, or routine refactors. See [docs/adr/README.md](../adr/README.md) for naming + state conventions.

## No local-setup details (this is a public repo)

Docs, code, comments, configs, and **commit messages** must never disclose the
specifics of where the app is actually deployed. Out of bounds:

- public hostnames / domains, LAN IPs or subnets;
- machine names or hardware specs;
- Cloudflare tunnel IDs, account tags, or similar identifiers;
- names of other services / stacks co-located on the deployment host;
- shared infrastructure the app borrows (proxy networks, etc.).

Write about the architecture **generically** — "the host", "a shared reverse
proxy", "`<app-host>`", "another workload on the host". Secrets and tokens live
only in **gitignored** env files (e.g. `infra/.env`); document them by name in
`*.env.example` with a placeholder, never a real value. When a real value is
genuinely needed to operate the deployment, keep it **outside the repo** (a
local note or the provider dashboard). When unsure, generalize.

This mirrors the CLAUDE.md hard rule; it applies to every contributor and every
AI assistant (`.cursorrules`, `.github/copilot-instructions.md`).

## Why this matters

The previous incarnation of this project drifted: code changed, docs didn't, and within a year nobody could tell which doc was authoritative. The cost of a one-paragraph docs update during a PR is tiny; the cost of trusting stale docs six months later is enormous. This policy keeps docs at the same freshness as the code that imports them.
