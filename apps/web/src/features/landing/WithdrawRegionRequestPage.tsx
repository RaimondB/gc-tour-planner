// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type JSX } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { withdrawRegionRequest } from "../../lib/api.js";
import { Logo } from "../shell/Logo.js";

/**
 * Withdraw a region request with the link shown when it was made (FR-R2).
 * A button, not an automatic call: link previewers that open the URL must not
 * withdraw it.
 */
export function WithdrawRegionRequestPage(): JSX.Element {
  const { token } = useParams({ from: "/region-requests/withdraw/$token" });
  const [state, setState] = useState<"idle" | "pending" | "done" | "error">(
    "idle",
  );

  async function withdraw() {
    setState("pending");
    try {
      await withdrawRegionRequest(token);
      setState("done");
    } catch {
      setState("error");
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Logo size={48} />
        <h1 className="auth-card__title">Withdraw your region request</h1>
        {state === "done" ? (
          <p className="auth-success" role="status">
            Your request is withdrawn: your email and circle are deleted.
          </p>
        ) : (
          <>
            <p className="auth-card__subtitle">
              This deletes your email and the circle you drew. You can always
              ask again on the <Link to="/welcome">home page</Link>.
            </p>
            {state === "error" && (
              <p className="auth-error" role="alert">
                That didn't work; please try again in a moment.
              </p>
            )}
            <button
              type="button"
              className="auth-submit"
              disabled={state === "pending"}
              onClick={() => void withdraw()}
            >
              {state === "pending" ? "Withdrawing…" : "Withdraw my request"}
            </button>
          </>
        )}
        <p>
          <Link to="/welcome">Back to GCTP</Link>
        </p>
      </div>
    </div>
  );
}
