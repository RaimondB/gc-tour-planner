// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AccountResetRegistry } from "../auth/account-reset.registry.js";
import { AuthModule } from "../auth/auth.module.js";
import { SessionService } from "../auth/session.service.js";
import { DatabaseModule } from "../database/database.module.js";
import { KYSELY } from "../database/database.tokens.js";
import { CachesModule } from "../caches/caches.module.js";
import { CachesRepository } from "../caches/caches.repository.js";
import { SavedToursRepository } from "../saved-tours/saved-tours.repository.js";
import { COURSE_SERVICE, type CourseService } from "./course-service.client.js";
import { GarminModule } from "../garmin/garmin.module.js";
import { GarminService } from "../garmin/garmin.service.js";
import { DeviceApiController } from "./device-api.controller.js";
import { DeviceAuthGuard } from "./device-auth.guard.js";
import { DevicePairingController } from "./device-pairing.controller.js";
import { DevicePairingService } from "./device-pairing.service.js";
import { DeviceToursService } from "./device-tours.service.js";
import { DevicesController } from "./devices.controller.js";
import { DevicesModule } from "./devices.module.js";
import { DevicesRepository } from "./devices.repository.js";
import { courseServiceProvider } from "./course-service.client.js";

/**
 * DI-wiring guard for the device slice (the integration spec builds these by
 * hand and never exercises the DI graph — see saved-tours.wiring.spec.ts for
 * the boot failure this class of test exists for). Compiles the DevicesModule
 * providers + controllers against the real DatabaseModule (KYSELY stubbed) and
 * checks FIT_COURSE_SERVICE_URL drives the course-service switch.
 */
describe("devices DI wiring", () => {
  const prev = {
    db: process.env.DATABASE_URL,
    fit: process.env.FIT_COURSE_SERVICE_URL,
  };

  beforeAll(() => {
    process.env.DATABASE_URL = "postgres://stub";
  });

  afterAll(() => {
    for (const [k, v] of [
      ["DATABASE_URL", prev.db],
      ["FIT_COURSE_SERVICE_URL", prev.fit],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function compile(fitUrl: string | undefined) {
    if (fitUrl === undefined) delete process.env.FIT_COURSE_SERVICE_URL;
    else process.env.FIT_COURSE_SERVICE_URL = fitUrl;
    return Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        // The app registers this globally (Valkey storage); in-memory here.
        ThrottlerModule.forRoot([{ limit: 10, ttl: 60_000 }]),
      ],
      controllers: [
        DevicePairingController,
        DevicesController,
        DeviceApiController,
      ],
      providers: [
        DevicesRepository,
        DevicePairingService,
        DeviceAuthGuard,
        DeviceToursService,
        courseServiceProvider,
        SavedToursRepository,
        CachesRepository,
        // The real one needs the BullMQ queues (Valkey); the module-level
        // import/export is asserted below instead.
        { provide: GarminService, useValue: {} },
        // From AuthModule in the app; asserted below too.
        AccountResetRegistry,
        { provide: SessionService, useValue: {} },
      ],
    })
      .overrideProvider(KYSELY)
      .useValue({})
      .compile();
  }

  it("resolves the controllers, services and guard", async () => {
    const ref = await compile(undefined);
    expect(ref.get(DeviceApiController)).toBeInstanceOf(DeviceApiController);
    expect(ref.get(DevicesController)).toBeInstanceOf(DevicesController);
    expect(ref.get(DevicePairingController)).toBeInstanceOf(
      DevicePairingController,
    );
    expect(ref.get(DeviceAuthGuard)).toBeInstanceOf(DeviceAuthGuard);
    expect(ref.get<CourseService>(COURSE_SERVICE).enabled).toBe(false);
    await ref.close();
  });

  it("signs up to disconnect devices at the first Google sign-in (FR-P5b)", async () => {
    const ref = await compile(undefined);
    const disconnect = vi
      .spyOn(ref.get(DevicesRepository), "disconnectAll")
      .mockResolvedValue(undefined);
    await ref.init();
    await ref.get(AccountResetRegistry).run("u1");
    expect(disconnect).toHaveBeenCalledWith("u1", expect.any(Date));
    await ref.close();
  });

  it("shares AuthModule's registry and sessions by importing it, not by providing its own", () => {
    const meta = (key: string, module: object) =>
      Reflect.getMetadata(key, module) as unknown[];
    expect(meta("imports", DevicesModule)).toContain(AuthModule);
    for (const shared of [AccountResetRegistry, SessionService]) {
      expect(meta("exports", AuthModule)).toContain(shared);
      expect(meta("providers", DevicesModule)).not.toContain(shared);
    }
  });

  it("gets GarminService (walk sync, FR-D3) by importing GarminModule, which exports it", () => {
    const imports = Reflect.getMetadata("imports", DevicesModule) as unknown[];
    expect(imports).toContain(GarminModule);
    const exports = Reflect.getMetadata("exports", GarminModule) as unknown[];
    expect(exports).toContain(GarminService);
  });

  it("gets CachesRepository (the cache file, FR-D2.6) by importing CachesModule, which exports it", () => {
    const imports = Reflect.getMetadata("imports", DevicesModule) as unknown[];
    expect(imports).toContain(CachesModule);
    const exports = Reflect.getMetadata("exports", CachesModule) as unknown[];
    expect(exports).toContain(CachesRepository);
  });

  it("enables FIT courses only when FIT_COURSE_SERVICE_URL is set", async () => {
    const ref = await compile("http://fit-courses.example:8080/");
    expect(ref.get<CourseService>(COURSE_SERVICE).enabled).toBe(true);
    await ref.close();
  });
});
