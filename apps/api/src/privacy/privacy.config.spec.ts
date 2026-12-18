// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ConfigService } from "@nestjs/config";
import { describe, expect, it } from "vitest";
import { loadPrivacyConfig } from "./privacy.config.js";

const cfg = (env: Record<string, string>) =>
  ({ get: (k: string) => env[k] }) as unknown as ConfigService;

describe("privacy config (ADR-0045)", () => {
  it("defaults to 30 days of logs and 90 days of backups; blank text is unset", () => {
    expect(loadPrivacyConfig(cfg({ PRIVACY_CONTROLLER: "  " }))).toEqual({
      controller: null,
      contact: null,
      hosting: null,
      logRetentionDays: 30,
      backupRetentionDays: 90,
      adventureLabsHost: null,
      googleSignIn: false,
      garminSync: false,
    });
  });

  it("reads the deployment's values and refuses nonsense retention", () => {
    expect(
      loadPrivacyConfig(
        cfg({
          PRIVACY_LOG_RETENTION_DAYS: "14",
          PRIVACY_BACKUP_RETENTION_DAYS: "60",
        }),
      ),
    ).toMatchObject({ logRetentionDays: 14, backupRetentionDays: 60 });
    expect(() =>
      loadPrivacyConfig(cfg({ PRIVACY_LOG_RETENTION_DAYS: "30d" })),
    ).toThrow(/whole number/);
    expect(() =>
      loadPrivacyConfig(cfg({ PRIVACY_BACKUP_RETENTION_DAYS: "0" })),
    ).toThrow(/between 1/);
  });

  it("names the outside services this deployment actually uses", () => {
    const on = loadPrivacyConfig(
      cfg({
        ADVENTURE_LAB_ENRICHMENT_ENABLED: "1",
        ADVENTURE_LAB_API_URL: "https://labs.example.org/v1",
      }),
      { google: {} as never },
    );
    expect(on).toMatchObject({
      adventureLabsHost: "labs.example.org",
      googleSignIn: true,
    });
    expect(
      loadPrivacyConfig(
        cfg({ ADVENTURE_LAB_API_URL: "https://labs.example.org" }),
      ),
    ).toMatchObject({
      adventureLabsHost: null,
      googleSignIn: false,
    });
  });
});
