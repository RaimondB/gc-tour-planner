// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createParamDecorator,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { Request } from "express";
import { hashSecret } from "./device-pairing.service.js";
import { DevicesRepository } from "./devices.repository.js";

/** The paired device behind a device-API request. */
export interface DeviceActor {
  tokenId: string;
  userId: string;
  scopes: string[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      deviceActor?: DeviceActor;
    }
  }
}

const BEARER_PREFIX = "bearer ";

/**
 * Route guard for the device API (FR-D2, ADR-0043 §4): `Authorization: Bearer`
 * → hashed lookup of an active device token. Pairs with `@MachineAuth()` (the
 * global session guard steps aside; no cookies, so no CSRF). Every device route
 * today needs `device:tours:read`; a finer per-route scope check comes with the
 * first route that needs another scope.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly repo: DevicesRepository) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization;
    if (!header || !header.toLowerCase().startsWith(BEARER_PREFIX)) {
      throw new UnauthorizedException("Missing bearer token");
    }
    const token = header.slice(BEARER_PREFIX.length).trim();
    const row = token
      ? await this.repo.useToken(hashSecret(token), new Date())
      : null;
    if (!row || !row.scopes.includes("device:tours:read")) {
      throw new UnauthorizedException("Invalid device token");
    }
    req.deviceActor = {
      tokenId: row.id,
      userId: row.user_id,
      scopes: row.scopes,
    };
    return true;
  }
}

/** The authenticated device populated by {@link DeviceAuthGuard}. */
export const CurrentDevice = createParamDecorator(
  (_data, ctx: ExecutionContext): DeviceActor => {
    const actor = ctx.switchToHttp().getRequest<Request>().deviceActor;
    if (!actor) throw new UnauthorizedException("No device on request");
    return actor;
  },
);
