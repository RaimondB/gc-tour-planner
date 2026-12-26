// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes } from "node:crypto";
import {
  test as base,
  expect,
  type APIRequestContext,
  type Page,
  type PlaywrightWorkerArgs,
} from "@playwright/test";

/**
 * `test` for every spec that uses server data: each test runs as an account of
 * its own, signed up before it and deleted after it. What a test imports, saves
 * or deletes is seen by no other test, so nothing has to be cleaned up.
 *
 * `page`, its context and `request` all carry the account's session. Without a
 * valid session the dev stack answers as its dev user (AUTH_DEV_BYPASS), which
 * would go unnoticed: hence the check at both ends of each test.
 *
 * A `beforeAll` or `afterAll` hook that asks for `account`, `request` or
 * `storageState` gets another account, deleted after the hook: use `beforeEach`
 * to prepare data for a test.
 */
export { expect };

type StorageState = Awaited<ReturnType<APIRequestContext["storageState"]>>;

export interface Account {
  id: string;
  email: string;
  password: string;
  /** Set by a test that has deleted its account itself. */
  deletedByTest: boolean;
}

interface Fixtures {
  account: Account;
  /** The session `account` starts with. */
  accountSession: { account: Account; state: StorageState };
  staysSignedIn: void;
}

/**
 * For the fixture's own calls: no session to start with, and an address of its
 * own, because sign-up, sign-in and deletion are limited per address.
 */
export function ownCalls(
  playwright: PlaywrightWorkerArgs["playwright"],
  baseURL: string | undefined,
): Promise<APIRequestContext> {
  return playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      "CF-Connecting-IP": `e2e-${randomBytes(8).toString("hex")}`,
    },
  });
}

async function post(
  api: APIRequestContext,
  path: string,
  data: unknown,
): Promise<void> {
  const { cookies } = await api.storageState();
  const csrf = cookies.find((c) => c.name === "csrf")?.value;
  const res = await api.post(path, {
    data,
    headers: csrf ? { "X-CSRF-Token": decodeURIComponent(csrf) } : {},
  });
  if (res.ok()) return;
  const body = await res.text();
  if (/captcha/i.test(body))
    throw new Error(
      "The browser tests can't sign up: this stack asks for a captcha. " +
        "Start it without TURNSTILE_SECRET (scripts/dev.env).",
    );
  throw new Error(`e2e account: ${path} → ${res.status()} ${body}`);
}

async function expectSignedInAs(
  api: APIRequestContext,
  account: Account,
  when: string,
): Promise<void> {
  const res = await api.get("/api/auth/me");
  const me = res.ok() ? ((await res.json()) as { id: string }).id : null;
  expect(me, `signed in as the test's own account ${when}`).toBe(account.id);
}

/** Show what only an admin sees. Only the page's own answer changes, not the account. */
export async function seeAsAdmin(page: Page): Promise<void> {
  await page.route("**/api/auth/me", async (route) => {
    const res = await route.fetch();
    const me = (await res.json()) as object;
    await route.fulfill({ response: res, json: { ...me, isAdmin: true } });
  });
}

export const test = base.extend<Fixtures>({
  accountSession: [
    async ({ playwright, baseURL }, use) => {
      const unique = randomBytes(8).toString("hex");
      const login = {
        email: `e2e-${unique}@example.test`,
        password: randomBytes(16).toString("hex"),
      };
      const api = await ownCalls(playwright, baseURL);
      await post(api, "/api/auth/register", {
        ...login,
        displayName: "E2E account",
      });
      const me = (await (await api.get("/api/auth/me")).json()) as {
        id: string;
        email: string;
      };
      expect(me.email, "the sign-up's session is used").toBe(login.email);
      const account: Account = { ...login, id: me.id, deletedByTest: false };
      const state = await api.storageState();
      await api.dispose();

      await use({ account, state });

      // The page and its context are closed by now. Signs in again: the test
      // may have ended the session.
      const after = await ownCalls(playwright, baseURL);
      if (account.deletedByTest) {
        const res = await after.post("/api/auth/login", { data: login });
        expect(res.status(), "the test deleted its account").toBe(401);
      } else {
        await post(after, "/api/auth/login", login);
        await post(after, "/api/privacy/delete-account", login);
      }
      await after.dispose();
    },
    // Not from the test's own time, and enough after a test that ran out of it.
    { timeout: 30_000 },
  ],

  account: ({ accountSession }, use) => use(accountSession.account),

  // Playwright gives this to `page`, `context` and `request`.
  storageState: ({ accountSession }, use) => use(accountSession.state),

  staysSignedIn: [
    async ({ context, account }, use) => {
      await expectSignedInAs(context.request, account, "at the start");
      await use();
      if (!account.deletedByTest)
        await expectSignedInAs(context.request, account, "at the end");
    },
    { auto: true },
  ],
});
