// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type FormEvent, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ApiError,
  approveDevice,
  listDevices,
  revokeDevice,
} from "../../lib/api.js";
import { GARMIN_APP_NOTE, GARMIN_APP_URL } from "../../lib/garmin-app.js";
import { useOnline } from "../shell/ConnectivityProvider.js";

export const DEVICES_KEY = ["devices"] as const;

export function approveErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) {
    return "That code is unknown or expired — start pairing again on the device.";
  }
  if (err instanceof ApiError && err.status === 400) {
    return "Enter the 8-letter code shown on the device.";
  }
  if (err instanceof ApiError && err.status === 429) {
    return "Too many attempts — wait a minute and try again.";
  }
  return "Couldn't pair the device — check your connection.";
}

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "never";
}

/**
 * Account-page section for the Garmin companion app (FR-D1, ADR-0043): enter
 * the code the device shows to pair it, see paired devices, revoke one.
 */
export function DevicesSection(): JSX.Element {
  const online = useOnline();
  const queryClient = useQueryClient();
  const devices = useQuery({ queryKey: DEVICES_KEY, queryFn: listDevices });
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [paired, setPaired] = useState<string | null>(null);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: DEVICES_KEY });

  const approve = useMutation({
    mutationFn: approveDevice,
    onSuccess: async (_v, input) => {
      setPaired(input.name);
      setCode("");
      setName("");
      setError(null);
      // The device collects its token on its next poll (a few seconds).
      setTimeout(() => void refresh(), 6000);
    },
    onError: (err) => setError(approveErrorMessage(err)),
  });
  const revoke = useMutation({ mutationFn: revokeDevice, onSuccess: refresh });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setPaired(null);
    setError(null);
    approve.mutate({ userCode: code, name: name.trim() || "Garmin device" });
  };

  return (
    <section className="auth-card devices-section">
      <h2 className="auth-card__title">Garmin devices</h2>
      <p className="auth-card__subtitle">
        Pair the GCTP app on a Garmin watch or handheld: open the app on the
        device, then enter the code it shows. The device then keeps your tours
        not yet walked as native courses (they start without a connection) and,
        after an activity, asks GCTP to fetch the walk from Garmin Connect —
        both can be switched off in the app's Settings.
      </p>
      {GARMIN_APP_URL && (
        <p className="auth-card__subtitle">
          No app on your device yet?{" "}
          <a href={GARMIN_APP_URL} target="_blank" rel="noopener noreferrer">
            <strong>Get it in the Connect IQ Store ↗</strong>
          </a>{" "}
          on your phone.
        </p>
      )}
      {GARMIN_APP_NOTE && (
        <p className="auth-card__subtitle">{GARMIN_APP_NOTE}</p>
      )}

      <form onSubmit={onSubmit} noValidate>
        {paired && (
          <p className="auth-success" role="status">
            {paired} is paired — the device picks it up within a few seconds.
          </p>
        )}
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <label className="auth-field">
          <span>Code on the device</span>
          <input
            type="text"
            name="device-code"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="XXXX-XXXX"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-describedby="device-code-hint"
          />
          <small id="device-code-hint" className="auth-field__hint">
            Only enter a code your own device shows right now — never one
            someone sent you: whoever has that device gets your tours.
          </small>
        </label>
        <label className="auth-field">
          <span>Device name</span>
          <input
            type="text"
            name="device-name"
            autoComplete="off"
            maxLength={40}
            placeholder="e.g. Fenix 8"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button
          type="submit"
          className="auth-submit"
          disabled={approve.isPending || !online || code.trim() === ""}
          title={online ? undefined : "Pairing needs a connection."}
        >
          {approve.isPending ? "Pairing…" : "Pair device"}
        </button>
      </form>

      {devices.data && devices.data.length > 0 && (
        <ul
          className="route-profiles__list devices-section__list"
          aria-label="Paired devices"
        >
          {devices.data.map((d) => (
            <li key={d.id} className="route-profiles__item">
              <span>
                <strong>{d.name}</strong>
                <small>
                  {" "}
                  paired {when(d.createdAt)} · last used {when(d.lastUsedAt)}
                </small>
              </span>
              <button
                type="button"
                className="link-button link-button--danger"
                disabled={revoke.isPending || !online}
                onClick={() => {
                  if (
                    window.confirm(
                      `Revoke ${d.name}? It will need to be paired again.`,
                    )
                  ) {
                    revoke.mutate(d.id);
                  }
                }}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
