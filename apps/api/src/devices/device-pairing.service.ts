// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash, randomBytes, randomInt } from "node:crypto";
import { Injectable, NotFoundException } from "@nestjs/common";
import { Devices } from "@gctp/shared";
import { DevicesRepository } from "./devices.repository.js";

/** A pairing lives this long before the device must start over. */
export const PAIRING_TTL_SECONDS = 600;
/** Seconds the device waits between polls (RFC 8628 `interval`). */
export const POLL_INTERVAL_SECONDS = 5;
/** What a freshly paired device may do: read tours + download courses; trigger a walk sync. */
export const DEVICE_SCOPES: Devices.DeviceScope[] = [
  "device:tours:read",
  "device:walks:sync",
];

/** SHA-256 hex: the stored verifier of a high-entropy bearer secret. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** A random `XXXX-XXXX` code from the RFC 8628 consonant alphabet. */
export function newUserCode(): string {
  const a = Devices.USER_CODE_ALPHABET;
  let s = "";
  for (let i = 0; i < 8; i++) s += a[randomInt(a.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/**
 * Device-code pairing (FR-D1, ADR-0043 §4, RFC 8628): the device asks for a
 * code, the signed-in user approves it on the Account page, the device's next
 * poll gets a per-device bearer token (shown once, stored hashed).
 */
@Injectable()
export class DevicePairingService {
  constructor(private readonly repo: DevicesRepository) {}

  async start(
    input: Devices.PairRequest,
    now = new Date(),
  ): Promise<Devices.PairResponse> {
    await this.repo.deleteExpiredPairings(now);
    const deviceCode = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + PAIRING_TTL_SECONDS * 1000);
    // A user-code collision among live pairings is astronomically rare; retry anyway.
    for (let attempt = 0; attempt < 5; attempt++) {
      const userCode = newUserCode();
      const ok = await this.repo.insertPairing({
        deviceCodeHash: hashSecret(deviceCode),
        userCode,
        deviceModel: input.model ?? null,
        expiresAt,
      });
      if (ok) {
        return {
          userCode,
          deviceCode,
          expiresIn: PAIRING_TTL_SECONDS,
          interval: POLL_INTERVAL_SECONDS,
        };
      }
    }
    throw new Error("could not allocate a pairing code");
  }

  async poll(
    input: Devices.TokenRequest,
    now = new Date(),
  ): Promise<Devices.TokenResponse> {
    const pairing = await this.repo.findPairing(hashSecret(input.deviceCode));
    if (!pairing || pairing.expires_at <= now) {
      if (pairing) await this.repo.deletePairing(pairing.id);
      return { status: "expired" };
    }
    if (!pairing.approved_by) return { status: "pending" };

    const token = randomBytes(32).toString("base64url");
    const done = await this.repo.completePairing(pairing.id, {
      userId: pairing.approved_by,
      name: pairing.device_name ?? "Garmin device",
      tokenHash: hashSecret(token),
      scopes: DEVICE_SCOPES,
    });
    // A concurrent poll already collected it: this device code is spent.
    return done ? { status: "ok", token } : { status: "expired" };
  }

  async approve(
    userId: string,
    input: Devices.ApproveDeviceInput,
    now = new Date(),
  ): Promise<void> {
    const parsed = Devices.ApproveDeviceInput.parse(input);
    const ok = await this.repo.approvePairing(
      parsed.userCode,
      userId,
      parsed.name,
      now,
    );
    if (!ok) throw new NotFoundException("Unknown or expired code");
  }

  async list(userId: string): Promise<Devices.DeviceList> {
    const rows = await this.repo.listActive(userId);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at.toISOString(),
      lastUsedAt: r.last_used_at?.toISOString() ?? null,
    }));
  }

  async revoke(userId: string, id: string, now = new Date()): Promise<void> {
    if (!(await this.repo.revoke(userId, id, now)))
      throw new NotFoundException("No such device");
  }
}
