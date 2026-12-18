// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { InjectQueue } from "@nestjs/bullmq";
import {
  BadGatewayException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Devices, Garmin } from "@gctp/shared";
import type { Queue } from "bullmq";
import { ActivitiesService } from "../activities/activities.service.js";
import { UsersRepository } from "../auth/users.repository.js";
import {
  ConsentPurgeRegistry,
  PrivacyService,
} from "../privacy/privacy.service.js";
import { QUEUE_GARMIN_HOUSEKEEPING } from "../queues/queue.tokens.js";
import {
  GARMIN_SYNC,
  type GarminSync,
  GarminSyncError,
} from "./garmin-sync.client.js";
import {
  DEVICE_SYNC_COOLDOWN,
  type SyncCooldown,
} from "./device-sync-cooldown.js";

export const JOB_FORGET = "forget";
export const JOB_RECONCILE = "reconcile";
export const JOB_FOLLOW_UP = "follow-up";
/**
 * Waits between the extra syncs after an activity ended on a watch (FR-D3):
 * the walk reaches Garmin Connect only once the phone has uploaded it. Tries at
 * about 1, 3, 7 and 15 minutes; the chain stops as soon as a walk comes in.
 */
export const FOLLOW_UP_WAITS_MS = [60_000, 120_000, 240_000, 480_000];
const RECONCILE_EVERY_MS = 24 * 3_600_000;

const NOT_CONNECTED: Garmin.SyncStatus = {
  connected: false,
  expiresAt: null,
  expired: false,
  problem: null,
  lastSyncAt: null,
  importedWalks: 0,
};

/**
 * Automatic walk import from Garmin Connect (FR-A6, ADR-0052). GCTP hands the
 * user's Personal API key to the separate Garmin sync service once and never
 * keeps it; the service polls Garmin and posts new walks to
 * {@link importPushed}, which stores them like an uploaded walk.
 */
@Injectable()
export class GarminService implements OnModuleInit {
  private readonly log = new Logger(GarminService.name);

  constructor(
    @Inject(GARMIN_SYNC) private readonly sync: GarminSync,
    private readonly activities: ActivitiesService,
    private readonly users: UsersRepository,
    private readonly privacy: PrivacyService,
    private readonly purges: ConsentPurgeRegistry,
    @InjectQueue(QUEUE_GARMIN_HOUSEKEEPING) private readonly queue: Queue,
    @Inject(DEVICE_SYNC_COOLDOWN) private readonly cooldown: SyncCooldown,
  ) {}

  async onModuleInit(): Promise<void> {
    // Withdrawing the walks consent or deleting the account forgets the key
    // at the sync service; a queued job retries until it has.
    const forget = (userId: string) => this.enqueueForget(userId);
    this.purges.registerAfterPurge("walks", forget);
    this.purges.registerAfterAccountDeletion(forget);
    this.purges.registerExport("garminSync", (userId) =>
      this.exportFor(userId),
    );
    if (this.sync.enabled) {
      await this.queue
        .upsertJobScheduler(
          JOB_RECONCILE,
          { every: RECONCILE_EVERY_MS },
          { name: JOB_RECONCILE },
        )
        .catch((err: unknown) =>
          this.log.warn(
            `reconcile schedule not set: ${(err as Error).message}`,
          ),
        );
    }
  }

  async connection(userId: string): Promise<Garmin.GarminConnection> {
    if (!this.sync.enabled) return { ...NOT_CONNECTED, available: false };
    return {
      ...(await this.call(() => this.sync.status(userId))),
      available: true,
    };
  }

  /** Hand the key to the sync service (it checks it with Garmin first). */
  async connect(
    userId: string,
    input: Garmin.GarminConnectInput,
  ): Promise<Garmin.GarminConnection> {
    this.requireEnabled();
    if (!(await this.privacy.hasConsent(userId, "walks"))) {
      throw new ForbiddenException({
        message: "Importing walks needs your consent",
        code: "walks_consent_required",
      });
    }
    const status = await this.call(() => this.sync.connect(userId, input));
    // Fetch the last weeks' walks now rather than at the next scheduled run.
    void this.sync.sync(userId).catch(() => undefined);
    return { ...status, available: true };
  }

  async disconnect(userId: string): Promise<void> {
    this.requireEnabled();
    await this.call(() => this.sync.disconnect(userId));
  }

  async syncNow(userId: string): Promise<Garmin.SyncResult> {
    this.requireEnabled();
    return this.call(() => this.sync.sync(userId));
  }

