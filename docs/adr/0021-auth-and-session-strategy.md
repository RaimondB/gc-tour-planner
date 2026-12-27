# ADR-0021 — Authentication & session strategy

- **Status:** Accepted
- **Date:** 2026-06-06; decision 5 amended 2026-12-25, decisions 2 and 4 amended 2026-12-26, decisions 3 and 5 amended 2026-12-27
- **Deciders:** Raimond Brookman (owner)

## Context

M6 turns gc-tour-planner from a single-stub-user app into a real multi-user one. Today every request is attributed to a `dev@gctp.local` user by `DevUserMiddleware` (`apps/api/src/auth/dev-user.middleware.ts`), which throws under `NODE_ENV=production`. The `users` table already exists (`password_hash` nullable, unused), and per-user isolation is already enforced in every repository via `owner_id`. What's missing is the layer that authenticates a real user and populates the request user.

The requirement ([FR-P4](../requirements/persistence-sharing.md)) calls for email+password **and** Google OAuth, with the session in an httpOnly `SameSite=Lax` cookie plus CSRF. The open question is the **session model**, because Valkey is already a load-bearing dependency ([ADR-0004](0004-valkey-over-redis.md)) and that changes the trade-off the original wording assumed.

## Decision

1. **Passwords:** argon2id via the `argon2` package (MIT), tuned to ~50–100 ms on target hardware. Chosen over bcrypt for memory-hardness.
2. **Session model:** server-side sessions stored in **Valkey**, keyed by an opaque id carried in an httpOnly, `SameSite=Lax`, `Secure` (prod) cookie. Rationale: instant logout/revocation (FR-P6) and "log out everywhere" come for free; the per-request cost is one Valkey read, and Valkey is already in the hot path for login throttling. This supersedes FR-P4's original "JWT in httpOnly cookie" wording — there is **no** sessions table in Postgres. The stateless-JWT-in-cookie alternative is recorded below; the cookie + CSRF + guard surface would be identical, only the guard's verify step differs. Using the app renews the session on the server. Without use, a session ends after 30 days, and in any case after 6 months. Its cookie is set once at sign-in, for 6 months.
3. **CSRF:** double-submit cookie. A non-httpOnly `csrf` cookie is echoed in an `X-CSRF-Token` header on all state-changing methods; `SameSite=Lax` is the primary defense, the token is defense-in-depth. Sign-in and sign-up accept only JSON, so a form on another site can't sign someone in.
4. **Guard:** a global `JwtAuthGuard` replaces `DevUserMiddleware`. Everything is authenticated by default; a `@Public()` decorator exempts the small, enumerated set in [the public-endpoint inventory](../design/auth-and-sharing.md). A dev/e2e bypass stays behind `AUTH_DEV_BYPASS=1`, hard-refused under `NODE_ENV=production`.

   **Amended 2026-12-26 — with the bypass on, a valid session goes first.** A request with a valid session is that session's user, CSRF check included, as without the bypass. Only a request without a session, or with one that ended, is the dev user's. So each browser test can sign up and run as an account of its own. Before, the bypass ignored sessions: all tests were one user, and one test could delete another's tours or walks. Without the bypass nothing changes. Rejected: turning the bypass off for the browser tests (they run against the same stack as local development, which would then need a sign-in too) and a test-only way to choose the user (one more way around the sign-in).
5. **Google OAuth:** authorization-code flow, shipped in M6-α. Links to an existing account by **verified** email, else creates an OAuth-only user (`password_hash IS NULL`). A `state` parameter protects the round-trip. **No Google access/refresh tokens are persisted** — we keep project identity only, reinforcing the "no third-party creds in DB" hard rule. Library preference: lightweight `openid-client` + `jose`; `passport-google-oauth20` (MIT) as fallback.

   **Amended 2026-12-25 — the first Google sign-in confirms the address.** `users.email_confirmed` records whether Google has confirmed an account's email address. An account that Google sign-in creates is confirmed from the start. The first Google sign-in to an existing account whose address isn't confirmed yet confirms it and **resets the earlier sign-in methods**: the password is removed, every session ends, paired devices and approved pairings are disconnected. Caches, tours and walks stay. It happens once per account; a password set afterwards is an ordinary second way to sign in. The app tells the user what was reset. If a step fails there is no session, and the next Google sign-in does the whole reset again. Steps and their order: [design/auth-and-sharing.md §6a](../design/auth-and-sharing.md#6a-the-first-google-sign-in-fr-p5b). Rejected: asking for the old password before linking (someone who forgot it couldn't sign in with Google either) and a confirmation email (needs email infrastructure, still deferred).

   **Amended 2026-12-27.** The return from Google is accepted only in the browser that started the sign-in. A random `state` is kept in an httpOnly, `SameSite=Lax` cookie for at most 10 minutes and must match the one that comes back. This replaces the signed `state`, and `AUTH_SESSION_SECRET` is no longer needed.
6. **Rate limiting:** `@nestjs/throttler` with a Valkey store, per-IP and per-email on `/auth/login` and `/auth/register`, generic errors (no user enumeration).

## Alternatives considered

- **Stateless JWT in cookie (the original FR-P4 wording).** No per-request store hit and trivial replica scaling, but logout/revocation needs a short TTL plus a denylist, and rotating the signing secret invalidates every session. Rejected as the default in favour of Valkey sessions; retained as the documented fallback because the surrounding surface is identical.
- **bcrypt** instead of argon2id — rejected (not memory-hard).
- **Synchronizer-token CSRF** (server-stored per-session token) — rejected; double-submit is stateless and sufficient alongside `SameSite=Lax`.
- **A long-lived dev bypass in production** — rejected; the bypass is gated and refused in prod.

## Consequences

**Good**

- Real multi-user auth with instant logout/revocation and a clean "log out everywhere".
- The `@CurrentUser()`/`AuthUser` contract and every owner-scoped repository are unchanged — M6 swaps only the request-user source.
- OAuth and password users coexist in one `users` table (nullable `password_hash`).

**Trade-offs**

- One Valkey read per authenticated request (cheap; Valkey already required).
- New runtime deps to license-vet and record in [../LICENSING.md](../LICENSING.md): `argon2`, `jose`, `@nestjs/throttler`, `cookie-parser`, `helmet`, and the OAuth library.
- The OAuth client secret becomes a required env knob for Google sign-in (env-only, never tracked) — see [NFR-10](../requirements/non-functional.md).

**Not in scope here**

- Forgot-password / email verification (need email infra) — deferred past M6.
- A real admin role — `/admin/*` is "admin = authenticated" for now, with `users.is_admin` noted as the future hook (FR-P12). _(Since implemented: the `users.is_admin` column + an `AdminGuard` now gate `/admin/*` and the destructive purge route — see [FR-P12](../requirements/persistence-sharing.md).)_
