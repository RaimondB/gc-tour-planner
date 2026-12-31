# Frontend (React + Vite)

- **State.** TanStack Query for all server state. Local component state with `useState` / `useReducer`; **no** global store (Zustand/Redux) unless a concrete pain point appears.
- **Map.** A single `MapView` component wraps MapLibre. Layers (cache markers, landuse polygons, tour polyline, parking marker) are independent feature components that read query state and push sources/layers to the map ref. maplibre-gl 6 is ESM-only (namespace-import it: `import * as maplibregl`) and **requires WebGL2** — a browser without it gets no map. Its worker URL can't be discovered inside a bundle, so `MapView` imports it with Vite's `?worker&url` and calls `setWorkerUrl()` before creating any map; the worker ships as a hashed asset the SW precaches, so the map still starts offline. Drop that call and the production build renders a blank map while `pnpm dev` keeps working.
- **Filter sidebar.** Owns the filter form state; pushes to the URL search params (so refresh and sharing preserve view). Debounced; calls `GET /caches` and `POST /tours/plan` via the generated client.
- **API client.** Generated from NestJS OpenAPI via `openapi-typescript-codegen` at build time. Never hand-write fetch calls.
- **Auth (M6).** Session cookie (httpOnly, `SameSite=Lax`) set by the API on login; an `AuthProvider`/`useAuth` reads `GET /auth/me` to know the current user. `api.ts` sends `credentials: "include"` and echoes the `csrf` cookie as `X-CSRF-Token` on mutations; a central 401 handler redirects to `/login`. No tokens in localStorage.
- **Routing (M6).** TanStack Router (first router in the app) splits public routes (`/login`, `/register`, `/shared/:slug`) from the protected app (today's `App.tsx` becomes the `/` route). See [design/auth-and-sharing.md](../design/auth-and-sharing.md).
- **PWA (FR-W1–W4, [ADR-0028](../adr/0028-pwa-installability-offline-and-native-share.md)).** `vite-plugin-pwa` + workbox produce a manifest + service worker at build time; the SW precaches the app shell and registers with a `prompt`-strategy update toast. Runtime caching is `NetworkOnly` for `/api/*` except the saved-tour reads, which use `NetworkFirst` so a previously-opened tour renders offline. nginx serves `sw.js` / `manifest.webmanifest` with `Cache-Control: no-cache` (the hashed asset rule would otherwise pin a stale SW). A per-tour WebP **map snapshot** is captured client-side and stored as a `bytea` column (`PUT/GET /tours/:id/preview`), used as the list thumbnail. Offline the live map stays, with a plain background where the browser has none. Self-hosted icons, no CDN.

## Offline resilience & lifecycle ([ADR-0029](../adr/0029-frontend-offline-resilience-caching-and-state.md))

Hard rules learned shipping the PWA; the full rationale + incident list is in
[ADR-0029](../adr/0029-frontend-offline-resilience-caching-and-state.md), and a
fast agent checklist in the [`frontend-pwa-offline`](../../.claude/skills/frontend-pwa-offline/SKILL.md) skill.

- **Connectivity is a first-class app state.** One authoritative probe
  (`GET /api/health`) lifted into a `ConnectivityProvider`/`useOnline` context;
  an offline indicator + banner; online-only actions disabled with a reason;
  view/open/export of an already-loaded tour and marking finds stay available.
  Offline means three failed probes in a row (FR-W4), so `online` can be true
  for a while without a connection: every action needs a message for when it
  fails. A mutation fails at once when the browser has no network
  (`networkMode: "always"` in `lib/query-client.ts`) instead of being sent later.
  With a signal that dies unnoticed the request hangs: `withAnswerLimit`
  (`lib/answer-limit.ts`) gives it up after 15 s, for finds and for the changes in
  My Tours. Without an answer the server may still have made the change. At the
  first good probe after a failed one `reloadFailed` loads again what is on screen
  and ended in an error; `useTimesBack` tells who has something else to do again
  (sending finds, loading My Tours after a failed change).
- **Finds have one list per account, above the router** (FR-W8). `FindsProvider`
  (`features/finds`, inside `AuthProvider`, around `TourSessionProvider`) takes
  every mark, online too, keeps it in IndexedDB until it is sent, and is the only
  place that refreshes after a find. The map, the open tour and the ad-hoc walk
  read from it; it knows none of them. The account is confirmed with the server
  first, through `GET /auth/me/`, with the slash, which is network-only. Don't add
  that path to a runtime cache.
- **The ad-hoc walk has one owner above the router** (FR-W6, ADR-0040). `WalkSessionProvider` (inside `LocationProvider`) holds the active walk as one record in IndexedDB (`lib/walk-store.ts`), written on every action through a pure reducer (`walk-session.ts`). The server is stateless, so each replan sends the whole record. Finds go on the account's list above. Pure, unit-tested helpers decide when to replan (`replan-trigger.ts`), guard the deadline offline (`deadline-guard.ts`) and calibrate pace and visit time (`calibration.ts`). `App` only owns whether the start form is open and the map-picked return point; Walk mode swaps the command panel's content and hides the planner overlays.
- **The opened tour has one owner above the router.** `TourSessionProvider`
  (mounted around the router) owns "which saved tour is open" + its data —
  persisted id in `localStorage` for the account, full detail mirrored to **IndexedDB**
  (`lib/tour-cache.ts`), React Query for the fetch. Transitions are explicit
  (`openTour`/`closeTour`), persisted on **intent**. This replaced scattered
  `useState` + racing mount effects + router-history transport that lost tour
  context offline. (Scoped providers like this are not the banned global store.)
- **The found clusters and the unsaved tour have one owner above the router**
  ([FR-T22](../requirements/tour-planning.md)). `PlanningSessionProvider`, inside
  `TourSessionProvider`, holds them and runs the search and plan requests, so
  these finish when the map page is gone. The state changes only in named steps
  of a pure reducer (`features/planning/planning-session.ts`): *clusters found*,
  *plan ready*, *tour opened*, *renamed*, *deleted*, *cleared*. An answer counts
  only while its request is still the one waited for. Pages open a saved tour
  through `usePlanningSession().openTour`, which also decides what happens to an
  unsaved one. It is in **memory only**, per account: a change of account clears
  it in the same reset as the other account data (`subscribeCurrentAccount`), and
  so does a reload.
- **Auth status never derives from connectivity.** An errored `/auth/me` keeps
  the last-known user (cold-start offline restore); only a clean `401 → null`
  signs out. A probe flipping `online` must not flip identity.
- **SW navigation fallback excludes every origin/edge path:**
  the list is `NAVIGATE_FALLBACK_DENYLIST` in
  [lib/pwa-config.ts](../../apps/web/src/lib/pwa-config.ts), such as `/api/*`,
  `/cdn-cgi/*` (the Cloudflare Access callback) and every address of a file.
  Stable-named assets are `no-cache` (never
  `immutable`); PWA icon changes bump a `?v=N` on the manifest `src`s because the
  installed WebAPK is keyed on the URL.
- **MapLibre ops are `ready`-gated and lifecycle-safe**, and the router has a
  recoverable `defaultErrorComponent` (Reload / Try again + stack) so a transient
  render error is never a dead end.
