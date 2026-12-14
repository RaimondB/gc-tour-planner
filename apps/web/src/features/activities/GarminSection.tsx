// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type FormEvent, type JSX } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KEY_LIFETIMES, type GarminConnection } from "@gctp/shared/garmin";
import {
  connectGarmin,
  disconnectGarmin,
  fetchGarminConnection,
  fetchPrivacyStatus,
  grantConsent,
  syncGarminNow,
} from "../../lib/api.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { PRIVACY_STATUS_KEY } from "../privacy/PrivacySection.js";
import {
  GARMIN_KEY_PAGE,
  expiryReminder,
  garminErrorMessage,
  problemMessage,
  syncResultMessage,
} from "./garmin-format.js";

export const GARMIN_CONNECTION_KEY = ["garmin-connection"] as const;

type Lifetime = (typeof KEY_LIFETIMES)[number];

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString() : "not yet";
const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString() : "";

/**
 * Account → Garmin Connect (FR-A6, ADR-0052): hand GCTP's Garmin sync service
 * a Personal API key once; walks, hikes and rides recorded on a Garmin device then
 * arrive by themselves. Hidden when the server has no sync service.
 */
export function GarminSection(): JSX.Element | null {
  const online = useOnline();
  const qc = useQueryClient();
  const conn = useQuery({
    queryKey: GARMIN_CONNECTION_KEY,
    queryFn: fetchGarminConnection,
  });
  const privacy = useQuery({
    queryKey: PRIVACY_STATUS_KEY,
    queryFn: fetchPrivacyStatus,
  });
  const consented =
    privacy.data?.consents.some((c) => c.purpose === "walks" && c.granted) ??
    false;

  const [replacing, setReplacing] = useState(false);
  const [key, setKey] = useState("");
  const [lifetime, setLifetime] = useState<Lifetime>(365);
  const [agreed, setAgreed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const setConnection = (c: GarminConnection) =>
    qc.setQueryData(GARMIN_CONNECTION_KEY, c);

  const connect = useMutation({
    mutationFn: async () => {
      if (!consented) await grantConsent("walks");
      return connectGarmin({ key, lifetimeDays: lifetime });
    },
    onSuccess: (c) => {
      setConnection(c);
      setKey("");
      setReplacing(false);
      setNotice(
        "Connected. GCTP now looks for walks from the last 90 days; they appear under My tours.",
      );
      void qc.invalidateQueries({ queryKey: PRIVACY_STATUS_KEY });
    },
  });
  const sync = useMutation({
    mutationFn: syncGarminNow,
    onSuccess: (r) => {
      setNotice(syncResultMessage(r));
      void qc.invalidateQueries({ queryKey: GARMIN_CONNECTION_KEY });
      if (r.imported > 0) {
        void qc.invalidateQueries({ queryKey: ["tours"] });
        void qc.invalidateQueries({ queryKey: ["tour-footprints"] });
      }
    },
  });
  const disconnect = useMutation({
    mutationFn: disconnectGarmin,
    onSuccess: () => {
      setNotice("Disconnected. Your imported walks stay.");
      void qc.invalidateQueries({ queryKey: GARMIN_CONNECTION_KEY });
    },
  });

  const c = conn.data;
  if (!c?.available) return null;

  const busy = connect.isPending || sync.isPending || disconnect.isPending;
  const error = connect.error ?? sync.error ?? disconnect.error;
  const reminder = c.connected ? expiryReminder(c) : null;
  const showForm = !c.connected || replacing;

  /** Clear the last action's message before starting another. */
  const fresh = () => {
    setNotice(null);
    connect.reset();
    sync.reset();
    disconnect.reset();
  };

  const onConnect = (e: FormEvent) => {
    e.preventDefault();
    fresh();
    connect.mutate();
  };

  return (
    <section className="auth-card garmin-section">
      <h2 className="auth-card__title">Garmin Connect</h2>
      <p className="auth-card__subtitle">
        Import walks automatically: walks, hikes and bike rides you record on a
        Garmin device are picked up from Garmin Connect once a day, or straight
        away with Sync now. A walk that follows one of your saved tours is added
        to it; one where you looked for a cache you hadn't found becomes a new
        tour, and a recording you stopped and restarted the same day joins it;
        others are skipped. When two devices recorded the same walk, the one
        named &ldquo;GC…&rdquo; is kept, else the watch&rsquo;s.
      </p>

      {notice && (
        <p className="auth-success" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="auth-error" role="alert">
          {garminErrorMessage(error)}
        </p>
      )}

      {c.connected && (
        <>
          <ul className="garmin-section__status">
            <li>
              {c.expired
                ? "Connected, but the key no longer works."
                : `Connected — key valid until ${day(c.expiresAt)}.`}
            </li>
            <li>Last checked: {when(c.lastSyncAt)}</li>
            <li>Walks imported: {c.importedWalks}</li>
          </ul>
          {c.problem && (
            <p className="auth-error" role="note">
              {problemMessage(c.problem)}
            </p>
          )}
          {reminder && (
            <p className="auth-error" role="note">
              {reminder}
            </p>
          )}
          <div className="garmin-section__actions">
            <button
              type="button"
              disabled={busy || !online || c.expired}
              onClick={() => {
                fresh();
                sync.mutate();
              }}
            >
              {sync.isPending ? "Checking…" : "Sync now"}
            </button>
            {!replacing && (
              <button
                type="button"
                disabled={busy || !online}
                onClick={() => setReplacing(true)}
              >
                Use a new key…
              </button>
            )}
            <button
              type="button"
              className="link-button link-button--danger"
              disabled={busy || !online}
              onClick={() => {
                if (
                  window.confirm(
                    "Disconnect Garmin? GCTP's sync service deletes your key; walks imported so far stay.",
                  )
                ) {
                  fresh();
                  disconnect.mutate();
                }
              }}
            >
              Disconnect
            </button>
          </div>
        </>
      )}

      {showForm && (
        <form onSubmit={onConnect} noValidate>
          <ol className="garmin-section__steps">
            <li>
              In Garmin Connect, open{" "}
              <a href={GARMIN_KEY_PAGE} target="_blank" rel="noreferrer">
                Settings → Personal API Key
              </a>{" "}
              and create a key. Garmin shows it only once.
            </li>
            <li>Paste it here and pick the lifetime you chose.</li>
          </ol>
          <p className="garmin-section__note">
            The key lets its holder read your Garmin Connect data. GCTP passes
            it to its separate Garmin sync service, which keeps it encrypted and
            uses it only to fetch your walks, hikes and rides; GCTP itself
            doesn't keep it. Disconnect here or delete the key at Garmin any
            time. See the <Link to="/privacy">privacy policy</Link>.
          </p>

          <label className="auth-field">
            <span>Personal API key</span>
            <input
              type="password"
              name="garmin-key"
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <label className="auth-field">
            <span>Key lifetime</span>
            <select
              name="garmin-key-lifetime"
              value={lifetime}
              onChange={(e) => setLifetime(Number(e.target.value) as Lifetime)}
            >
              {KEY_LIFETIMES.map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </label>

          {!consented && (
            <label className="checkbox">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              <span>
                I agree to GCTP storing my imported walks (their timestamped
                positions and the time at each cache — only for me)
              </span>
            </label>
          )}

          <div className="garmin-section__actions">
            <button
              type="submit"
              className="auth-submit"
              disabled={
                busy ||
                !online ||
                key.trim().length < 16 ||
                (!consented && !agreed) ||
                privacy.isPending
              }
            >
              {connect.isPending ? "Connecting…" : "Connect Garmin"}
            </button>
            {replacing && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setReplacing(false);
                  setKey("");
                  connect.reset();
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
