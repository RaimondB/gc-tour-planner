// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createParamDecorator,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Devices } from "@gctp/shared";
import type { Request } from "express";
import { hashSecret, idleSince } from "./device-pairing.service.js";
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
const SCOPE_KEY = "deviceScope";

/** The scope a device route needs; `device:tours:read` when a route sets none. */
export const DeviceScope = (scope: Devices.DeviceScope) =>
  SetMetadata(SCOPE_KEY, scope);

/**
 * Route guard for the device API (FR-D2, ADR-0043 §4): `Authorization: Bearer`
 * → hashed lookup of an active device token. Pairs with `@MachineAuth()` (the
 * global session guard steps aside; no cookies, so no CSRF). A route names the
 * scope it needs with {@link DeviceScope}; the default is `device:tours:read`.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(
    private readonly repo: DevicesRepository,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization;
    if (!header || !header.toLowerCase().startsWith(BEARER_PREFIX)) {
      throw new UnauthorizedException("Missing bearer token");
    }
    const token = header.slice(BEARER_PREFIX.length).trim();
    const now = new Date();
    const row = token
      ? await this.repo.useToken(hashSecret(token), now, idleSince(now))
      : null;
    const scope =
      this.reflector.getAllAndOverride<Devices.DeviceScope | undefined>(
        SCOPE_KEY,
        [context.getHandler(), context.getClass()],
      ) ?? "device:tours:read";
    if (!row) throw new UnauthorizedException("Invalid device token");
    // 403, not 401: a device app forgets its pairing on a 401.
    if (!row.scopes.includes(scope)) {
      throw new ForbiddenException(`This device may not use ${scope}`);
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
