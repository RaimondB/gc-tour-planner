// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Pins `CachesRepository.findAdventureStages` (FR-I16) — the "pull in an
// adventure's missing stages" query that lets the solver keep Adventure Labs
// complete. Contract: every non-archived stage of the requested adventures,
// owner-scoped, resolved to full DTOs. Real PostGIS, no mocks (per CLAUDE.md).

import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { makeUser } from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

describe("CachesRepository.findAdventureStages (FR-I16)", () => {
  let pg: PostgresFixture;
  let repo: CachesRepository;
  let ownerId: string;
  let otherOwnerId: string;

  async function seedStage(opts: {
    owner: string;
    code: string;
    adventureId: string | null;
    stageSequence: number | null;
    archived?: boolean;
    lng?: number;
    lat?: number;
  }): Promise<number> {
    const lng = opts.lng ?? 5.0;
    const lat = opts.lat ?? 52.0;
    const row = await pg.db
      .insertInto("caches")
      .values({
        owner_id: opts.owner,
        source: "gpx",
        source_id: opts.code,
        code: opts.code,
        type: "Adventure Lab",
        name: opts.code,
        location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
        published_location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
        solved: false,
        archived: opts.archived ?? false,
        adventure_id: opts.adventureId,
        stage_sequence: opts.stageSequence,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return Number(row.id);
  }

  beforeAll(async () => {
    pg = await startPostgres();
    repo = new CachesRepository(pg.db);
  });

  beforeEach(async () => {
    ownerId = await makeUser(pg.db);
    otherOwnerId = await makeUser(pg.db);
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("returns all non-archived stages of the requested adventures, owner-scoped", async () => {
    // Adventure A: 3 stages (one archived). Adventure B: 1 stage. A plain cache
    // and a foreign-owner stage of A that must NOT leak.
    const a1 = await seedStage({
      owner: ownerId,
      code: "A-1",
      adventureId: "ADV-A",
      stageSequence: 1,
    });
    const a2 = await seedStage({
      owner: ownerId,
      code: "A-2",
      adventureId: "ADV-A",
      stageSequence: 2,
    });
    await seedStage({
      owner: ownerId,
      code: "A-3-archived",
      adventureId: "ADV-A",
      stageSequence: 3,
      archived: true,
    });
    const b1 = await seedStage({
      owner: ownerId,
      code: "B-1",
      adventureId: "ADV-B",
      stageSequence: 1,
    });
    await seedStage({
      owner: ownerId,
      code: "plain",
      adventureId: null,
      stageSequence: null,
    });
    await seedStage({
      owner: otherOwnerId,
      code: "A-foreign",
      adventureId: "ADV-A",
      stageSequence: 1,
    });

    const stages = await repo.findAdventureStages(ownerId, ["ADV-A", "ADV-B"]);
    const ids = stages.map((s) => s.id).sort((x, y) => x - y);

    // a1, a2, b1 — archived A-3 and the foreign-owner A stage are excluded.
    expect(ids).toEqual([a1, a2, b1].sort((x, y) => x - y));
    expect(
      stages.every(
        (s) => s.adventureId === "ADV-A" || s.adventureId === "ADV-B",
      ),
    ).toBe(true);
  });

  it("returns [] for an empty adventure-id list (no query)", async () => {
    expect(await repo.findAdventureStages(ownerId, [])).toEqual([]);
  });

  it("does not return another owner's stages", async () => {
    await seedStage({
      owner: ownerId,
      code: "B-1",
      adventureId: "ADV-B",
      stageSequence: 1,
    });
    const stages = await repo.findAdventureStages(otherOwnerId, ["ADV-B"]);
    expect(stages).toEqual([]);
  });

  // FR-I17 backfill helpers: find AL stages missing adventure_id, and fill it.
  it("findAlStagesMissingAdventureId returns only AL stages with stage metadata and no id, owner-scoped", async () => {
    const m1 = await seedStage({
      owner: ownerId,
      code: "MISS-1",
      adventureId: null,
      stageSequence: 1,
      lng: 6.1,
      lat: 52.1,
    });
    const m2 = await seedStage({
      owner: ownerId,
      code: "MISS-2",
      adventureId: "", // empty counts as missing too
      stageSequence: 2,
      lng: 6.1,
      lat: 52.1,
    });
    // Has an id → excluded; no stage metadata → excluded; other owner → excluded.
    await seedStage({
      owner: ownerId,
      code: "HAS-ID",
      adventureId: "ADV-X",
      stageSequence: 1,
    });
    await seedStage({
      owner: ownerId,
      code: "NO-STAGE",
      adventureId: null,
      stageSequence: null,
    });
    await seedStage({
      owner: otherOwnerId,
      code: "OTHER-MISS",
      adventureId: null,
      stageSequence: 1,
    });

    const missing = await repo.findAlStagesMissingAdventureId(ownerId);
    expect(missing.map((m) => m.id).sort((a, b) => a - b)).toEqual(
      [m1, m2].sort((a, b) => a - b),
    );
    expect(missing.find((m) => m.id === m1)?.code).toBe("MISS-1");
    expect(missing.find((m) => m.id === m1)?.lng).toBeCloseTo(6.1, 5);
  });

  it("setAdventureIdIfMissing fills only when missing and is owner-scoped + idempotent", async () => {
    await seedStage({
      owner: ownerId,
      code: "MISS-1",
      adventureId: null,
      stageSequence: 1,
    });
    // Another owner's stage with the same code must stay as it is.
    await seedStage({
      owner: otherOwnerId,
      code: "MISS-1",
      adventureId: null,
      stageSequence: 1,
    });
    const first = await repo.setAdventureIdIfMissing(
      ownerId,
      "MISS-1",
      "ADV-FILLED",
    );
    expect(first).toBe(1);
    // Second call is a no-op now that the id is set.
    const second = await repo.setAdventureIdIfMissing(
      ownerId,
      "MISS-1",
      "ADV-OTHER",
    );
    expect(second).toBe(0);
    // No longer reported as missing; the id stuck at the first value.
    const stillMissing = await repo.findAlStagesMissingAdventureId(ownerId);
    expect(stillMissing.some((m) => m.code === "MISS-1")).toBe(false);
    const theirs = await repo.findAlStagesMissingAdventureId(otherOwnerId);
    expect(theirs.map((m) => m.code)).toEqual(["MISS-1"]);
  });

  it("dedupAdventureStages removes the duplicate row, keeping the non-hyphenated code", async () => {
    // Same logical stage imported under two code schemes (separator vs not).
    const keep = await seedStage({
      owner: ownerId,
      code: "LCDUP1",
      adventureId: "ADV-DUP",
      stageSequence: 1,
    });
    await seedStage({
      owner: ownerId,
      code: "LCDUP-1", // hyphenated twin — should be removed
      adventureId: "ADV-DUP",
      stageSequence: 1,
    });
    // A non-duplicated stage of the same adventure must survive untouched.
    const solo = await seedStage({
      owner: ownerId,
      code: "LCDUP2",
      adventureId: "ADV-DUP",
      stageSequence: 2,
    });

    const removed = await repo.dedupAdventureStages(ownerId);
    expect(removed).toBe(1);

    const survivors = await repo.findAdventureStages(ownerId, ["ADV-DUP"]);
    const ids = survivors.map((s) => s.id).sort((a, b) => a - b);
    expect(ids).toEqual([keep, solo].sort((a, b) => a - b));
  });

  // Walking-precompute support: given any stage of an adventure, recover ALL of
  // its sibling stage ids so the precompute can guarantee full pairwise edges.
  it("findAdventureGroupsForCaches returns every sibling of a touched adventure, owner-scoped", async () => {
    const g1 = await seedStage({
      owner: ownerId,
      code: "GRP-1",
      adventureId: "ADV-GRP",
      stageSequence: 1,
      lng: 7.1,
      lat: 53.1,
    });
    const g2 = await seedStage({
      owner: ownerId,
      code: "GRP-2",
      adventureId: "ADV-GRP",
      stageSequence: 2,
      lng: 7.1,
      lat: 53.1,
    });
    // Archived stages still count — they can appear in a selected cluster.
    const g3 = await seedStage({
      owner: ownerId,
      code: "GRP-3",
      adventureId: "ADV-GRP",
      stageSequence: 3,
      archived: true,
      lng: 7.1,
      lat: 53.1,
    });
    // Foreign owner's stage of the same adventure must NOT leak.
    await seedStage({
      owner: otherOwnerId,
      code: "GRP-FOREIGN",
      adventureId: "ADV-GRP",
      stageSequence: 1,
      lng: 7.1,
      lat: 53.1,
    });
    const plain = await seedStage({
      owner: ownerId,
      code: "GRP-PLAIN",
      adventureId: null,
      stageSequence: null,
      lng: 7.1,
      lat: 53.1,
    });

    // Passing just ONE stage (g1) recovers the whole owned adventure.
    const groups = await repo.findAdventureGroupsForCaches(ownerId, [g1]);
    const grp = groups.find((x) => x.adventureId === "ADV-GRP");
    expect(grp).toBeDefined();
    expect(grp!.stageIds.sort((a, b) => a - b)).toEqual(
      [g1, g2, g3].sort((a, b) => a - b),
    );

    // A non-adventure cache id contributes no group; empty input → [].
    expect(await repo.findAdventureGroupsForCaches(ownerId, [plain])).toEqual(
      [],
    );
    expect(await repo.findAdventureGroupsForCaches(ownerId, [])).toEqual([]);
  });
});
