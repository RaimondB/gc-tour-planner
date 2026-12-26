// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  type ErrorComponentProps,
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";
import App from "./App.js";
import type { AuthContextValue } from "./features/auth/AuthProvider.js";
import { AccountPage } from "./features/auth/AccountPage.js";
import { GoogleLinkedNotice } from "./features/auth/GoogleLinkedNotice.js";
import { LoginPage, type LoginSearch } from "./features/auth/LoginPage.js";
import { RegisterPage } from "./features/auth/RegisterPage.js";
import { LandingPage } from "./features/landing/LandingPage.js";
import { WithdrawRegionRequestPage } from "./features/landing/WithdrawRegionRequestPage.js";
import { MyToursPage, type ToursSearch } from "./features/tours/MyToursPage.js";
import { SharedTourPage } from "./features/tours/SharedTourPage.js";
import { PrivacyNotice } from "./features/privacy/PrivacyNotice.js";
import { PrivacyPage } from "./features/privacy/PrivacyPage.js";

/** Router context — the live auth state, injected by `RouterProvider`. */
export interface RouterContext {
  auth: AuthContextValue;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => (
    <>
      <GoogleLinkedNotice>
        <PrivacyNotice />
      </GoogleLinkedNotice>
      <Outlet />
    </>
  ),
});

/** The sign-in page for who shared a file (FR-I21): it asks to share it again. */
export const SIGN_IN_TO_SHARE = {
  to: "/login",
  search: { share: "again" },
} as const;

/**
 * Protected app shell. Anonymous visitors bounce to /welcome before render, or
 * to the sign-in page after a share (`/?share=…`).
 */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: ({ context, location }) => {
    if (!context.auth.isAuthenticated) {
      throw redirect(
        context.auth.shareDropped || "share" in location.search
          ? SIGN_IN_TO_SHARE
          : { to: "/welcome" },
      );
    }
  },
  component: App,
});

/** Public `/welcome` route — the marketing landing page for anonymous visitors. */
const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/welcome",
  component: LandingPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: (search: Record<string, unknown>): LoginSearch =>
    search.share === "again" ? { share: "again" } : {},
  component: LoginPage,
});

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/register",
  component: RegisterPage,
});

/** Protected `/tours` route (M6-γ) — the My Tours list. */
const toursRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tours",
  // `?walked=yes|no` filters the list (walked / not walked); `?update=1`
  // shows the tours that need an update (ADR-0056); absent = all.
  validateSearch: (search: Record<string, unknown>): ToursSearch => ({
    ...(search.walked === "yes" || search.walked === "no"
      ? { walked: search.walked }
      : {}),
    ...(search.update === 1 || search.update === "1" ? { update: 1 } : {}),
  }),
  beforeLoad: ({ context }) => {
    if (!context.auth.isAuthenticated) {
      throw redirect({ to: "/login" });
    }
  },
  component: MyToursPage,
});

/**
 * Public `/shared/:slug` route (M6-δ / FR-P3.2) — anonymous read-only shared
 * tour. NO `beforeLoad` auth guard: a recipient without an account can open it.
 * Renders its own minimal chrome (not the app shell).
 */
const sharedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/shared/$slug",
  component: SharedTourPage,
});

/**
 * Public `/region-requests/withdraw/:token` (FR-R2) — the link shown once when
 * a region request is made; withdraws it without an account.
 */
const withdrawRegionRequestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/region-requests/withdraw/$token",
  component: WithdrawRegionRequestPage,
});

/** Public `/privacy` route (FR-P13) — the privacy policy; readable without an account. */
const privacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/privacy",
  component: () => <PrivacyPage />,
});

/** Protected `/account` route — set/change password (FR-P5a). */
const accountRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/account",
  beforeLoad: ({ context }) => {
    if (!context.auth.isAuthenticated) {
      throw redirect({ to: "/welcome" });
    }
  },
  component: AccountPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  welcomeRoute,
  loginRoute,
  registerRoute,
  toursRoute,
  accountRoute,
  sharedRoute,
  privacyRoute,
  withdrawRegionRequestRoute,
]);

/**
 * Recoverable error screen. Replaces TanStack's bare default ("Something went
 * wrong! / Hide Error") so a transient render/effect error isn't a dead end:
 * the user can reload (the common cure for a startup race) or retry, and the
 * stack is shown for diagnosis.
 */
function RouteError({ error, reset }: ErrorComponentProps) {
  return (
    <div className="route-error" role="alert">
      <h1>Something went wrong</h1>
      <p className="route-error__msg">{error.message}</p>
      <div className="route-error__actions">
        <button
          type="button"
          className="primary"
          onClick={() => window.location.reload()}
        >
          Reload
        </button>
        <button type="button" onClick={() => reset()}>
          Try again
        </button>
      </div>
      <details className="route-error__details">
        <summary>Details</summary>
        <pre>{error.stack ?? error.message}</pre>
      </details>
    </div>
  );
}

export const router = createRouter({
  routeTree,
  defaultErrorComponent: RouteError,
  // The real auth value is supplied per-render by RouterProvider in main.tsx;
  // this placeholder only satisfies the initial type contract.
  context: { auth: undefined as unknown as AuthContextValue },
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
