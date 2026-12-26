// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthConfig } from "./auth.config.js";
import type { DevUserService } from "./dev-user.service.js";
import { JwtAuthGuard } from "./jwt-auth.guard.js";
import type { SessionData, SessionService } from "./session.service.js";

interface FakeReq {
  method: string;
  cookies?: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  user?: unknown;
  sessionId?: string;
}

function makeContext(req: FakeReq, isPublic: boolean): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => () => undefined,
    getClass: () => class {},
    // The guard only reads isPublic via the reflector mock below, but the
    // reflector needs the handler/class refs from these two methods.
    _isPublic: isPublic,
  } as unknown as ExecutionContext;
}

const SESSION: SessionData = {
  sub: "user-1",
  email: "u@e.com",
  displayName: "U",
  isAdmin: false,
  csrf: "csrf-token",
  iat: 0,
};

const baseConfig: AuthConfig = {
  isProduction: false,
  devBypass: false,
  sessionSecret: "x",
  cookieSecure: false,
  cookieDomain: undefined,
  postLoginRedirect: "/",
  google: null,
};

describe("JwtAuthGuard", () => {
  let sessions: {
    get: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  let devUser: { resolve: ReturnType<typeof vi.fn> };

  function makeGuard(cfg: AuthConfig, isPublicReturn: boolean): JwtAuthGuard {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(isPublicReturn),
    } as unknown as Reflector;
    return new JwtAuthGuard(
      reflector,
      sessions as unknown as SessionService,
      devUser as unknown as DevUserService,
      cfg,
    );
  }

  beforeEach(() => {
    sessions = { get: vi.fn(), destroy: vi.fn(), create: vi.fn() };
    devUser = { resolve: vi.fn() };
  });

  it("allows @Public() routes without a session", async () => {
    const guard = makeGuard(baseConfig, true);
    const ctx = makeContext({ method: "POST", headers: {} }, true);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(sessions.get).not.toHaveBeenCalled();
  });

  describe("with the dev bypass", () => {
    let guard: JwtAuthGuard;

    beforeEach(() => {
      devUser.resolve.mockResolvedValue({
        id: "dev",
        email: "dev@gctp.local",
        displayName: "Dev",
      });
      guard = makeGuard({ ...baseConfig, devBypass: true }, false);
    });

    it.each([
      ["no session", undefined],
      ["an expired session", { sid: "old", csrf: "csrf-token" }],
    ])("%s is the dev user, without CSRF", async (_, cookies) => {
      sessions.get.mockResolvedValue(null);
      const req: FakeReq = { method: "POST", cookies, headers: {} };
      await expect(guard.canActivate(makeContext(req, false))).resolves.toBe(
        true,
      );
      expect(req.user).toMatchObject({ email: "dev@gctp.local" });
      expect(req.sessionId).toBeUndefined();
    });

    it("a valid session is that session's user", async () => {
      sessions.get.mockResolvedValue(SESSION);
      const req: FakeReq = {
        method: "GET",
        cookies: { sid: "abc" },
        headers: {},
      };
      await expect(guard.canActivate(makeContext(req, false))).resolves.toBe(
        true,
      );
      expect(req.user).toMatchObject({ id: "user-1", email: "u@e.com" });
      expect(req.sessionId).toBe("abc");
      expect(devUser.resolve).not.toHaveBeenCalled();
    });

    it("a valid session needs the CSRF token to change something", async () => {
      sessions.get.mockResolvedValue(SESSION);
      const post = (headers: FakeReq["headers"]) =>
        guard.canActivate(
          makeContext(
            {
              method: "POST",
              cookies: { sid: "abc", csrf: "csrf-token" },
              headers,
            },
            false,
          ),
        );
      await expect(post({})).rejects.toBeInstanceOf(ForbiddenException);
      await expect(post({ "x-csrf-token": "wrong" })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(post({ "x-csrf-token": "csrf-token" })).resolves.toBe(true);
    });
  });

  it("401s when no session cookie is present", async () => {
    const guard = makeGuard(baseConfig, false);
    const ctx = makeContext({ method: "GET", headers: {} }, false);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it("401s when the session is missing/expired", async () => {
    sessions.get.mockResolvedValue(null);
    const guard = makeGuard(baseConfig, false);
    const ctx = makeContext(
      { method: "GET", cookies: { sid: "abc" }, headers: {} },
      false,
    );
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it("populates req.user from a valid session on a safe method", async () => {
    sessions.get.mockResolvedValue(SESSION);
    const guard = makeGuard(baseConfig, false);
    const req: FakeReq = {
      method: "GET",
      cookies: { sid: "abc" },
      headers: {},
    };
    await expect(guard.canActivate(makeContext(req, false))).resolves.toBe(
      true,
    );
    expect(req.user).toEqual({
      id: "user-1",
      email: "u@e.com",
      displayName: "U",
      isAdmin: false,
    });
    expect(req.sessionId).toBe("abc");
  });

  it("coerces a legacy session with no isAdmin field to isAdmin=false", async () => {
    const legacy = { ...SESSION } as Partial<SessionData>;
    delete legacy.isAdmin;
    sessions.get.mockResolvedValue(legacy);
    const guard = makeGuard(baseConfig, false);
    const req: FakeReq = {
      method: "GET",
      cookies: { sid: "abc" },
      headers: {},
    };
    await expect(guard.canActivate(makeContext(req, false))).resolves.toBe(
      true,
    );
    expect((req.user as { isAdmin: boolean }).isAdmin).toBe(false);
  });

  it("carries isAdmin=true through from an admin session", async () => {
    sessions.get.mockResolvedValue({ ...SESSION, isAdmin: true });
    const guard = makeGuard(baseConfig, false);
    const req: FakeReq = {
      method: "GET",
      cookies: { sid: "abc" },
      headers: {},
    };
    await expect(guard.canActivate(makeContext(req, false))).resolves.toBe(
      true,
    );
    expect((req.user as { isAdmin: boolean }).isAdmin).toBe(true);
  });

  it.each([
    ["the header matches only the cookie", "right", "wrong", "wrong"],
    ["the header matches only the session", "right", "right", "wrong"],
    ["there is no cookie with the token", "right", "right", undefined],
    [
      "the session has no token, and none is sent",
      undefined,
      undefined,
      undefined,
    ],
    ["the session's token is empty, and so is what is sent", "", "", ""],
  ])("refuses a change when %s", async (_, csrf, header, cookie) => {
    sessions.get.mockResolvedValue({ ...SESSION, csrf });
    const req: FakeReq = {
      method: "POST",
      cookies: {
        sid: "abc",
        ...(cookie === undefined ? {} : { csrf: cookie }),
      },
      headers: { "x-csrf-token": header },
    };
    await expect(
      makeGuard(baseConfig, false).canActivate(makeContext(req, false)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("enforces double-submit CSRF on mutating methods", async () => {
    sessions.get.mockResolvedValue(SESSION);
    const guard = makeGuard(baseConfig, false);

    // Missing header → forbidden.
    await expect(
      guard.canActivate(
        makeContext(
          {
            method: "POST",
            cookies: { sid: "abc", csrf: "csrf-token" },
            headers: {},
          },
          false,
        ),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Header present but doesn't match the cookie → forbidden.
    await expect(
      guard.canActivate(
        makeContext(
          {
            method: "POST",
            cookies: { sid: "abc", csrf: "csrf-token" },
            headers: { "x-csrf-token": "wrong" },
          },
          false,
        ),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Header matches both the session token and the cookie → allowed.
    await expect(
      guard.canActivate(
        makeContext(
          {
            method: "POST",
            cookies: { sid: "abc", csrf: "csrf-token" },
            headers: { "x-csrf-token": "csrf-token" },
          },
          false,
        ),
      ),
    ).resolves.toBe(true);
  });
});
