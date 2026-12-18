# ADR-0054 — Region coverage map and region requests on the public page

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** Raimond Brookman (owner)
- **Related:** [ADR-0010](0010-unified-osm-refresh.md) (Geofabrik regions), [ADR-0021](0021-auth-and-session-strategy.md) (no outgoing mail yet), [ADR-0045](0045-privacy-policy-consent-and-data-deletion.md) (privacy), [ADR-0050](0050-cache-density-overlay.md) (H3 hexagons)

## Context

A deployment routes, finds landuse and parks only inside the Geofabrik
regions it was built with (`OSRM_REGION(S)`). The public landing page named
those regions in text and sent people who wanted another region to a GitHub
issue: that reaches only GitHub users and can't be counted. The owner wants
the covered area **on a map**, and anyone to **ask for a region by drawing a
circle**, so the next region to host follows demand.

Owner decisions: anyone may ask, without an account; an **email is
mandatory** ("if people don't want to leave an email they are not properly
interested"); a circle is **at most 100 km across**, so requests stay
specific; a circle is refused only when it lies **wholly** inside coverage
(one that starts inside and reaches beyond the edge asks for the part
beyond); the public sees only **aggregated** demand.

## Decision

1. **Coverage = the Geofabrik outlines of the configured regions.**
   `osm-prep` downloads `<region>.poly` (a few KB) for each configured region
   into the OSRM data volume, on every run, removes outlines of regions no
   longer configured, and fetches Geofabrik's index (for the display names).
   The api reads them from `COVERAGE_DIR` at boot and daily into
   `coverage_areas` (made valid, multipolygon). No outline → no coverage on
   the map; requests still work. The outlines are © OpenStreetMap
   contributors, via Geofabrik; the map says so.
2. **Requests are anonymous rows with a mandatory, unverified email.**
   `POST /region-requests` (`@Public()`) takes email, consent, centre and
   radius (5–50 km, checked by the schema and the database). Guardrails:
   Turnstile when configured, 5 attempts an hour per client IP, at most 3
   live requests per email (`409`), and the same email with an overlapping
   circle replaces the old one, so one person can't stack demand. A circle
   wholly inside coverage is refused (`422`). The answer is a **withdraw
   token** (256 bits, stored as its SHA-256), the only way to withdraw
   without an account.
3. **Public demand is aggregated on H3 res-4 cells** (~1 800 km²): per cell,
   the number of **distinct emails** whose circle touches it, cells already
   covered left out, cell outlines computed by the api (the web app has no
   H3 library). No email, circle or centre leaves the api.
4. **No outgoing mail (v1).** The app has no mail transport yet (ADR-0021).
   When a region is added, the admin page lists the requests now (almost)
   covered — at least 90 % of the circle, and more than when it was made —
   as CSV; the operator emails them by hand, once, and then deletes them.
   The address isn't verified, so the email says to ignore it if the reader
   didn't ask. Double opt-in comes with outgoing mail.
5. **Privacy.** Region requests are a consent purpose on `/privacy`:
   kept until the one email, at most 24 months (a daily job purges older
   ones), withdrawable by link. They belong to no account, but requests made
   with an account's email are in that account's data download and deleted
   with the account.

## Consequences

- A new public write endpoint: it is in the normative `@Public()` inventory
  (FR-P11) with the guardrails above. A scripted flood is bounded by
  Turnstile, the IP limit and the per-email cap; fake addresses inflate
  demand only per distinct address, and the operator sees the list.
- Coverage follows the deployment's real configuration with no manual
  step: changing `OSRM_REGIONS` and re-running `osm-prep` updates the map
  within a day (or at the next api start).
- The landing page loads MapLibre only when the coverage section scrolls
  into view, so the page stays light.
- Region names come from Geofabrik's index; without it, from the region
  path (`europe/netherlands` → "Netherlands").
