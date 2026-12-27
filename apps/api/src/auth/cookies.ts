// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Privacy } from "@gctp/shared";
import type { CookieOptions, Response } from "express";
import type { AuthConfig } from "./auth.config.js";

/** httpOnly session-id cookie. */
export const SESSION_COOKIE = "sid";
/** Non-httpOnly CSRF token cookie (double-submit; read by the web client). */
export const CSRF_COOKIE = "csrf";
/** Header the client echoes the CSRF cookie value in (design §4). */
export const CSRF_HEADER = "x-csrf-token";

function baseOptions(cfg: AuthConfig): CookieOptions {
  return {
    sameSite: "lax",
    secure: cfg.cookieSecure,
    domain: cfg.cookieDomain,
    path: "/",
  };
}

const MAX_AGE_MS = Privacy.SESSION_MAX_DAYS * 24 * 60 * 60 * 1000;

/**
 * Set the httpOnly session cookie, which carries the opaque session id, and the
 * non-httpOnly CSRF cookie. Only at a sign-in, for the longest time a session
 * can last: when it ends is up to the server, and an answer that sets cookies
 * later could replace those of a newer sign-in (FR-P7). The CSRF one is readable
 * by JS so the SPA can echo it in the `X-CSRF-Token` header; its security comes
 * from the double-submit comparison, not from secrecy (`SameSite=Lax` is the
 * primary cross-site defense).
 */
export function setAuthCookies(
  res: Response,
  cfg: AuthConfig,
  sessionId: string,
  csrf: string,
): void {
  const opts = { ...baseOptions(cfg), maxAge: MAX_AGE_MS };
  res.cookie(SESSION_COOKIE, sessionId, { ...opts, httpOnly: true });
  res.cookie(CSRF_COOKIE, csrf, { ...opts, httpOnly: false });
}

/** The `state` of a Google sign-in under way, in the browser that started it. */
export const GOOGLE_STATE_COOKIE = "google_state";
const GOOGLE_STATE_MAX_AGE_MS = 10 * 60 * 1000;

export function setGoogleStateCookie(
  res: Response,
  cfg: AuthConfig,
  state: string,
): void {
  res.cookie(GOOGLE_STATE_COOKIE, state, {
    ...baseOptions(cfg),
    httpOnly: true,
    maxAge: GOOGLE_STATE_MAX_AGE_MS,
  });
}

export function clearGoogleStateCookie(res: Response, cfg: AuthConfig): void {
  res.clearCookie(GOOGLE_STATE_COOKIE, { ...baseOptions(cfg), httpOnly: true });
}

/** Clear both auth cookies (logout). Options must match how they were set. */
export function clearAuthCookies(res: Response, cfg: AuthConfig): void {
  const opts = baseOptions(cfg);
  res.clearCookie(SESSION_COOKIE, { ...opts, httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...opts, httpOnly: false });
}
