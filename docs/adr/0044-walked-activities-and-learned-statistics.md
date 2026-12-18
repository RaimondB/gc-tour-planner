# ADR-0044 — Walked activities: import, actual route, learned planning statistics

- **Status:** Accepted (2026-12-09)
- **Date:** 2026-12-09
- **Deciders:** Raimond Brookman (owner)
- **Requirements:** [FR-A1–FR-A4](../requirements/activities.md)
- **Related:** [ADR-0045](0045-privacy-policy-consent-and-data-deletion.md) (privacy policy, consent, deletion — a prerequisite), [ADR-0037](0037-location-awareness-and-follow-mode.md) (location privacy — amended here), [ADR-0039](0039-route-profiles.md) (route profiles), [ADR-0043](0043-garmin-companion-app.md) (Garmin companion, private FIT service), [ADR-0042](0042-pwa-share-target-gpx-import.md) (file import from the phone)

## Context

A plan's timing rests on numbers the user guesses in a route profile: walking speed (`walkingKmh`), minutes per cache (`visitMinutes`, `visitMinutesByType`, `alStageVisitMinutes`) and the tool bonus. When they're off, a tour runs late or leaves time unused, and the ad-hoc walk's deadline guard (FR-T18) is only as good as these numbers.

The user already records every walk on a Garmin device. That recording holds what the profile guesses at: how fast they actually walk, and how long they actually spend at each cache. It also shows where the walk deviated from the plan.

Where a recording can come from:

- **GPX export** — Garmin Connect (web) exports any activity as GPX: a track with timestamps. Plain, open format.
- **FIT file** — the device's own recording (`GARMIN/Activity/*.fit` over USB, or Garmin Connect's "Export original", a zip with the FIT). Decoding FIT uses Garmin's FIT SDK, whose licence keeps it out of this GPL repository (ADR-0043 §6).
- **Garmin's Activity API** — partner approval only; not a dependency (ADR-0043).
- **The GCTP device app** — once it navigates itself (ADR-0043 mode A) it can send its own compact track with exact Found/DNF times.

ADR-0037 says the user's position is **never stored on the server**. An imported walk is exactly a stored position history, so this ADR amends that rule for one explicit case.

## Decision

### 1. Import a walk explicitly, as a file, linked to a saved tour

The user uploads a walk — on a saved tour ("Import walk") or from a Walks list — as **GPX** (parsed here) or **FIT / Garmin's zip of the original FIT** (decoded by the private Garmin FIT service, the one that makes courses: `POST /activity.json` → timestamped points). Without the private service, FIT uploads are refused with "export the activity as GPX"; GPX always works. Later sources plug into the same pipeline: the phone's share target (ADR-0042) and the device app's own recording (mode A).

At import GCTP suggests the saved tour the walk belongs to (the tour whose route the track follows most, walked on or after its save date); the user confirms or picks another.

**A walk that matches no tour becomes a saved tour, marked *ad hoc*.** Its route is the walked track, its caches are the user's caches the track actually visited (same visit rule as §3), in visit order, its start is where the walk began, and it is named like a planned tour (place + distance). `tours.origin` records `planned` or `adhoc`; the Saved tours list and tour view show an **Ad hoc** badge. So every walk belongs to exactly one tour.

### 2. Store the thinned track and its statistics — only with consent, owner-only

An `activities` row (the API already has a `walks` module for the ad-hoc walk replan) holds the owner, the linked tour, start/end time, the source, the track **thinned** (time-aware, a point every ~5 s or ~10 m) as timestamped points plus a geometry for the map, and the computed statistics (JSON, versioned by `statsVersion` so they can be recomputed when the method improves). The uploaded file itself is not kept.

**Amendment to ADR-0037:** positions are still never collected implicitly; a walk the user **explicitly imports** is stored, visible only to its owner, never part of a shared tour or any other view, never logged, and deleted with one action (or with the account).

**Consent ([ADR-0045](0045-privacy-policy-consent-and-data-deletion.md)):** storing walks needs the user's separate, explicit opt-in — given on the first import after a plain summary of what is stored and why, recorded with the policy version, and withdrawable at any time on the Account page. Withdrawing deletes **all** stored walks at once and stops further imports until consent is given again. Without consent no walk is stored.

### 3. Statistics: pure, deterministic functions over track + tour

