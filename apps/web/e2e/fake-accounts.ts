// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { BrowserContext, Page, Route } from "@playwright/test";

/**
 * Two accounts with their own caches and tour, answered by the test instead of
 * the API: these specs need a session that ends, expires and changes, and
 * without a session the dev stack answers as its dev user. Every request that
 * `FakeServer` doesn't know (such as route profiles and the profile) still goes
 * to the dev stack, so as that dev user.
 */

export const CENTER: [number, number] = [5.45, 52.24];

export interface FakeAccount {
  id: string;
  email: string;
  displayName: string;
  /** In every cache and tour name of this account, and nowhere else. */
  mark: string;
  tourId: string;
  cacheId: number;
}

export const ANNA: FakeAccount = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "anna@example.test",
  displayName: "Anna Example",
  mark: "ANNAMARK",
  tourId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  cacheId: 990001,
};
export const BEN: FakeAccount = {
  id: "22222222-2222-4222-8222-222222222222",
  email: "ben@example.test",
  displayName: "Ben Example",
  mark: "BENMARK",
  tourId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  cacheId: 990002,
};

const point = (dx: number) => ({
  type: "Point" as const,
  coordinates: [CENTER[0] + dx, CENTER[1]] as [number, number],
});

function cache(a: FakeAccount) {
  return {
    id: a.cacheId,
    code: `GC${a.mark}`,
    type: "Traditional",
    name: `${a.mark} cache`,
    location: point(0.002),
    disabled: false,
    solved: false,
    foundByMe: false,
    stageCount: 0,
    parkingPoints: [],
    requiresTool: false,
  };
}

function summary(a: FakeAccount) {
  return {
    id: a.tourId,
    name: `${a.mark} tour`,
    totalMeters: 1000,
    totalSeconds: 900,
    cacheCount: 1,
    isShared: false,
    hasPreview: false,
    startPoint: point(0),
    createdAt: "2026-01-01T00:00:00.000Z",
    stillToFind: 1,
  };
}

const line = {
  type: "LineString" as const,
  coordinates: [
    point(0).coordinates,
    point(0.002).coordinates,
    point(0).coordinates,
  ],
};

function detail(a: FakeAccount) {
  return {
    ...summary(a),
    parkingPoint: point(0),
    plan: {
      orderedCacheIds: [a.cacheId],
      polyline: line,
      totals: { meters: 1000, seconds: 900, visitMinutes: 5 },
      parking: { type: "user", point: point(0), reason: "" },
      scoreBreakdown: {},
      caches: [
        {
          id: a.cacheId,
          code: `GC${a.mark}`,
          type: "Traditional",
          name: `${a.mark} cache`,
          location: point(0.002),
        },
      ],
    },
  };
}

export class FakeServer {
  /** Whose session the browser has; null when there is none. */
  session: FakeAccount | null = null;
  /** The session ends when a request for this path arrives. */
  endsAt: string | null = null;
  /** How long an account's own data takes. */
  delayMs = 0;
  /** No answer at all, like a phone without a connection. */
  offline = false;
  /** Sign-out requests stay without an answer, like a signal that just died. */
  signOutHangs = false;
  /** Finds received, with the account that was signed in. */
  finds: { account: string | null; cacheId: number }[] = [];

  async install(target: Page | BrowserContext): Promise<void> {
    await target.route(/\/api\//, (route) => this.answer(route));
  }

  private async answer(route: Route): Promise<void> {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, "");
    if (this.offline) return route.abort();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, json: body }).catch(() => {});

    if (path === "/privacy/status")
      return json({ policyVersion: "test", seenVersion: "test", consents: [] });
    if (path === "/auth/logout" && this.signOutHangs) return;
    if (path === "/auth/logout" || path === "/privacy/delete-account") {
      this.session = null;
      return void route.fulfill({ status: 204, body: "" });
    }
    if (path === "/auth/login" || path === "/auth/register") {
      const { email } = req.postDataJSON() as { email: string };
      this.session = email === ANNA.email ? ANNA : BEN;
      return json(this.user());
    }
    if (path === this.endsAt) this.session = this.endsAt = null;
    // Which account the answer is for is decided when the request arrives.
    const a = this.session;
    if (/^\/auth\/me\/?$/.test(path))
      return a ? json(this.user()) : json({ message: "no session" }, 401);

    const own = this.ownData(path, req.method(), a);
    if (own === undefined) return route.continue();
    if (!a) return json({ message: "no session" }, 401);
    if (this.delayMs > 0)
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return json(own.body, own.status);
  }

  private user() {
    const a = this.session!;
    return {
      id: a.id,
      email: a.email,
      displayName: a.displayName,
      isAdmin: false,
    };
  }

  /** The answer of an endpoint with account data; undefined for the others. */
  private ownData(
    path: string,
    method: string,
    a: FakeAccount | null,
  ): { body: unknown; status?: number } | undefined {
    const find = /^\/caches\/(\d+)\/finds$/.exec(path);
    if (find) {
      if (method === "POST")
        this.finds.push({ account: a?.id ?? null, cacheId: Number(find[1]) });
      return { body: {} };
    }
    if (path === "/caches")
      return { body: { caches: a ? [cache(a)] : [], clustersHint: [] } };
    if (path === "/caches/by-ids") return { body: { caches: [] } };
    if (path === "/tours") return { body: a ? [summary(a)] : [] };
    if (path === "/tours/footprints")
      return {
        body: a
          ? [
              {
                id: a.tourId,
                name: `${a.mark} tour`,
                geometry: line,
                cacheIds: [a.cacheId],
              },
            ]
          : [],
      };
    if (path === "/tours/outings" || path === "/activities/outings")
      return { body: [] };
    // The app retries a 404, and a retry after the session has ended would sign
    // the user out in place of the request that a test is about.
    if (path === "/tours/parking-options") return { body: { options: [] } };
    if (a && path === `/tours/${a.tourId}/activities`) return { body: [] };
    if (a && path === `/tours/${a.tourId}`) return { body: detail(a) };
    if (path.startsWith("/tours/")) return { body: {}, status: 404 };
    return undefined;
  }
}