  /**
   * "Sync now" from a paired watch (FR-D3). After an activity (`afterActivity`)
   * with nothing in yet, follow-up syncs are queued. Never throws for the
   * expected cases: the device API answers a status (the relay drops error
   * bodies).
   */
  async syncFromDevice(
    userId: string,
    afterActivity: boolean,
  ): Promise<Devices.DeviceSyncResult> {
    if (!this.sync.enabled) return { s: "unavailable", n: 0, l: 0 };
    if (!(await this.cooldown.take(userId))) {
      // A device synced moments ago: Garmin isn't asked again. After an
      // activity the follow-ups still run (one chain per user).
      if (afterActivity) await this.queueFollowUp(userId, 0);
      return { s: "ok", n: 0, l: afterActivity ? 1 : 0 };
    }
    let result: Garmin.SyncResult;
    try {
      result = await this.syncNow(userId);
    } catch (err) {
      if (err instanceof NotFoundException) {
        return { s: "not_connected", n: 0, l: 0 };
      }
      if (afterActivity) await this.queueFollowUp(userId, 0);
      return { s: "unavailable", n: 0, l: afterActivity ? 1 : 0 };
    }
    if (result.problem) return { s: "key_problem", n: result.imported, l: 0 };
    const later = afterActivity && result.imported === 0;
    if (later) await this.queueFollowUp(userId, 0);
    return { s: "ok", n: result.imported, l: later ? 1 : 0 };
  }

  /** One queued follow-up sync; queues the next unless a walk came in. */
  async followUp(userId: string, attempt: number): Promise<number> {
    let imported = 0;
    try {
      const result = await this.syncNow(userId);
      if (result.problem) return 0;
      imported = result.imported;
    } catch (err) {
      if (err instanceof NotFoundException) return 0;
      // Garmin or the service is down: keep trying on the schedule.
    }
    if (imported === 0 && attempt + 1 < FOLLOW_UP_WAITS_MS.length) {
      await this.queueFollowUp(userId, attempt + 1);
    }
    return imported;
  }

  private async queueFollowUp(userId: string, attempt: number): Promise<void> {
    // One chain per user: a second activity within the window joins it.
    await this.queue
      .add(
        JOB_FOLLOW_UP,
        { userId, attempt },
        {
          delay: FOLLOW_UP_WAITS_MS[attempt],
          jobId: `follow-up-${userId}-${attempt}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
      .catch((err: unknown) =>
        this.log.warn(`follow-up sync not queued: ${(err as Error).message}`),
      );
  }

  /**
   * A walk from the sync service. Stored like an uploaded walk (tour matched
   * without asking, or an ad hoc tour), or ignored when it is near no tour and
   * no cache. An unknown user or a missing walks consent tells the service to
   * forget the user.
   */
  async importPushed(walk: Garmin.PushedWalk): Promise<Garmin.PushResult> {
    if (!(await this.users.findById(walk.userId)))
      throw new NotFoundException("Unknown user");
    const { result, replaced } = await this.activities.importSynced(
      walk.userId,
      {
        source: "garmin",
        externalId: walk.garminId,
        name: walk.name,
        heartRate: walk.heartRate,
        sport: walk.sport,
        fixes: walk.fixes.map(([t, lng, lat]) => ({ t, lng, lat })),
      },
    );
    if (result === "no_consent")
      throw new ForbiddenException("No consent for storing walks");
    return { result, replaced };
  }

  /** Forget the user at the sync service (retried by the job). */
  async forget(userId: string): Promise<void> {
    if (!this.sync.enabled) return;
    await this.sync.disconnect(userId);
  }

  /**
   * Daily: the sync service may hold keys of users GCTP has deleted, or who
   * withdrew the walks consent, when forgetting them failed for a day.
   */
  async reconcile(): Promise<number> {
    if (!this.sync.enabled) return 0;
    let forgotten = 0;
    for (const userId of await this.sync.holders()) {
      const keep =
        (await this.users.findById(userId)) !== undefined &&
        (await this.privacy.hasConsent(userId, "walks"));
      if (!keep) {
        await this.sync.disconnect(userId);
        forgotten++;
      }
    }
    if (forgotten > 0) this.log.log(`reconcile: forgot ${forgotten} user(s)`);
    return forgotten;
  }

  private async exportFor(userId: string): Promise<Garmin.SyncExport | null> {
    if (!this.sync.enabled) return null;
    const data = await this.sync.exportFor(userId);
    return data.status.connected || data.seen.length > 0 ? data : null;
  }

  private async enqueueForget(userId: string): Promise<void> {
    if (!this.sync.enabled) return;
    await this.queue.add(JOB_FORGET, { userId });
  }

  private requireEnabled(): void {
    if (!this.sync.enabled)
      throw new ServiceUnavailableException(
        "Garmin import isn't set up on this server",
      );
  }

  /** Map the sync service's answers to what the browser should see. */
  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof GarminSyncError)) throw err;
      if (err.code === "key_rejected")
        throw new UnprocessableEntityException({
          message: "Garmin didn't accept this key",
          code: "key_rejected",
        });
      if (err.code === "not_connected")
        throw new NotFoundException({
          message: "Garmin isn't connected",
          code: "not_connected",
        });
      if (err.code === "garmin_unavailable")
        throw new BadGatewayException({
          message: "Garmin didn't answer — try again later",
          code: "garmin_unavailable",
        });
      this.log.warn(`Garmin sync service: ${err.status} ${err.code}`);
      throw new ServiceUnavailableException({
        message: "The Garmin import is unavailable — try again later",
        code: "sync_unavailable",
      });
    }
  }
}
