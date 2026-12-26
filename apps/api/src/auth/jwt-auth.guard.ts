// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { AuthConfig } from "./auth.config.js";
import { AUTH_CONFIG } from "./auth.config.js";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "./cookies.js";
import { DevUserService } from "./dev-user.service.js";
import { IS_MACHINE_KEY } from "./machine-auth.decorator.js";
import { IS_PUBLIC_KEY } from "./public.decorator.js";
import { SessionService } from "./session.service.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Global authentication guard (ADR-0021). Everything is authenticated by
 * default; only routes marked `@Public()` are exempt — that set is the
 * normative public-endpoint inventory (FR-P11).
 *
 * Order of checks:
 *   1. `@Public()` → allow, no auth, no CSRF.
 *   2. `@MachineAuth()` → step aside (no session, no CSRF); a route-level
 *      guard performs the real bearer-token check (ADR-0033).
 *   3. A valid Valkey session (sliding TTL) → its user, and enforce the
 *      double-submit CSRF token on state-changing methods.
 *   4. No valid session → refuse; with `AUTH_DEV_BYPASS=1` (non-prod only)
 *      attribute to the dev user instead, without CSRF.
 *
 * The name is kept as `JwtAuthGuard` for continuity with the planned seam, even
 * though the session is Valkey-backed rather than a bare JWT.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly devUser: DevUserService,
    @Inject(AUTH_CONFIG) private readonly cfg: AuthConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    // Machine-authenticated routes (e.g. POST /ingest/gpx) carry a bearer
    // token, not a session cookie. The global session guard steps aside here;
    // the route's own IngestAuthGuard does the real check (ADR-0033). CSRF does
    // not apply — a bearer in Authorization is not an ambient credential.
    const isMachine = this.reflector.getAllAndOverride<boolean>(
      IS_MACHINE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isMachine) return true;

    const req = context.switchToHttp().getRequest<Request>();

    const sessionId = (req.cookies as Record<string, string> | undefined)?.[
      SESSION_COOKIE
    ];
    const session = sessionId ? await this.sessions.get(sessionId) : null;
    if (!sessionId || !session) {
      if (this.cfg.devBypass) {
        req.user = await this.devUser.resolve();
        return true; // no CSRF either, so dev tooling needs no token
      }
      throw new UnauthorizedException(
        sessionId ? "Session expired" : "Not authenticated",
      );
    }

    req.sessionId = sessionId;
    req.user = {
      id: session.sub,
      email: session.email,
      displayName: session.displayName,
      // Coerce so a pre-FR-P12 session (no isAdmin field) fails closed as false.
      isAdmin: session.isAdmin === true,
    };

    this.assertCsrf(req, session.csrf);
    return true;
  }

  /**
   * Double-submit CSRF check (FR-P8) on state-changing methods. The client
   * echoes the non-httpOnly `csrf` cookie in the `X-CSRF-Token` header; we
   * require the header to match the token bound to the session. `SameSite=Lax`
   * is the primary cross-site defense; this is belt-and-suspenders.
   */
  private assertCsrf(req: Request, sessionCsrf: string): void {
    if (SAFE_METHODS.has(req.method)) return;

    const header = req.headers[CSRF_HEADER];
    const headerToken = Array.isArray(header) ? header[0] : header;
    const cookieToken = (req.cookies as Record<string, string> | undefined)?.[
      CSRF_COOKIE
    ];

    if (
      !headerToken ||
      headerToken !== sessionCsrf ||
      headerToken !== cookieToken
    ) {
      throw new ForbiddenException("Invalid or missing CSRF token");
    }
  }
}
