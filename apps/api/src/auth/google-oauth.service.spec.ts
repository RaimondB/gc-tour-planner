// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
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
const service = () =>
  new GoogleOAuthService({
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
let tokenAnswer: (init?: RequestInit) => Response | Promise<Response>;

beforeAll(async () => {
  const google = await generateKeyPair("RS256");
  googleKey = google.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  googleKeys = {
    keys: [{ ...(await exportJWK(google.publicKey)), kid: "k1", alg: "RS256" }],
  };
});

beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes("/certs")) return Response.json(googleKeys);
    if (String(url).endsWith("/token")) return tokenAnswer(init);
    throw new Error(`unexpected request to ${String(url)}`);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

describe("going to Google", () => {
  it("takes the state along, so that it comes back", () => {
    const url = new URL(service().authorizationUrl("a+b/c="));
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("state")).toBe("a+b/c=");
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
  });

  it("isn't possible without the settings for it", () => {
    const off = new GoogleOAuthService({ google: null } as AuthConfig);
    expect(() => off.authorizationUrl("s")).toThrow(
      ServiceUnavailableException,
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
    tokenAnswer = async () =>
      new Response((await good()).body, { status: 400 });
    await refused("code");
    tokenAnswer = () => Response.json({ access_token: "x" });
    await refused("code");
  });

  it("is nobody when Google takes longer than ten seconds to answer", async () => {
    const limit = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(limit.signal);
    tokenAnswer = (init) =>
      new Promise((_, reject) => {
        const { signal } = init!;
        signal!.addEventListener("abort", () => reject(signal!.reason));
        limit.abort(new Error("too late")); // the ten seconds are over
      });
    await expect(service().exchangeCode("code")).rejects.toThrow("too late");
    expect(timeout).toHaveBeenCalledWith(10_000);
  });
});