- **Clean:** drop points that imply impossible walking speed (> 8 m/s) and the GPS warm-up drift at the start.
- **Cache visits:** for every cache on the linked tour (for an ad-hoc walk: every cache of the user within 40 m of the track) (its stored location — the solved coordinate when solved), a visit is the time from the first track point within **40 m** to the last point within 40 m, merging re-entries less than 5 minutes apart. Under 30 s inside the radius = passed, not visited. The import review lets the user mark each cache **found / DNF / skipped** (prefilled from the user's finds where known). **Every visit counts towards search time, whatever its outcome** — a DNF costs walking time just like a find. The outcome is kept so the statistics can also show found and DNF separately (DNFs typically take longer).
- **Walking speed:** distance over time on **moving** stretches — outside cache visits and outside stops (speed < 0.5 m/s for ≥ 60 s) — reported as a median over ~1 km windows, so one long coffee stop or a sprint doesn't skew it.
- **Plan vs walked:** walked distance and time against the plan's, per leg where the plan has legs; extra distance (detours); caches visited off-plan.

### 4. Learned values are suggestions the user applies

Over the user's walks (most recent first, up to 20), GCTP suggests profile values with the evidence behind them — e.g. *walking speed 4.6 km/h (8 walks)*, *Traditional 6 min (31 visits)*, *Multi 14 min (5 visits: 4 found, 1 DNF)*, *Adventure Lab stage 3 min (22)* — using medians over **all visits** (found, DNF or otherwise) and only once there is enough data (≥ 3 walks for speed, ≥ 3 visits per cache type), with the found / DNF split shown as evidence. In the route-profile editor the user applies a value with one press (or edits it). The planner never changes silently. Statistics are per user, not per profile: tours have not recorded which profile planned them; from now on a saved tour records its profile, so suggestions can later be narrowed to walks of one profile.

### 5. Walks live in Saved tours

There is no separate walks page. The Saved tours list shows per tour whether and when it was walked (*walked 2×, last 6 Dec*) and the **Ad hoc** badge; a tour's view shows its walks — the walked track on the map next to the planned route (distinct style), the visit time and outcome at each cache, and the plan-vs-walked totals — with import and delete there. Deleting a tour deletes its walks (the confirmation says how many). An ad-hoc tour is derived from the user's location history, so withdrawing the walks consent deletes ad-hoc tours together with all walks.

## Consequences

**Good**
- Profiles converge on the user's real pace and search times; plans and the walk deadline guard get more accurate.
- The planned-vs-walked view shows where routes go wrong (closed paths, detours), useful for the planner too.
- One pipeline for every future source (share target, device app).
- Walks done without a plan (ad-hoc walks, spontaneous outings) still end up as saved tours, so they can be repeated, shared or planned again.

**Costs and risks**
- A stored location history: a privacy surface (owner-only, deletable, never shared or logged; ADR-0037 amended).
- GPS noise and cache-coordinate offsets blur visit detection; the found/DNF review and medians limit the damage; parameters (40 m, 5 min, 30 s) are tunable and versioned with the stats.
- FIT import depends on the private service; GPX is the portable fallback.
- Statistics are per user until tours record their profile.

## Alternatives considered

- **Garmin's Activity API** (automatic sync): partner approval required — the same block as the Courses API.
- **Statistics only, no track stored:** smaller privacy footprint, but no later planned-vs-walked view and no recomputation when the method improves. The owner chose track + statistics.
- **Auto-updating profiles:** plans would drift without the user seeing why; suggestions keep the user in control.
- **An own FIT decoder in this repository:** same licence question as the encoder (ADR-0043); the private service already exists.
- **Search time from the user's logged find time:** geocaching.com logs carry a date, not a time — not precise enough.

## Implementation notes (stage 1, GPX import)

Built as designed in [design/activities.md](../design/activities.md), with three refinements found while building it:

- **Stops** are runs that stay within 15 m of where they began for ≥ 60 s — the same "< 0.5 m/s for a minute", measured over the whole minute: GPS wanders a few metres around a standing walker, so the hop-by-hop speeds of §3 never drop below 0.5 m/s.
- **Tour matching** uses route overlap only, no date rule: tours are often saved, or saved again, after the walk.
- **Saved tours recording their route profile** (§4) moves to stage 3, where the suggestions use it.
- **Outcomes come from later syncs**, not from the import dialog (owner decision, 2026-12-13): walked past → skipped; found by a sync after the walk → found; cache data refreshed after the walk without a find → skipped; otherwise *not synced yet*. A DNF never arrives by sync, so it stays a hand-set outcome, and any hand-set outcome wins. *Amended 2026-12-14 (owner):* a refreshed cache still unfound after a stop of 2 minutes or more is a DNF, not skipped: a long stop was a search. Resolved on read, so no job revisits walks; see [design/activities.md § Outcomes](../design/activities.md#outcomes).
