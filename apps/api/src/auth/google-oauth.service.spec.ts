// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { UnauthorizedException } from "@nestjs/common";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AuthConfig } from "./auth.config.js";
import { GoogleOAuthService } from "./google-oauth.service.js";

/**
 * Who Google says someone is decides which account they get (FR-P5b). Only
 * Google's own answers are replaced; the signatures and the checks are real.
 */

const CLIENT_ID = "this-app";
const service = (sessionSecret = "secret-of-this-server") =>
  new GoogleOAuthService({
    sessionSecret,
    google: {
      clientId: CLIENT_ID,
      clientSecret: "client-secret",
      redirectUri: "https://app.test/api/auth/google/callback",
    },
  } as AuthConfig);

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let googleKey: PrivateKey;
let otherKey: PrivateKey;
let googleKeys: object;

/** What Google answers to the authorization code. */
let tokenAnswer: () => Response;

beforeAll(async () => {
  const google = await generateKeyPair("RS256");
  googleKey = google.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  googleKeys = {
    keys: [{ ...(await exportJWK(google.publicKey)), kid: "k1", alg: "RS256" }],
  };
});

beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string | URL) => {
    if (String(url).includes("/certs")) return Response.json(googleKeys);
    if (String(url).endsWith("/token")) return tokenAnswer();
    throw new Error(`unexpected request to ${String(url)}`);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const CLAIMS = {
  sub: "google-1",
  email: "anna@example.test",
  email_verified: true,
  name: "Anna",
};

/** Google gives a token with these claims, signed with this key. */
async function googleGives(
  claims: JWTPayload,
  {
    key = googleKey,
    issuer = "https://accounts.google.com",
    audience = CLIENT_ID,
    expires = "1h",
  } = {},
): Promise<void> {
  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(key);
  tokenAnswer = () => Response.json({ id_token: token });
}

describe("coming back from Google with the state of the round-trip", () => {
  const stateFrom = async (from: GoogleOAuthService) =>
    new URL(await from.authorizationUrl()).searchParams.get("state")!;

  it("works with a state that this server gave out", async () => {
    const google = service();
    const state = await stateFrom(google);
    await expect(google.verifyState(state)).resolves.toBeUndefined();
  });

  it("is refused without a state, or with one that this server didn't sign", async () => {
    const google = service();
    const others = await stateFrom(service("secret-of-another-server"));
    for (const state of [undefined, "", "made-up", others])
      await expect(google.verifyState(state)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
  });

  it("is refused when it took more than ten minutes", async () => {
    vi.useFakeTimers();
    const google = service();
    const state = await stateFrom(google);
    vi.advanceTimersByTime(9 * 60_000);
    await expect(google.verifyState(state)).resolves.toBeUndefined();
    vi.advanceTimersByTime(2 * 60_000);
    await expect(google.verifyState(state)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

describe("the person that Google names", () => {
  it("is taken from a token that Google signed for this app", async () => {
    await googleGives(CLAIMS);
    expect(await service().exchangeCode("code")).toEqual({
      sub: "google-1",
      email: "anna@example.test",
      emailVerified: true,
      name: "Anna",
    });
  });

  it.each([
    ["signed by someone else", CLAIMS, () => ({ key: otherKey })],
    ["meant for another app", CLAIMS, () => ({ audience: "another-app" })],
    ["from another issuer", CLAIMS, () => ({ issuer: "https://evil.test" })],
    ["that has expired", CLAIMS, () => ({ expires: "-1m" })],
    ["without an id", { ...CLAIMS, sub: undefined }, () => ({})],
    ["without an address", { ...CLAIMS, email: undefined }, () => ({})],
  ])("isn't taken from a token %s", async (_, claims, how) => {
    await googleGives(claims, how());
    await expect(service().exchangeCode("code")).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it.each([false, "true", undefined])(
    "has a confirmed address only when Google says so (%s)",
    async (email_verified) => {
      await googleGives({ ...CLAIMS, email_verified });
      const profile = await service().exchangeCode("code");
      expect(profile.emailVerified).toBe(false);
    },
  );

  it("is nobody without a code, or when Google refuses it or gives no token", async () => {
    await googleGives(CLAIMS);
    const good = tokenAnswer;
    const refused = (code: string | undefined) =>
      expect(service().exchangeCode(code)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    await refused(undefined);
    tokenAnswer = () => new Response(good().body, { status: 400 });
    await refused("code");
    tokenAnswer = () => Response.json({ access_token: "x" });
    await refused("code");
  });
});
