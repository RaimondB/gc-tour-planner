# ADR-0046 — Planner settings: the profile for what stays, quick tweaks for what changes per tour

- **Status:** Accepted (2026-12-12)
- **Date:** 2026-12-12
- **Deciders:** Raimond Brookman (owner)
- **Amends:** [ADR-0039](0039-route-profiles.md) (route profiles — the planner no longer edits every setting live)
- **Related:** [FR-T19](../requirements/tour-planning.md), [ADR-0024](0024-reticle-map-interaction.md) (Find step), [ADR-0040](0040-ad-hoc-walk-planning.md) (ad-hoc walk), [ADR-0029](0029-frontend-offline-resilience-caching-and-state.md) (cross-route state)

## Context

ADR-0039 made a route profile hold every planner setting and gave the planner and the profile editor one shared, live form. In use:

- **Settings change by accident.** The planner's side panels hold 13 range sliders between scrollable content. On a phone, a scroll that starts on a slider's track sets the slider to that point; on desktop, a focused number input changes with the wheel. Every change applies to the next plan at once, and the only sign is "modified" next to the profile name — not *what* changed.
- **Settings hide.** Filters behind collapsed sections stay active unnoticed: a landuse filter (`contexts = water`) left in place hid most caches of an area until it was traced.
- **Settings repeat.** Budget and Adventure Labs appear in two steps.
- **Most settings never change per tour.** Cache filters, what makes a walk interesting, visit times, walking speed, parking filters and clustering tuning describe the user's style; only a few things change from one outing to the next.

## Decision

### 1. Two kinds of settings

| Kind | Settings | Where they are changed |
|---|---|---|
| **Profile** — the same for all tours | cache filters (types, Multi subtype, **exclude finds**, include disabled, hide tool caches, solved mysteries only, landuse filter, D/T range, skip caches in saved tours); Adventure Lab keep-together and interleave; what makes it interesting (landuse profile + weight, central-cluster bias, variety, preferred types + weight); time (minutes per cache and per type, per Adventure Lab stage, tool bonus, walking speed, safety buffer); OSM parking filters; advanced tuning | only in the profile panel (§3) |
| **Quick tweaks** — per tour | **search radius**, **distance**, **time available** (or none), **start point** (auto / parking / pick on map), **include Adventure Labs** | directly in the planner (§2); the profile holds their defaults |

### 2. The planner: a profile bar with the quick tweaks

One compact bar, the same in every step, so each setting has exactly one place:

- the active profile as a chip (pick another, **Edit profile**);
- the quick tweaks as **tap controls** — chips for the radius, − / + steppers for distance and time (+ "no limit"), a segmented control for the start point, a switch for Adventure Labs. No sliders and no scroll-sensitive inputs in the planner;
- a one-line **summary of the profile's active filters** ("Traditional · D ≤ 2.5 · Landuse: water") — tapping it opens the profile panel at that section. A filter can no longer be active without being visible.

A step shows only the tweaks it uses (the radius belongs to Find caches; the start point to the tour), but never the same setting in two places. The ad-hoc walk's setup uses the same bar (time available is its duration).

### 3. The profile panel: a slide-in from the right, as a draft

**Edit profile** opens a panel sliding in from the right — beside the map on wide screens, full width on a phone — with every profile setting, grouped (*Which caches*, *What makes it interesting*, *The walk*, *Start & parking*, *Defaults for a new tour*, *Advanced*):

- it edits a **draft**: nothing applies until **Save** (own profile) or **Save as new**; **Cancel** — or closing with unsaved changes after confirming — discards it; system presets can only be saved as a new profile;
- sliders remain only where precision matters, and ignore the wheel; number inputs ignore the wheel too;
- the Account page's profile management opens the same panel.

### 4. Quick tweaks are remembered

The planner keeps the active profile id and the quick tweaks as **overrides** on top of it (`{ radiusM, distanceBudgetMeters, durationMinutes, startPreference, adventuresInclude }`), persisted on the device like the rest of the planner state (ADR-0029: a provider above the router, saved on change), so they survive reloads and new sessions. The effective settings are the profile with the overrides applied.

- **Picking a profile** sets the quick tweaks to that profile's defaults — an explicit choice always wins over remembered tweaks.
- A tweak that differs from the profile's default is marked, with **Reset to profile** (one tap) for all of them.
- Every tweak change shows a short **Undo** toast — one app-level toast, whichever control made the change.
- In the Find step the search circle has a **radius grab handle** (on its east edge): dragging it sets the same radius quick tweak as the radius chips, so it is marked, undoable and reset like them. Only a press that starts on the handle resizes; any other drag still pans to aim (ADR-0024), and the centre stays put. The radius snaps (100 m below 2 km, 500 m up to 10 km, then 1 km) within 0.5–50 km, and is committed on release.
- Saving tweaks as the profile's defaults is deliberate: *Use as profile defaults* in the panel.

## Consequences

**Good**
- Scrolling the planner can't change a setting: the planner has no scroll-sensitive controls, and the profile panel only applies on Save.
- What changes per tour is a tap away; everything else is out of the way but visible as a summary.
- One place per setting; hidden active filters can't happen.

**Costs and risks**
- Changing a profile setting takes the extra step of the panel — intended.
- Existing planner state (a full copy of all settings) migrates: the profile id and the five tweak values are kept; if the rest differs from the profile, the user is offered once to save it as a profile.
- The planner's settings components are split from the panel's; the sections themselves stay shared.

## Alternatives considered

- **Keep the live shared form and add guards** (scroll locks, confirm dialogs): keeps the clutter and the hidden settings; guards on every control are their own annoyance.
- **A lock/unlock toggle on the settings:** one more state to forget; doesn't separate per-tour from fixed settings.
- **Quick tweaks reset to the profile at every new plan:** the owner prefers them remembered; picking a profile is the reset.
- **Exclude finds as a quick tweak:** the owner keeps it in the profile — it describes the user, not the tour.
