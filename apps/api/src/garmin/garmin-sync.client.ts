// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { type Provider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Garmin } from "@gctp/shared";
import type { z } from "zod";

/**
 * Client for the optional Garmin sync service (FR-A6, ADR-0052). That service
 * is a separate program outside this repository: it keeps the user's Garmin
 * Personal API key, polls Garmin and posts new walks to
 * `POST /internal/garmin/walks`. This repository owns only the HTTP contract
 * (docs/design/activities.md#garmin-sync-service). Unset `GARMIN_SYNC_URL` or
 * `GARMIN_SYNC_TOKEN` → the feature is off.
 */
export const GARMIN_SYNC = Symbol.for("@gctp/api/garmin/GARMIN_SYNC");

export interface GarminSync {
  readonly enabled: boolean;
  /** The service token, for the guard on the endpoint it calls. */
  readonly token: string | null;
  connect(
    userId: string,
    input: Garmin.GarminConnectInput,
  ): Promise<Garmin.SyncStatus>;
  status(userId: string): Promise<Garmin.SyncStatus>;
  disconnect(userId: string): Promise<void>;
  sync(userId: string): Promise<Garmin.SyncResult>;
  exportFor(userId: string): Promise<Garmin.SyncExport>;
  holders(): Promise<string[]>;
}

/** The sync service answered an error (`code` from its body) or not at all. */
export class GarminSyncError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Garmin sync service: ${status} ${code}`);
  }
}

const TIMEOUT_MS = 30_000;
/** "Sync now" fetches and imports several walks: give it longer. */
const SYNC_TIMEOUT_MS = 120_000;

export class HttpGarminSync implements GarminSync {
  constructor(
    private readonly base: string | null,
    readonly token: string | null,
  ) {}

  get enabled(): boolean {
    return this.base !== null && this.token !== null;
  }

  connect(userId: string, input: Garmin.GarminConnectInput) {
    return this.call("PUT", `/connections/${userId}`, Garmin.SyncStatus, input);
  }

  status(userId: string) {
    return this.call("GET", `/connections/${userId}`, Garmin.SyncStatus);
  }

  async disconnect(userId: string): Promise<void> {
    await this.call("DELETE", `/connections/${userId}`, null);
  }

  sync(userId: string) {
    return this.call(
      "POST",
      `/connections/${userId}/sync`,
      Garmin.SyncResult,
      undefined,
      SYNC_TIMEOUT_MS,
    );
  }

  exportFor(userId: string) {
    return this.call("GET", `/connections/${userId}/export`, Garmin.SyncExport);
  }

  async holders(): Promise<string[]> {
    return (await this.call("GET", "/connections", Garmin.KeyHolders)).userIds;
  }

  private async call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T> | null,
    body?: unknown,
    timeoutMs = TIMEOUT_MS,
  ): Promise<T> {
    if (!this.enabled) throw new GarminSyncError(503, "not_configured");
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new GarminSyncError(503, "unreachable");
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { code?: unknown };
      throw new GarminSyncError(
        res.status,
        typeof err.code === "string" ? err.code : "error",
      );
    }
    if (schema === null) {
      await res.arrayBuffer().catch(() => undefined);
      return undefined as T;
    }
    return schema.parse(await res.json());
  }
}

/** The sync service's base URL and token; either null → the feature is off. */
export function loadGarminSyncConfig(config: ConfigService): {
  url: string | null;
  token: string | null;
} {
  const url = config.get<string>("GARMIN_SYNC_URL")?.trim();
  const token = config.get<string>("GARMIN_SYNC_TOKEN")?.trim();
  return {
    url: url ? url.replace(/\/+$/, "") : null,
    token: token && token.length >= 32 ? token : null,
  };
}

export const garminSyncProvider: Provider = {
  provide: GARMIN_SYNC,
  inject: [ConfigService],
  useFactory: (config: ConfigService): GarminSync => {
    const { url, token } = loadGarminSyncConfig(config);
    return new HttpGarminSync(url, token);
  },
};
