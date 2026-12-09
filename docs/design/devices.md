# Garmin companion — pairing, device API, course contract

Concrete design for [FR-D1/FR-D2](../requirements/devices.md); the why is [ADR-0043](../adr/0043-garmin-companion-app.md). Code: `apps/api/src/devices/`, wire shapes in `packages/shared/src/devices/`, the Account page section in `apps/web/src/features/devices/`.

## 1. Pairing (RFC 8628 device-code flow)

```
device                         API                              user (signed in)
  │ POST /device/v1/pair {model} │                                     │
  │ ───────────────────────────▶ │ device_pairings row (10 min)        │
  │ ◀── {userCode, deviceCode,   │                                     │
  │      expiresIn:600, interval:5}                                    │
  │ shows XXXX-XXXX              │   POST /devices/approve {userCode, name}
  │                              │ ◀───────────────────────────────────│
  │ POST /device/v1/token {deviceCode}  (every 5 s)                    │
  │ ───────────────────────────▶ │ pending → {status:"pending"}        │
  │                              │ approved → delete pairing, insert   │
  │ ◀── {status:"ok", token}     │   device_tokens row (hash) — once   │
  │ Authorization: Bearer token on every device request                │
```

- **Secrets.** `deviceCode` and the token are 256-bit random (base64url); only their SHA-256 is stored (`device_pairings.device_code_hash`, `device_tokens.token_hash`). A fast hash is enough for high-entropy secrets.
- **User code.** 8 letters from the RFC 8628 consonant alphabet (`BCDFGHJKLMNPQRSTVWXZ`, 20⁸ ≈ 2.6·10¹⁰), shown as `XXXX-XXXX`, unique among live pairings. `normalizeUserCode` accepts lower case, spaces and a missing dash. Guessing is bounded by the 10-minute life and the approve rate limit (10/min).
- **Poll answers** are always HTTP 200 with `status` `pending` | `expired` | `ok` (+ `token`): the Connect IQ phone relay does not reliably hand an error response's body to the app, so RFC 8628's `authorization_pending` / `expired_token` travel in the body. A spent, unknown or expired device code is `expired`; the token is returned once (the pairing row is deleted in the same transaction that inserts the token).
- **Clean-up.** Expired pairings are deleted whenever a new pairing starts. Revoking sets `device_tokens.revoked_at` (the row stays for the record).
- **Rate limits** (Valkey-backed `ThrottlerGuard`, per client IP): pair 10/min, token 30/min, approve 10/min.

## 2. Endpoints

| Method + path | Auth | CSRF | Notes |
| --- | --- | --- | --- |
| `POST /device/v1/pair` | public | — | `{ model? }` → `PairResponse` |
| `POST /device/v1/token` | public | — | `{ deviceCode }` → `TokenResponse` |
| `POST /devices/approve` | session | yes | `{ userCode, name }` → 204; 404 unknown/expired/used code |
| `GET /devices` | session | — | `DeviceSummary[]` (active only) |
| `DELETE /devices/:id` | session | yes | Revoke; 404 if not the user's |
| `GET /device/v1/tours` | device bearer | — | `{ v: 1, t: [[id, name, meters, caches], …] }`, newest first, ≤ 30 |
| `GET /device/v1/tours/:id/course.fit` | device bearer | — | `application/vnd.ant.fit`; 404 unknown tour / no course service |

The device API is versioned (`/device/v1`) because installed device apps update slowly; v1 stays backward-compatible. Payloads are flat arrays with short keys: the relay turns JSON into a binary object form whose size scales with objects and keys (ADR-0043 §5). Stage 0 measured a hard relay limit between 16 and 24 KB on both target devices; the tour list for 30 tours is ~1–2 KB.

## 3. Device names

`deviceNames()` (in `device-tours.service.ts`) gives every tour of the user a name of at most 16 characters, computed over **all** their tours (oldest first) so a name never depends on the list cut:

1. `placePart(name)`: drop distance tokens (`8.3 km`, `10km`), cache-count tokens (`12 caches`, `15c`, `40cal`) and separators (`—`, `·`, `-`, `_`, …).
2. Cut it to 11 characters in the middle (`Bospark noordoost` → `Bospa…doost`) — tours in one place usually differ at the end.
3. Append the measured distance (`6.2k`; `12k` from 10 km).
4. A name already taken by an older tour gets `·2`, `·3`, …

The FIT course is named the same, so the app finds its download among the courses already on the device by name.

## 4. Course contract (FIT course service)

FIT files are produced by an **optional, separate** course service (outside this repository; it uses Garmin's FIT SDK under its own licence — ADR-0043 §6). This repository owns the HTTP contract and the geometry (`course-geometry.ts`):

```
POST {FIT_COURSE_SERVICE_URL}/course.fit
Content-Type: application/json
{ "name": "Wageningen 8.3k",
  "points": [[lng, lat, distanceM], …],               // ≤ 600, distance cumulative from 0
  "coursePoints": [{ "name": "GC12345", "lng": …, "lat": …, "distanceM": … }, …] }
→ 200 application/vnd.ant.fit
```

- **Path:** the stored plan's polyline, Douglas–Peucker thinned from 2 m tolerance upwards until ≤ 600 points (a FIT record is ~17 bytes → ≤ ~10 KB).
- **Course points**, one per cache in tour order: with the plan's per-leg metres, at the cumulative leg distance scaled to the drawn path's length (legs include the walk back to the car); without legs (solver plans), at the route's **first close pass** (≤ 40 m, projected onto the segment) after the previous cache, else the nearest point — so a loop that ends where it started doesn't pull early caches to the finish.
- `FIT_COURSE_SERVICE_URL` unset → the client reports disabled and the route answers 404; a service error or timeout (10 s) is logged and answered 404.

## 5. Data

`device_tokens` (`1788000000000`) and `device_pairings` (`1788000000001`) — see [data-model.md](data-model.md#device-tokens-and-pairings-fr-d1).

## 6. Tests

- Unit: course geometry (thinning, leg-based and fallback placement), device names, user-code normalisation.
- Integration (PostGIS): the pairing lifecycle (pending → approve → token once → spent), refusals (unknown/expired/approved codes), the guard with active/revoked tokens, owner scoping of the tour list and course, 404 without a course service. DI wiring spec for the module slice.
- E2E (`device-pairing.smoke.spec.ts`): pair through the API as the device does, approve on the Account page, use the device API, revoke.
- Inventories: `public-inventory.spec.ts` (pair, token) and `machine-auth-inventory.spec.ts` (tours, course.fit).
