// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type FormEvent, type JSX } from "react";
import { Link } from "@tanstack/react-router";
import { RegionRequests } from "@gctp/shared";
import { ApiError, requestRegion } from "../../lib/api.js";
import { useAuth } from "../auth/AuthProvider.js";
import {
  TurnstileWidget,
  TURNSTILE_SITE_KEY,
} from "../auth/TurnstileWidget.js";
import {
  clampDiameterKm,
  DIAMETER_STEP_KM,
  MAX_DIAMETER_KM,
  MIN_DIAMETER_KM,
} from "./request-circle.js";

/** What went wrong, in words, from the API's answer. */
export function requestErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 422)
      return "That whole area is already covered: create an account and plan tours there today.";
    if (err.status === 409)
      return `This email already asks for ${RegionRequests.MAX_REQUESTS_PER_EMAIL} regions. Withdraw one with its link first.`;
    if (err.status === 429)
      return "Too many requests from here just now; please try again later.";
    if (err.status === 403 || err.status === 400)
      return "That didn't go through. Please check the form and the human check, and try again.";
  }
  return "Something went wrong; please try again.";
}

/**
 * Ask for a region (FR-R2): the circle placed on the map, its size, the email
 * to tell once the region is supported, the consent box, and the human check.
 * Success shows the link that withdraws the request.
 */
export function RegionRequestForm({
  center,
  diameterKm,
  onDiameterChange,
  onDone,
}: {
  center: [number, number] | null;
  diameterKm: number;
  onDiameterChange: (km: number) => void;
  onDone: () => void;
}): JSX.Element {
  const { user } = useAuth();
  const [email, setEmail] = useState(user?.email ?? "");
  const [consent, setConsent] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaNonce, setCaptchaNonce] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [withdrawUrl, setWithdrawUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const captchaRequired = TURNSTILE_SITE_KEY !== null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!center) return;
    setPending(true);
    setError(null);
    try {
      const { withdrawToken } = await requestRegion({
        email: email.trim(),
        consent: true,
        lat: center[1],
        lon: center[0],
        radiusKm: diameterKm / 2,
        ...(captchaToken ? { turnstileToken: captchaToken } : {}),
      });
      setWithdrawUrl(
        `${window.location.origin}/region-requests/withdraw/${withdrawToken}`,
      );
      onDone();
    } catch (err) {
      setError(requestErrorText(err));
    } finally {
      setPending(false);
      // Turnstile tokens are single-use: a new one for the next try.
      setCaptchaToken(null);
      setCaptchaNonce((n) => n + 1);
    }
  }

  if (withdrawUrl) {
    return (
      <div className="region-request region-request--done" role="status">
        <p>
          <strong>Thanks — your request is in.</strong> It now counts in the
          shading on the map. We'll email you once when GCTP supports your
          region.
        </p>
        <p>
          Changed your mind? This link withdraws it — keep it, it's shown only
          once:
        </p>
        <div className="region-request__link">
          <input
            type="text"
            readOnly
            value={withdrawUrl}
            aria-label="Link to withdraw your request"
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            type="button"
            className="landing__btn-outline"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(withdrawUrl)
                .then(() => setCopied(true))
            }
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="region-request" onSubmit={onSubmit} noValidate>
      <h3 className="region-request__title">Ask for your region</h3>
      <p className="region-request__hint">
        {center
          ? "Move the circle by tapping elsewhere on the map."
          : "Tap the map where you'd like to plan tours."}
      </p>
      <label className="auth-field">
        <span>Size: {diameterKm} km across</span>
        <input
          type="range"
          min={MIN_DIAMETER_KM}
          max={MAX_DIAMETER_KM}
          step={DIAMETER_STEP_KM}
          value={diameterKm}
          onChange={(e) =>
            onDiameterChange(clampDiameterKm(Number(e.target.value)))
          }
        />
      </label>
      <label className="auth-field">
        <span>Your email</span>
        <input
          type="email"
          name="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label className="region-request__consent">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
        />
        <span>
          Email me once when GCTP supports this region. My email and circle are
          kept for that only, at most 24 months (
          <Link to="/privacy">privacy</Link>).
        </span>
      </label>
      {captchaRequired && TURNSTILE_SITE_KEY && (
        <TurnstileWidget
          key={captchaNonce}
          siteKey={TURNSTILE_SITE_KEY}
          onToken={setCaptchaToken}
        />
      )}
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="submit"
        className="landing__cta"
        disabled={
          pending ||
          !center ||
          !consent ||
          email.trim() === "" ||
          (captchaRequired && !captchaToken)
        }
      >
        {pending ? "Sending…" : "Ask for this region"}
      </button>
    </form>
  );
}
