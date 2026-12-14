// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash, timingSafeEqual } from "node:crypto";
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import { GARMIN_SYNC, type GarminSync } from "./garmin-sync.client.js";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * The Garmin sync service's bearer (ADR-0052): `GARMIN_SYNC_TOKEN`, compared
 * in constant time. Pairs with `@MachineAuth()`. With the feature off the
 * route answers 404. The edge also refuses `/api/internal/*`, so only
 * containers on the stack's network reach it.
 */
@Injectable()
export class GarminSyncGuard implements CanActivate {
  constructor(@Inject(GARMIN_SYNC) private readonly sync: GarminSync) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.sync.enabled || !this.sync.token) throw new NotFoundException();
    const header = context.switchToHttp().getRequest<Request>()
      .headers.authorization;
    if (!header || !header.toLowerCase().startsWith("bearer ")) {
      throw new UnauthorizedException("Missing bearer token");
    }
    const given = digest(header.slice(7).trim());
    if (!timingSafeEqual(given, digest(this.sync.token))) {
      throw new UnauthorizedException("Invalid token");
    }
    return true;
  }
}
