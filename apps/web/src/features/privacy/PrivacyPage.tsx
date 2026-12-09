// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX, ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { PRIVACY_VERSION } from "@gctp/shared/privacy";
import {
  operatorComplete,
  privacyOperator,
  type PrivacyOperator,
} from "../../lib/privacy-config.js";

function Fact({
  value,
  missing,
}: {
  value: string | null;
  missing: string;
}): JSX.Element {
  return value ? (
    <>{value}</>
  ) : (
    <em className="privacy-page__missing">{missing}</em>
  );
}

function contactLink(contact: string): ReactNode {
  if (/^https?:\/\//.test(contact)) return <a href={contact}>{contact}</a>;
  if (contact.includes("@")) return <a href={`mailto:${contact}`}>{contact}</a>;
  return contact;
}

/**
 * Public privacy policy (FR-P13, ADR-0045). The text describes what the
 * software stores; the operator's details come from deployment config. Keep it
 * true: a PR that stores a new kind of personal data updates this page and
 * bumps PRIVACY_VERSION.
 */
export function PrivacyPage({
  operator = privacyOperator(),
}: {
  operator?: PrivacyOperator;
}): JSX.Element {
  const op = operator;
  const notSet = "not filled in by the operator of this site yet";
  return (
    <div className="privacy-page">
      <p>
        <Link to="/welcome">← GC Tour Planner</Link>
      </p>
      <h1>Privacy policy</h1>
      <p className="privacy-page__version">Version {PRIVACY_VERSION}</p>

      {!operatorComplete(op) && (
        <p className="privacy-page__warning" role="note">
          Some details about who runs this site are missing below. Until the
          operator fills them in, this page is incomplete.
        </p>
      )}

      <h2>Who is responsible</h2>
      <p>
        This GC Tour Planner site is run by{" "}
        <Fact value={op.controller} missing={notSet} />. Questions about your
        data:{" "}
        {op.contact ? (
          contactLink(op.contact)
        ) : (
          <Fact value={null} missing={notSet} />
        )}
        .
      </p>

      <h2>What is stored, and why</h2>
      <ul>
        <li>
          <strong>Your account:</strong> email address, display name, and either
          your password — stored only as a one-way hash — or your Google account
          id if you sign in with Google; optionally your Geocaching account GUID
          (for Adventure Lab progress). <em>Why:</em> to run your account.
        </li>
        <li>
          <strong>What you upload and make:</strong> your Pocket Query / GPX
          files and the caches and finds in them, your saved tours (including
          their start and parking spots), and your route and landuse profiles.{" "}
          <em>Why:</em> to plan tours for you. Only you can see them — except a
          tour you share by link, which shows that tour only, without your name
          or email.
        </li>
        <li>
          <strong>Paired Garmin devices:</strong> the name you gave the device
          and when it was paired and last used; the device's key only as a
          one-way hash. <em>Why:</em> so the device can fetch your tours.
        </li>
        <li>
          <strong>Walks you import</strong> (only with your consent): the
          timestamped positions of the walk, the time spent at each cache and
          the statistics derived from them. <em>Why:</em> to show your walked
          route and suggest planning values. You can withdraw this consent at
          any time; your walks are then deleted.
        </li>
        <li>
          <strong>Your position in the app</strong> ("near me", following a
          tour) stays in your browser. It is sent to the server only to replan
          an ad-hoc walk, and then used for that request only — never stored or
          logged.
        </li>
        <li>
          <strong>Technical data:</strong> two cookies — your sign-in session
          and a security token — both strictly necessary; sign-in sessions end
          after a period of inactivity. To stop abuse, requests are counted per
          IP address for a few minutes. The web server and its network edge log
          IP addresses and requested pages; these logs are kept for{" "}
          <Fact value={op.logRetention} missing={notSet} />. <em>Why:</em>{" "}
          security and keeping the service running.
        </li>
        {op.analytics && (
          <li>
            <strong>Page statistics:</strong> cookieless, anonymous visit counts
            (Cloudflare Web Analytics). No profile of you is built.
          </li>
        )}
      </ul>

      <h2>Where it is kept, and who sees it</h2>
      <p>
        On servers run for this site (
        <Fact value={op.hosting} missing={notSet} />
        ). Your data is not sold, not used for advertising and not shared with
        anyone. Geocache data comes only from your own uploads and is never
        passed on.
      </p>

      <h2>How long</h2>
      <p>
        Until you delete it, or delete your account. Backups are kept for{" "}
        <Fact value={op.backupRetention} missing={notSet} /> and then removed.
      </p>

      <h2>Your rights, and where to use them</h2>
      <ul>
        <li>
          <strong>See and take your data:</strong>{" "}
          <Link to="/account">Account</Link> → Privacy →{" "}
          <em>Download my data</em> (one file with everything stored about you).
        </li>
        <li>
          <strong>Correct it:</strong> on the <Link to="/account">Account</Link>{" "}
          page and where the data is shown.
        </li>
        <li>
          <strong>Delete it:</strong> delete tours, uploads, devices and walks
          where they are shown, or everything at once with{" "}
          <Link to="/account">Account</Link> → Privacy →{" "}
          <em>Delete my account</em>.
        </li>
        <li>
          <strong>Withdraw consent:</strong> <Link to="/account">Account</Link>{" "}
          → Privacy; the data stored with that consent is deleted straight away.
        </li>
        <li>
          <strong>Complain:</strong> to the data protection authority in your
          country.
        </li>
      </ul>

      <h2>Changes</h2>
      <p>
        When what is stored or why changes, the version above changes and you
        see a notice in the app the next time you sign in.
      </p>
    </div>
  );
}
