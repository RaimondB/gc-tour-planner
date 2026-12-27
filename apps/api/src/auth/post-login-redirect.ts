// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Auth } from "@gctp/shared";

/**
 * Where the browser goes after Google sign-in: the configured address, plus the
 * marker the app shows its message for when earlier sign-in methods were reset
 * (FR-P5b). The address may be relative and may have a query or a fragment.
 */
export function postLoginUrl(configured: string, tellReset: boolean): string {
  if (!tellReset) return configured;
  const hashAt = configured.indexOf("#");
  const base = hashAt < 0 ? configured : configured.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : configured.slice(hashAt);
  const separator = !base.includes("?") ? "?" : /[?&]$/.test(base) ? "" : "&";
  return `${base}${separator}${Auth.GOOGLE_LINKED_PARAM}=1${hash}`;
}

/**
 * Where the browser goes when Google sign-in isn't completed: the sign-in page,
 * on the site of the configured address, which says so.
 */
export function signInFailedUrl(configured: string): string {
  const here = "https://relative.invalid";
  const site = URL.canParse(configured, here)
    ? new URL(configured, here).origin
    : here;
  // "null" is the origin of an address that isn't a web page.
  const origin = site === here || site === "null" ? "" : site;
  return `${origin}/login?google=failed`;
}
