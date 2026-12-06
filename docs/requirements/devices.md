# Garmin companion devices (FR-D\*)

Navigate saved tours on a Garmin watch or outdoor handheld without the phone screen on: the GCTP device app pairs once with the user's account, lists the saved tours and starts one as a **native Garmin course**. Design: [design/devices.md](../design/devices.md). Decision record: [ADR-0043](../adr/0043-garmin-companion-app.md). The device app itself and the FIT course service live outside this repository (ADR-0043 §1, §6); this repository owns pairing, the device API and the course contract.

- **FR-D1 (device pairing).** A device pairs with a user's account by the device-code flow of RFC 8628:
  1. The device asks to pair (`POST /device/v1/pair`, no credential) and shows a short **user code** (`XXXX-XXXX`, consonants only), valid for 10 minutes.
  2. The signed-in user enters the code on **Account → Garmin devices** and names the device. Codes are matched case- and dash-insensitively; an unknown, expired or already-approved code is refused with one message.
  3. The device polls (`POST /device/v1/token`, every 5 s) and, once approved, receives a **per-device bearer token** exactly once; the device code is then spent.
  4. Tokens are stored only as a SHA-256 verifier, carry the scope `device:tours:read`, and are **listed** (name, paired, last used) and **revocable** per device on the Account page; a revoked token is refused at once and the device app returns to pairing.
  5. Pair, poll and approve are rate-limited. `pair` and `token` are `@Public()` (pre-auth by nature) and in the FR-P11 inventory; neither reveals anything about a user.
- **FR-D2 (saved tours on the device, native course).** With a device token, the device can:
  1. **List** the user's saved tours (`GET /device/v1/tours`), newest first, at most 30, as compact rows `[id, name, meters, caches]`. Owner-scoped like every tour read.
  2. **Download a tour as a native FIT course** (`GET /device/v1/tours/:id/course.fit`): the route (thinned to ≤ 600 points so it fits the phone relay) and one **course point per cache** (named with the GC code) at its distance along the route, in tour order. The device's own course navigation then alerts at each cache. When no course service is configured (`FIT_COURSE_SERVICE_URL` unset) or it fails, the route answers 404 and nothing else changes.
  3. **Names are short and distinct.** A device shows at most 16 characters: the tour name's distinguishing part (stats and separators removed, the middle cut so both ends survive) plus the measured distance (`Wageningen 8.3k`, `Bospa…doost 6.2k`); newer tours that would collide get `·2`, `·3`. The native course carries the same name.
  4. Device routes are bearer-only (`@MachineAuth()` + the device guard, no session, no CSRF), listed in the machine-auth inventory, and reached through the edge's path bypass for `/api/device/*` (ADR-0043 §7).
