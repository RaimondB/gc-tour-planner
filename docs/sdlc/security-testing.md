# Security testing

The [questions about misuse](#questions-about-misuse) that a change has to answer, how
we penetration-test gc-tour-planner, and the **go/no-go gates** that must be
green before we remove a Cloudflare protection layer. Read alongside
[ADR-0023](../adr/0023-staged-cloudflare-access-tunnel-removal.md) (why), [ADR-0021](../adr/0021-auth-and-session-strategy.md)
(auth contract), and [auth-and-sharing.md](../design/auth-and-sharing.md) (the
normative public-endpoint inventory).

## Questions about misuse

This is the only place that defines them. They apply when the changed files touch
one of these:

- login, accounts or paired devices
- an address that works without signing in, or that a program calls
- an upload
- a costly calculation, such as finding clusters or planning a tour
- stored personal data
- the setup: `infra/`, the workflows on GitHub, the scripts that start or deploy a stack

A change that touches none of them, such as most web-only changes, skips them.

1. **What if I do this first, in someone else's name?** For example: sign up with their
   address, send their id, or use a code or link meant for them before they do. And what
   do I still have once the real owner arrives?
2. **What if I do this a thousand times, or with the largest input?** Does the rest of the
   site keep answering, and where does it stop me?
3. **What do I see as another account, or without one?** Also when I change something, or
   only learn that it exists.

**Who answers them:** the brief says whether they apply. The reviewer decides it again,
from the changed files, and tries each question on the dev stack as someone who wants to
misuse the change. They report every answer, also when all is well: what they did and
what the app did. A [Low](testing.md#how-much-review-a-change-needs) change has no brief
and no separate reviewer: there the builder does all this and puts the answers in the PR.

- **Another account:** sign up two on the dev stack and use the API with the session of each.
- **Without an account:** the dev stack answers a request without a session as its dev
  user. So look in the code whether the address is `@Public()`, and what its guard refuses.
- **A thousand times:** send them only to the worktree's own dev stack, and take the
  [test lock](testing.md#e2e-tests--playwright) first.

**A weakness that production still has goes to the owner privately.** It never goes into a
PR, a commit, a test name or another file of this public repo. The fix describes what the
app does, not what was possible before.

## Why this exists

Today [Cloudflare Access](../adr/0015-isolated-network-dedicated-cloudflare-tunnel.md)
sits in front of the app and is doing real security work — an unauthenticated
internet client never reaches the API at all. We want to **remove the Access gate**
(M6 auth now handles users) and keep the **option** to later remove the **Tunnel**
too. Each removal shifts defensive work onto the app/host, so each is gated on
evidence: a penetration test plus a fixed checklist.

The test runs against an **isolated, origin-exposed clone** of the prod stack — which
*is* the no-Access/no-Tunnel topology — so one run informs **both** gates with zero
risk to real data.

## The two gates

### Gate 1 — remove Cloudflare Access (keep the Tunnel)
You lose only the identity gate; you keep edge TLS, DDoS/WAF, bot mitigation, and
`CF-Connecting-IP`. **All five must be green:**

1. **Trust-proxy + rate-limit keying.** `trust proxy` set and the throttler keys on
   `CF-Connecting-IP` (not nginx's socket IP). nginx appends the peer address to
   `X-Forwarded-For`, so the API can trust the last hop, and passes `CF-Connecting-IP`
   through: behind the Tunnel it carries the real client address. Without the Tunnel,
   set `TRUST_CF_CONNECTING_IP=0`. *(check-rate-limit.sh)*
2. **bull-board behind auth** — not reachable unauthenticated. *(check-bull-board.sh)*
3. **Admin role-gating** on `/admin/*` + `POST /tours/walking-graph/purge-bogus`
   (add the `users.is_admin` column from FR-P12 + an admin guard). *(check-admin-authz.sh)*
4. **Registration abuse control** — **Cloudflare Turnstile captcha** on
   `POST /auth/register`, verified server-side before account creation (fails
   closed). Enabled when `TURNSTILE_SECRET` + `VITE_TURNSTILE_SITE_KEY` are set —
   both MUST be configured on the target before Access is removed. With the secret
   set, a register without a valid token is refused (400/403); the per-email rate
   limit (defeatable with `user+N@` aliases) is no longer the only barrier.
   *(manual + check-rate-limit.sh; the harness uses Cloudflare's always-passes
   testing keys so seeding still works — see below)*
5. **No exploitable findings** on auth, session, IDOR, CSRF, injection. *(check-idor /
   check-csrf / check-session + ZAP/sqlmap)*

### Gate 2 — also remove the Tunnel (direct origin exposure)
Everything in Gate 1, plus:

6. **On-box TLS + HSTS** (terminator + cert + renewal); throttler keyer switches to a
   trusted `X-Forwarded-For` hop. *(check-headers.sh, + the production-config pass)*
7. **Replace CF DDoS/WAF** — host firewall, app-layer WAF, proxy connection/rate
   limits, fail2ban/CrowdSec.
8. **Origin hardening** — only `80/443` exposed; data tier stays internal.

> Gate 2's host/TLS/WAF specifics (hostnames, certs, firewall rules) stay **out of
> this public repo** ([CLAUDE.md](../../CLAUDE.md)); document them generically here and
> keep real values in the deployment's untracked env/override.

## Stand up the target

The **attack stack**: an isolated compose project, `gctp-attack`, on fresh volumes. It
never shares anything with dev/UAT.

```bash
scripts/pentest/up.sh            # start it; --run also runs every check
scripts/pentest/down.sh --wipe   # remove it with its data
```

Start it only with `up.sh`, not with a `docker compose` command of your own: the checks
refuse a stack that `up.sh` didn't start. It always uses the Docker of this computer, and
no variable of your shell reaches the stack. All worktrees share the one stack, so
`up.sh` replaces what another worktree left there.

The override ([`infra/docker-compose.pentest.yml`](../../infra/docker-compose.pentest.yml)):

- **drops `cloudflared`** (disabled via an unselected profile),
- **publishes `web` → `127.0.0.1:18081`**, its only port, so a scanner hits the real
  same-origin `nginx → api` path directly (the no-CF shape),
- **replaces OSRM by the fake routing service** of the browser tests on GitHub
  ([ADR-0041](../adr/0041-e2e-in-ci-with-fake-osrm.md)): straight lines, so there is no map
  data to download or prepare. The landuse import doesn't run either,
- **sets `TRUST_CF_CONNECTING_IP=0`**, as any deployment without the Tunnel does,
- **sets `NODE_ENV=uat`**; the images say `production` (see [two config passes](#two-config-passes)).

The settings are in [`infra/pentest.env.example`](../../infra/pentest.env.example), and
no other file is read. To try another value, change it there and don't commit that.

Two first-boot gotchas:

- **`migrate` can lose a race on a cold volume.** On the very first boot Postgres
  briefly accepts then restarts during cluster init; the one-shot `migrate`
  (`restart: "no"`) may hit `ECONNREFUSED` and exit 1, which leaves `api`/`web`/`jobs`
  in `Created`. Just start it again — Postgres is healthy by then and migrate succeeds.
- **The published port must be free on the host.** If a host service already holds it,
  `web` fails to bind. Change the port in the override and in `scripts/pentest/target.sh`.

### Two config passes

- **(i) Active-scan pass — `NODE_ENV=uat` over HTTP (default).** Cookies aren't
  `Secure`, so a scanner can drive an authenticated session over plain-HTTP loopback.
  This is the bulk of the work. `AUTH_DEV_BYPASS` stays unset so the real guard runs.
- **(ii) Production-config pass — `NODE_ENV=production` behind a local TLS terminator.**
  Remove the `NODE_ENV` line from the override for this one. A short pass to confirm
  `Secure` cookies, HSTS, and that the API won't start with `AUTH_DEV_BYPASS=1` or
  with the example database password. Front the `web` service with a throwaway
  Caddy/nginx self-signed terminator, or just inspect the raw `Set-Cookie` headers.

## Toolkit

Free/OSS, run-not-bundled (so no GPL dependency-licensing concern):

- **OWASP ZAP** — authenticated active scan + spider. Primary DAST.
- **Burp Suite Community** — manual request tampering (auth, IDOR).
- **nuclei** — security-header/exposure/CVE templates; probe the bull-board path.
- **sqlmap** — confirm the parameterised-Kysely claim on the filter surfaces.
- **`scripts/pentest/`** — the repo's black-box checks for business-logic bugs the
  scanners can't express. See [scripts/pentest/README.md](../../scripts/pentest/README.md).

## Run the scripted checks

```bash
scripts/pentest/up.sh --run
```

This starts the stack from your worktree and tests it in one turn, so no other worktree
can replace the stack in between. The result names the commit it tested.
`scripts/pentest/run-all.sh` runs the checks again on the stack that is there now, and
warns when that was made from another commit than your worktree's.

**When:**

- for a change to login, to an address that works without signing in or that a program
  calls, or to the setup. `pnpm verify` doesn't include them: paste the result in the PR,
- before a production upgrade, on the version that production gets.

**Where:** only on this computer, against the attack stack. Never against UAT or
production: the checks make accounts, fill limits and try to break in. The scripts refuse
every other address, also a dev stack's. They take the
[test lock](testing.md#e2e-tests--playwright) themselves, so start them without it.

Seeds two tenants (A, B) with cross-tenant cache data, then runs every check.
`PASS` = the app behaved securely; `FAIL (finding)` = a defence failed open. The
runner exits non-zero if any finding fired. Map each finding to its Gate item.

## Test matrix

| Area | How | Where |
| --- | --- | --- |
| Rate-limit keying / XFF spoof (Gate 1.1) | scripted + manual | `check-rate-limit.sh` |
| bull-board exposure (Gate 1.2) | scripted | `check-bull-board.sh` |
| Admin authz (Gate 1.3) | scripted | `check-admin-authz.sh` |
| Registration abuse (Gate 1.4) | manual decision + rate probe | runbook + `check-rate-limit.sh` |
| IDOR / owner isolation | scripted | `check-idor.sh` |
| CSRF double-submit | scripted | `check-csrf.sh` |
| Session fixation / replay | scripted | `check-session.sh` |
| Headers / cookies / CORS | scripted | `check-headers.sh` + production-config pass |
| Internal addresses closed from outside | scripted; the web server's rule also in `web-server.integration.spec.ts` | `check-internal.sh` |
| Paired devices: access ends when disconnected | scripted | `check-devices.sh` |
| Paired devices: a pairing and an unused device expire | integration test: 10 minutes and 180 days are too long to wait for | `devices.integration.spec.ts` |
| Uploads: the site answers during a large zip; 100 files an hour | scripted | `check-upload.sh` |
| GPX XXE / XML-bomb | manual payloads vs `scripts/pentest/fixtures/*.gpx` | ZAP / curl |
| SQL injection | scripted ZAP active scan (SQLi rules) on `GET /caches` filters + `POST /tours/clusters` body; `sqlmap` for deeper coverage | `zap-sqli.sh` / sqlmap |
| Broad active scan | authenticated ZAP context + nuclei | ZAP / nuclei |
| Tour sharing (ADR-0022) | design review now; retest `GET /shared/:slug` at M6-δ | manual |

### Notes per area

- **XXE:** the parser uses `fast-xml-parser` (`packages/shared/src/gpx/parse.ts`),
  which does not resolve external entities by default — verify with a `SYSTEM`
  entity + a billion-laughs payload uploaded via `POST /api/gpx/upload`.
- **IDOR:** cache ids are sequential integers shared across owners; the guarantee is
  a per-`owner_id` `WHERE` + 404 on cross-tenant access. `check-idor.sh` walks A's
  ids as B.
- **Injection:** filters reach the DB via parameterised Kysely; prove it rather than
  assume it.

## Read-only production-config pass (while Access is still up)

Before flipping Gate 1, validate the *real* deployment through a Cloudflare Access
**service token** — **read-only, no active scanning** (avoid polluting prod data and
tripping CF abuse protection):

- TLS/HSTS and cert at the edge;
- `Secure` cookie flag actually set in the production-config response;
- Access actually gates the app (an unauthenticated request gets a CF challenge, not
  the app);
- security headers as served end-to-end.

## Findings handling

- A finding that production still has goes to the owner privately, as with the
  [questions about misuse](#questions-about-misuse). Keep every findings report **out of
  the repo**.
- Each finding → a follow-up fix PR (one per Gate item; don't fold fixes into the
  harness PR) or a written accepted-risk note.
- Run `scripts/pentest/up.sh --run` again after each fix; a Gate flips only when its items
  are green **and** the ZAP/sqlmap passes are clean.
