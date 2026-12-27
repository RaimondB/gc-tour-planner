// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { GoogleOAuthService } from "../../src/auth/google-oauth.service.js";

/** Settings that switch Google sign-in on. */
export const GOOGLE_ENV = {
  OAUTH_GOOGLE_CLIENT_ID: "this-app",
  OAUTH_GOOGLE_CLIENT_SECRET: "client-secret",
  OAUTH_GOOGLE_REDIRECT_URI: "http://app.test/api/auth/google/callback",
};

/**
 * Replaces only the exchange with Google: the test's authorization code is the
 * address that Google confirms. What the app does before and after it is real.
 */
export function googleConfirmsTheCode(app: INestApplication): void {
  app.get(GoogleOAuthService).exchangeCode = async (code) => ({
    sub: `google-${code!.toLowerCase()}`,
    email: code!,
    emailVerified: true,
    name: "Person",
  });
}

/** The cookies an answer sets, as a browser sends them back. */
export const cookiesOf = (res: request.Response): string =>
  ((res.headers["set-cookie"] ?? []) as unknown as string[])
    .map((line) => line.split(";")[0]!)
    .join("; ");

/** A browser that has gone to Google and may come back. */
export interface RoundTrip {
  state: string;
  cookie: string;
}

export async function startGoogle(app: INestApplication): Promise<RoundTrip> {
  const res = await request(app.getHttpServer()).get("/auth/google");
  const state = new URL(res.headers.location ?? "").searchParams.get("state");
  return { state: state!, cookie: cookiesOf(res) };
}
