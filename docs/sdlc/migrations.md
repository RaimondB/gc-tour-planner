# Migrations

Plain SQL via [`node-pg-migrate`](https://github.com/salsita/node-pg-migrate), stored in `packages/db/migrations/`.

## Rules

- **One change per file.** Adding a column AND its index AND a backfill = one migration. Adding a column for feature A and another for feature B = two migrations.
- **[Final before UAT](#when-a-migration-is-final).** After its first UAT deploy, or the merge when it skips UAT, a migration never changes. Need another effect? Write a new migration.
- **No `BEGIN` or `COMMIT` in a migration.** `node-pg-migrate` already runs them in a transaction. A `COMMIT` of your own ends that early, and a failure then leaves half of the migration behind.
- **Indexes live with the column they support.** Don't merge "add column" in one migration and "add index" in the next — the gap is a perf-regression window.
- **GPL header** on every `.sql` file:
  ```
  -- Copyright (C) 2026 Raimond Brookman and contributors
  -- SPDX-License-Identifier: GPL-3.0-or-later
  ```
- **Naming:** `<unix-ms-timestamp>_<short_snake_slug>.sql`, with exactly 13 digits. The number sets the order, so it must be higher than the newest on `main` and on UAT; the slug describes the change.

## When a migration is final

> **A migration becomes final just before its first UAT deploy**, once the review is finished and all checks pass, also on GitHub. One that skips UAT becomes final at the merge. Before that, edit it freely, but run it only in your worktree's own dev database and in test databases. After that it never changes: make a new migration. If it failed on UAT and the command says the database has none of the new migrations, correct it and deploy again. One that worked is final, also when the deploy failed after it. To drop a feature that UAT had, add a migration that undoes it, or restore the backup with the owner's OK.

So production gets the script that was tried on UAT.

- **[`pnpm uat`](release-and-deploy.md#putting-a-branch-on-uat-pnpm-uat) checks it.** It refuses a new migration until its PR is ready to merge, one whose number isn't higher than the newest on UAT and `main`, an edit after UAT ran it, and a branch that edits, renames or deletes a migration of `main`. When it can't tell which text UAT ran, such as after going back, it only warns. Never deploy by hand to get around a refusal.
- **One more look before the merge.** For every PR that changes anything in `packages/db/migrations/`, run `pnpm uat check <branch>` just before `pnpm land:check <pr>`, also when it skips UAT ([merge policy](branching-and-prs.md#merge-policy)).
- **Edited one that your dev database already has?** It doesn't run again: the database keeps only the names of what ran. In your worktree, run `pnpm dev:down`, `pnpm dev:slot drop` and then `pnpm dev`: that gives you a new dev database, on which it does run. Data you added there is gone.

## How to add one

1. Create the file under `packages/db/migrations/` (the `db-migration-author` subagent does this end-to-end).
2. Write a `-- Up Migration` and a `-- Down Migration` section, with exactly these words: the tool doesn't know the short `-- Up` and `-- Down`, and would run both parts. Down is best-effort but should at least drop what Up created so a local rollback works.
3. Run `pnpm --filter @gctp/db migrate up` against your dev DB to verify.
4. Regenerate Kysely types: `pnpm --filter @gctp/db generate` (or whatever the script name is — check `packages/db/package.json`).
5. Update [packages/db/src/schema.ts](../../packages/db/src/schema.ts) if a hand-written type lives there.
6. Document the affected query in the matching [design](../design/index.md) doc — e.g. spatial indexes for a new geometry column go in [design/data-model.md](../design/data-model.md) "Spatial helpers".

## How migrations get applied

- **Dev (`pnpm dev`):** [scripts/dev.sh](../../scripts/dev.sh) calls `pnpm --filter @gctp/db migrate:up` after Postgres becomes healthy, before launching api/web on the host.
- **UAT ([`pnpm uat deploy`](release-and-deploy.md#putting-a-branch-on-uat-pnpm-uat)):** backs the database up, then runs the same `migrate` service with the branch's migrations, which the command names one by one. A branch whose new migration is not newer than one that UAT or `main` already has is refused, and so is one whose [new migration can't be final yet](#when-a-migration-is-final).
- **Prod, or UAT by hand (`cd infra && docker compose up --build -d`):** the one-shot `migrate` compose service ([Dockerfile.migrate](../../infra/Dockerfile.migrate)) bind-mounts `packages/db/migrations` and runs `node-pg-migrate up`, exiting 0. `api`, `jobs`, and `osm2pgsql-import` declare `depends_on: migrate: service_completed_successfully`, so they block until the schema is current. No manual migrate step on the host.
- **A migration that a database already has never runs again,** also not after an edit of its file.

## PostGIS specifics

- Geometry columns: prefer `GEOGRAPHY(Point, 4326)` over `GEOMETRY(...)` unless you specifically need planar math. Geography handles wraparound and gives meters from `ST_DWithin` / `ST_DistanceSphere` for free.
- Indexes: `USING GIST (col)` for any geometry/geography you query spatially.
- Document the supporting index inline in the migration as a comment so a future schema-shrink doesn't drop it accidentally.

## Common gotchas

- `CREATE INDEX CONCURRENTLY` can't be used: it doesn't run inside a transaction, and an `.sql` migration can't switch that off. Use a plain `CREATE INDEX`.
- `DROP TYPE … CASCADE` on an enum will cascade through every column that uses it. Almost never what you want — drop the column first.
- A big backfill goes in a migration of its own, without `COMMIT`s in between.
