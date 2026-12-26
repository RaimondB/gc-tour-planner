// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, ownCalls, test, type Account } from "./account.js";

/** Guards the fixture itself (account.ts): without its checks nothing else fails. */

// Its own steps all pass, so only the fixture's check at the end can fail it.
test.fail(
  "a test that lost its session fails (✘ is right)",
  async ({ context }) => {
    await context.clearCookies();
  },
);

test.describe("after a test", () => {
  let account: Account | undefined;

  test("its account is deleted", async ({ account: own, request }) => {
    account = own;
    const { email, password } = own;
    const res = await request.post("/api/auth/login", {
      data: { email, password },
    });
    expect(res.status(), "it can sign in until then").toBe(200);
  });

  // Runs after the fixture's own clean-up; a failure here fails the test above.
  test.afterAll(async ({ playwright, baseURL }) => {
    const { email, password } = account!;
    const api = await ownCalls(playwright, baseURL);
    const res = await api.post("/api/auth/login", {
      data: { email, password },
    });
    await api.dispose();
    expect(res.status(), "the account is gone").toBe(401);
  });
});
