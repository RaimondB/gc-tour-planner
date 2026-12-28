// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type FormEvent, type JSX } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeleteAccountInput } from "@gctp/shared/privacy";
import {
  ApiError,
  PRIVACY_EXPORT_URL,
  deleteAccount,
  fetchPrivacyStatus,
  isAccountMissing,
  withdrawConsent,
} from "../../lib/api.js";
import { removeAdhocTourCopies, timeLimit } from "../../lib/local-data.js";
import { toursChanged } from "../../lib/refresh.js";
import { useAuth } from "../auth/AuthProvider.js";
import { useOnline } from "../shell/ConnectivityProvider.js";

export const PRIVACY_STATUS_KEY = ["privacy-status"] as const;

/** What withdrawing each consent deletes — shown before the user confirms. */
const CONSENT_LABEL: Record<string, { name: string; deletes: string }> = {
  walks: {
    name: "Storing your imported walks",
    deletes: "all your stored walks and the ad-hoc tours made from them",
  },
};

export function deleteErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 400)
    return "That email doesn't match this account.";
  if (isAccountMissing(err))
    return "This account no longer exists. Reload this page to finish.";
  if (err instanceof ApiError && err.status === 403)
    return "The password is incorrect.";
  if (err instanceof ApiError && err.status === 429)
    return "Too many attempts — wait a minute and try again.";
  // No answer, or a failure halfway: the account may be gone.
  if (!(err instanceof ApiError) || err.status >= 500)
    return "The server didn't confirm that your account was deleted. Reload this page while you're online. If you're signed out, your account was deleted. If you're still signed in, try again.";
  return "Couldn't delete the account — reload this page and try again.";
}

const date = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString() : "";

/**
 * Account → Privacy (FR-P13–FR-P16, ADR-0045): the policy, consents with
 * withdraw, download my data, delete my account.
 */
export function PrivacySection(): JSX.Element {
  const online = useOnline();
  const { user, accountDeleted, accountMissing } = useAuth();
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: PRIVACY_STATUS_KEY,
    queryFn: fetchPrivacyStatus,
  });
  const [confirming, setConfirming] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const withdraw = useMutation({
    mutationFn: withdrawConsent,
    onSuccess: async (_, purpose) => {
      // Their walks are deleted, and the tours made from them: here too.
      if (purpose === "walks") {
        void toursChanged(qc);
        if (user) await timeLimit()(removeAdhocTourCopies(user.id));
      }
      return qc.invalidateQueries({ queryKey: PRIVACY_STATUS_KEY });
    },
  });
  const remove = useMutation({
    mutationFn: (input: DeleteAccountInput) => deleteAccount(input, user),
    onSuccess: async () => {
      await accountDeleted();
      window.location.assign("/welcome");
    },
    onError: (err) => {
      setError(deleteErrorMessage(err));
      if (isAccountMissing(err)) void accountMissing();
    },
  });

  const onDelete = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    remove.mutate({ email, password: password || undefined });
  };

  return (
    <section className="auth-card privacy-section">
      <h2 className="auth-card__title">Privacy</h2>
      <p className="auth-card__subtitle">
        What GCTP stores about you and why:{" "}
        <Link to="/privacy">privacy policy</Link>
        {status.data && <> (version {status.data.policyVersion})</>}.
      </p>

      <h3 className="privacy-section__heading">Consents</h3>
      <ul className="route-profiles__list">
        {(status.data?.consents ?? []).map((c) => {
          const label = CONSENT_LABEL[c.purpose] ?? {
            name: c.purpose,
            deletes: "the data stored for it",
          };
          return (
            <li key={c.purpose} className="route-profiles__item">
              <span>
                <strong>{label.name}</strong>
                <small className="route-profiles__desc">
                  {c.granted
                    ? `Given on ${date(c.grantedAt)} (policy ${c.policyVersion}).`
                    : "Not given — you'll be asked when it's needed."}
                </small>
              </span>
              {c.granted && (
                <button
                  type="button"
                  className="link-button link-button--danger"
                  disabled={withdraw.isPending || !online}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Withdraw this consent? This deletes ${label.deletes}, now.`,
                      )
                    ) {
                      withdraw.mutate(c.purpose);
                    }
                  }}
                >
                  Withdraw
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <h3 className="privacy-section__heading">Your data</h3>
      <p>
        <a
          className="privacy-section__download"
          href={PRIVACY_EXPORT_URL}
          download
        >
          Download my data
        </a>{" "}
        — one file with everything GCTP stores about you.
      </p>

      {!confirming ? (
        <button
          type="button"
          className="link-button link-button--danger"
          onClick={() => setConfirming(true)}
        >
          Delete my account…
        </button>
      ) : (
        <form
          className="privacy-section__delete"
          onSubmit={onDelete}
          noValidate
        >
          <p className="auth-error" role="note">
            This permanently deletes your account and everything in it —
            uploads, caches and finds, saved tours, profiles, paired devices and
            walks — and signs you out on every device. It can't be undone.
          </p>
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
          <label className="auth-field">
            <span>Type your account email to confirm</span>
            <input
              type="email"
              name="confirm-email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className="auth-field">
            <span>Password</span>
            <input
              type="password"
              name="confirm-password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <small className="auth-field__hint">
              Leave empty if you only sign in with Google.
            </small>
          </label>
          <div className="privacy-section__actions">
            <button
              type="submit"
              className="auth-submit privacy-section__danger"
              disabled={remove.isPending || !online || email.trim() === ""}
            >
              {remove.isPending ? "Deleting…" : "Delete my account permanently"}
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
