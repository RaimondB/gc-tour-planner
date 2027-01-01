// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { getQueueToken } from "@nestjs/bullmq";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KYSELY } from "../database/database.tokens.js";
import { QUEUE_WALKING_PRECOMPUTE } from "../queues/queue.tokens.js";
import { SavedToursController } from "./saved-tours.controller.js";
import { SavedToursModule } from "./saved-tours.module.js";
import { SavedToursRepository } from "./saved-tours.repository.js";
import { SavedToursService } from "./saved-tours.service.js";
import { SharedTourController } from "./shared-tour.controller.js";

class QueueStub {}
const queue = {
  provide: getQueueToken(QUEUE_WALKING_PRECOMPUTE),
  useValue: {},
};

/**
 * DI-wiring regression guard for the saved-tours persistence layer.
 *
 * `SavedToursRepository` is declared in `SavedToursModule`'s `providers` and
 * `@Inject(KYSELY)`s the Kysely handle — and so does the `CachesRepository`
 * the service composes. The first wiring omitted `DatabaseModule` from the
 * module's imports: `KYSELY` was unresolvable, and `NestFactory` aborted at
 * boot with `UnknownDependenciesException` (the HTTP port never bound; every
 * `/api/*` route failed). So `SavedToursModule` imports `DatabaseModule`.
 *
 * This compiles the REAL `SavedToursModule` (KYSELY factory overridden so
 * nothing connects), so it fails when the module lacks an import that its
 * controllers, service or repository need. The unit/integration specs construct
 * these classes by hand and so never exercised the DI graph; this does.
 */
describe("saved-tours DI wiring", () => {
  const prev = process.env.DATABASE_URL;

  beforeAll(() => {
    // DatabaseModule's factory reads DATABASE_URL; the KYSELY override below
    // means the factory never actually runs, but keep it set defensively.
    process.env.DATABASE_URL = "postgres://stub";
  });

  afterAll(() => {
    if (prev === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prev;
  });

  it("resolves the controllers, service and repository from SavedToursModule's own imports", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        // CachesModule's service takes a queue from the global QueueModule,
        // which would connect to Valkey.
        {
          module: QueueStub,
          global: true,
          providers: [queue],
          exports: [queue],
        },
        SavedToursModule,
      ],
    })
      // Stub the handle — the repos only store it; no socket is opened.
      .overrideProvider(KYSELY)
      .useValue({})
      .compile();

    expect(moduleRef.get(SavedToursRepository)).toBeInstanceOf(
      SavedToursRepository,
    );
    expect(moduleRef.get(SavedToursService)).toBeInstanceOf(SavedToursService);
    expect(moduleRef.get(SavedToursController)).toBeInstanceOf(
      SavedToursController,
    );
    expect(moduleRef.get(SharedTourController)).toBeInstanceOf(
      SharedTourController,
    );

    await moduleRef.close();
  });
});
