// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState, type JSX } from "react";
import { RouterProvider } from "@tanstack/react-router";
import { useAuth } from "./features/auth/AuthProvider.js";
import { setUnauthorizedHandler } from "./lib/api.js";
import { SIGN_IN_TO_SHARE, router } from "./router.js";

/**
 * Bridges the auth context into the router's context and registers the global
 * 401 → /login interceptor. Holds back the router until the initial `/auth/me`
 * probe resolves, so the `/` route's guard never sees a transient "anonymous"
 * and flashes the login screen for an already-signed-in user.
 *
 * While the account's state is being reset (status "pending" again) the pages
 * are unmounted. They return only after the route guards ran for the new
 * account: a page that opened with the previous one would act on it, like the
 * sign-in page, which sends a signed-in user to the planner.
 */
export function AppRouter(): JSX.Element {
  const auth = useAuth();
  const { status, sessionEnded } = auth;
  const expired = useRef(false);
  /** The open route was chosen for the previous account. */
  const [routeOutdated, setRouteOutdated] = useState(false);
  if (status === "pending" && !routeOutdated && router.state.matches.length > 0)
    setRouteOutdated(true);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      // A 401 on an authenticated call means the session lapsed server-side.
      expired.current = true;
      void sessionEnded();
    });
    return () => setUnauthorizedHandler(null);
  }, [sessionEnded]);

  useEffect(() => {
    if (status === "authenticated") expired.current = false;
    if (!routeOutdated || status === "pending") return;
    let live = true;
    router.update({ ...router.options, context: { auth } });
    const toSignIn = expired.current && status === "unauthenticated";
    expired.current = false;
    void (
      toSignIn
        ? router.navigate(
            auth.shareDropped ? SIGN_IN_TO_SHARE : { to: "/login" },
          )
        : router.invalidate()
    )
      .catch(() => {
        /* the router shows its own error page */
      })
      .then(() => {
        if (live) setRouteOutdated(false);
      });
    return () => {
      live = false;
    };
  }, [auth, status, routeOutdated]);

  if (status === "pending" || routeOutdated) {
    return (
      <div className="auth-loading" role="status">
        Loading…
      </div>
    );
  }

  return <RouterProvider router={router} context={{ auth }} />;
}
