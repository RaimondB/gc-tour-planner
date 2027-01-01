// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX, ReactNode } from "react";
import { RETENTION_MONTHS as REGION_REQUEST_MONTHS } from "@gctp/shared/region-requests";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  PRIVACY_VERSION,
  SESSION_IDLE_DAYS,
  SESSION_MAX_DAYS,
  type PolicyFacts,
} from "@gctp/shared/privacy";
import { fetchPrivacyPolicy } from "../../lib/api.js";
import { mapHosts } from "../../lib/map-style.js";
import {
  analyticsEnabled,
  operatorComplete,
  turnstileEnabled,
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

const days = (n: number) => `${n} days`;

/**
 * Public privacy policy (FR-P13, ADR-0045). The deployment's facts — including
 * the log and backup retention that is actually enforced — come from the API
 * at runtime (GET /privacy/policy).
 */
export function PrivacyPage(): JSX.Element {
  const facts = useQuery({
    queryKey: ["privacy-policy"],
    queryFn: fetchPrivacyPolicy,
    retry: 1,
  });
  if (facts.data) {
    return (
      <PrivacyPolicy
        facts={facts.data}
        browser={{
          analytics: analyticsEnabled(),
          turnstile: turnstileEnabled(),
          mapHosts: mapHosts(),
        }}
      />
    );
  }
  return (
    <div className="privacy-page">
      <h1>Privacy policy</h1>
      <p role="status">
        {facts.isError
          ? "The policy couldn't be loaded — check your connection and reload."
          : "Loading…"}
      </p>
    </div>
  );
}

/**
 * The policy text. Keep it true: a PR that stores a new kind of personal data
 * updates this text and bumps PRIVACY_VERSION.
 */
/** What this build makes the browser contact (from the build's own config). */
export interface BrowserServices {
  analytics: boolean;
  turnstile: boolean;
  mapHosts: string[];
}

export function PrivacyPolicy({
  facts,
  browser,
}: {
  facts: PolicyFacts;
  browser: BrowserServices;
}): JSX.Element {
  const analytics = browser.analytics;
  const labs = facts.services.adventureLabs;
  const notSet = "not filled in by the operator of this site yet";
  return (
    <div className="privacy-page">
      <p>
        <Link to="/welcome">← GC Tour Planner</Link>
      </p>
      <h1>Privacy policy</h1>
      <p className="privacy-page__version">Version {PRIVACY_VERSION}</p>

      {!operatorComplete(facts) && (
        <p className="privacy-page__warning" role="note">
          Some details about who runs this site are missing below. Until the
          operator fills them in, this page is incomplete.
        </p>
      )}

      <h2>Who is responsible</h2>
      <p>
        This GC Tour Planner site is run by{" "}
        <Fact value={facts.controller} missing={notSet} />. Questions about your
        data:{" "}
        {facts.contact ? (
          contactLink(facts.contact)
        ) : (
          <Fact value={null} missing={notSet} />
        )}
        .
      </p>

      <h2>What is stored, and why</h2>
      <ul>
        <li>
          <strong>Your account:</strong> email address, display name, whether
          Google has confirmed that address, and your password if you set one,
          stored only as a one-way hash; optionally your Geocaching account
          GUID, used only to look up your Adventure Lab progress
          {labs ? (
            <> (it is sent to {labs} for that — see below)</>
          ) : null}. <em>Why:</em> to run your account.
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
          <strong>Where you updated Adventure Labs:</strong> the areas (a centre
          and radius) for which you asked this site to update Adventure Labs,
          and when. <em>Why:</em> to tell you when the Adventure Labs in the
          area you are planning haven't been updated recently. Deleted after 60
          days.
        </li>
        <li>
          <strong>Paired Garmin devices:</strong> the name you gave the device
          and when it was paired and last used; the device's key only as a
          one-way hash. On the device itself, the GCTP device app keeps its key,
          its settings, the list of your tours still to do (with{" "}
          <em>Show walked tours</em> on, the done ones too) and the courses
          (route and cache positions) of the tours you download or start. A tour
          is done when you have walked it, or found all its caches that can
          still be found.
          <p>
            Courses stay on the device until you remove them in the app, one by
            one or with <em>Clean up</em>, also when the tour is done or
            deleted. When you unpair the device, the app removes all its courses
            and lists; if you do that on the Account page, it happens the next
            time the app opens with a connection. If you use Garmin Explore, it
            may keep its own copies of the courses; delete those there too. If
            you delete the app without unpairing, its courses may stay in the
            device's Courses until you delete them there.
          </p>
          <p>
            On a device that takes GPX files (a handheld), with{" "}
            <em>Caches as geocaches</em> on, the app also fetches the caches of
            the tours you download or start, as geocaches: their code, name,
            type, size, difficulty, terrain, hint and whether you found them.
            The device keeps these in its own geocache files, which the app
            can&rsquo;t remove, also not when you unpair it: switch them off or
            delete them on the device (over USB).
          </p>
          <p>
            On a watch, with <em>Caches as locations</em> on (off by default),
            the app also keeps the cache positions of the tours on the watch.
            The caches of the tour you start appear as numbered places among the
            watch&rsquo;s own saved locations. If you use Garmin Explore, it may
            copy them. The app removes them from the watch when you start
            another tour, turn the setting off or unpair the watch, and after
            the walk, the next time it opens with a connection. Turn the setting
            off before you delete the app, or they stay until you delete them on
            the watch.
          </p>
          <p>
            To show how far each tour starts from you and list the nearest
            first, the app reads the device's position. When it fetches your
            tour list it sends that position rounded to about 1 km, so this site
            can send the tours that start closest to you; the site uses it only
            to sort that list and doesn&rsquo;t store or log it. <em>Why:</em>{" "}
            so the device can show and navigate your tours, also without a
            connection, and, if you have many tours, the list holds the ones
            nearest to you.
          </p>
        </li>
        <li>
          <strong>Walks you import</strong> (only with your consent): the walk's
          timestamped positions (thinned to about one every 5 seconds or 10
          metres), the time you spent at each of your caches on it with what you
          say happened there (found, didn't find, skipped), and statistics
          derived from them (distance, duration, walking speed, stops); and,
          when a walk matches none of your tours, the &ldquo;ad hoc&rdquo; tour
          made from it. The uploaded file itself is not kept. <em>Why:</em> to
          show your walked route next to the planned one and, later, to suggest
          planning values such as your walking speed. Reading a walk to preview
          it stores nothing. You can delete single walks, and withdraw this
          consent at any time; all your walks and the ad hoc tours made from
          them are then deleted.
        </li>
        <li>
          <strong>Region requests</strong> (only with your consent, no account
          needed): the email address you leave, the circle you draw on the
          coverage map, and when. <em>Why:</em> to count how many people ask for
          each area, so we know where to add regions, and to email you{" "}
          <em>once</em> when your region is supported. Only the operator sees
          your email and circle; the public map shows how many people ask per
          area, never who or exactly where. Kept until that one email is sent,
          for at most {REGION_REQUEST_MONTHS} months; withdraw it any time with
          the link shown when you made it. A request made with your
          account&apos;s email is part of your data download and is deleted with
          your account. The address isn&apos;t verified: if you get our email
          without having asked, someone else entered your address.
        </li>
        {facts.services.garminSync && (
          <li>
            <strong>Your Garmin Connect link</strong> (only if you connect it,
            and only with the walks consent): the Personal API key you create at
            Garmin is passed once to this site&rsquo;s separate Garmin sync
            service, which keeps it encrypted — this site itself does not keep
            it. With the key, the service gets an access token from Garmin that
            works for at most 24 hours. It keeps that encrypted too. The service
            also keeps when you connected, when the key expires, when it last
            checked, the last problem it had, when your newest walk started, how
            many walks it handed over and, for 60 days, which Garmin activities
            it has already handled. With a walk from Garmin this site keeps its
            name, whether it was walked or cycled, and whether the device
            recorded heart rate (not the heart rate itself), to keep the best of
            two recordings of one walk and to learn your walking speed from
            walks only. When you delete a walk from Garmin, or its tour, its
            Garmin activity id is kept so it isn&rsquo;t imported again; it is
            deleted with the walks consent or your account. <em>Why:</em> to
            import your walks, hikes and rides automatically. Disconnecting,
            withdrawing the walks consent or deleting your account deletes the
            key and the token.
          </li>
        )}
        <li>
          <strong>Your position in the app</strong> ("near me", following a
          tour) stays in your browser. It is sent to the server only to replan
          an ad-hoc walk, and then used for that request only — never stored or
          logged.
        </li>
        <li>
          <strong>Finds not sent yet:</strong> when you mark a cache as found
          without a connection, or take that back, the change waits in this
          browser, with your account id, the cache&rsquo;s id and the time,
          until it can be sent from your account — also after you sign out.
          Deleting your account from this browser removes it.
        </li>
        <li>
          <strong>Your planner in this browser:</strong> after you sign out,
          this browser keeps your planner settings — the place you searched, the
          map view and choices, your chosen profiles, a drawn area, changed
          routes, how you sort and filter My Tours, and whether you count
          official finds only — under your account&rsquo;s internal id (no name
          or email). They are there when you sign in again; the app
          doesn&rsquo;t show them to another account. Files you shared to GCTP
          but did not import wait for a day at most, and only while you are
          signed in: they are deleted when you sign out or your session has
          expired. A file shared while nobody is signed in is not kept. Deleting
          your account from this browser removes all of this. If the connection
          drops, or you close the browser, before the deletion is confirmed,
          your settings, shared files and finds not sent yet can stay in this
          browser; clearing this site&rsquo;s data removes them.
        </li>
        <li>
          <strong>Technical data:</strong> two cookies — your sign-in session
          and a security token — both strictly necessary. A sign-in session ends
          after {days(SESSION_IDLE_DAYS)} without use, and{" "}
          {days(SESSION_MAX_DAYS)} after you signed in at the latest. The
          cookies stay in your browser until you sign out, for up to{" "}
          {days(SESSION_MAX_DAYS)}.{" "}
          {facts.services.googleSignIn && (
            <>
              While you sign in with Google there is a third cookie, for at most
              10 minutes. It checks that you finish in the same browser.{" "}
            </>
          )}
          To stop abuse, requests are counted per IP address for a few minutes.
          The web server logs each request with a <em>shortened</em> IP address
          (its last part removed), the page requested and, from a watch app, the
          app version and watch model; these logs are deleted after{" "}
          {days(facts.logRetentionDays)}.{" "}
          {facts.services.googleSignIn && (
            <>
              If a first Google sign-in is interrupted, we remember for at most
              30 days that we still have to show you a message about it.{" "}
            </>
          )}
          The application's own logs record errors and timings — not your IP
          address, email or what you upload. The hosting and network provider
          named below may keep its own connection logs under its own terms.{" "}
          <em>Why:</em> security and keeping the service running.
        </li>
        {analytics && (
          <li>
            <strong>Page statistics:</strong> cookieless, anonymous visit counts
            (Cloudflare Web Analytics). No profile of you is built.
          </li>
        )}
      </ul>

      <h2>Where it is kept, and who sees it</h2>
      <p>
        On servers run for this site (
        <Fact value={facts.hosting} missing={notSet} />
        ). Your data is not sold, not used for advertising and not shared with
        anyone beyond the services listed below, each only for what is described
        there. Geocache data comes only from your own uploads and is never
        passed on.
      </p>
      <h2>Other services that receive personal data</h2>
      <p>
        Only these services outside this site receive anything that can identify
        you, and only for this:
      </p>
      <ul>
        <li>
          <strong>Map:</strong> your browser loads map images and labels from{" "}
          {browser.mapHosts.length > 0
            ? browser.mapHosts.join(", ")
            : "the map provider"}
          . Those servers receive your IP address (with the part of the map you
          are looking at), under their own privacy terms.
        </li>
        <li>
          <strong>Offline maps:</strong> when you save a tour&rsquo;s map, your
          browser downloads it from OpenFreeMap (tiles.openfreemap.org). It
          receives your IP address and the area you save. The map stays in this
          browser until you remove it, delete the tour or sign out.
        </li>
        {labs && (
          <li>
            <strong>Adventure Labs ({labs}, Lab2Gpx):</strong> if you entered
            your Geocaching account GUID on the Account page, it is sent along
            when this site fetches Adventure Labs for a plan, so Lab2Gpx can
            report which stages you completed. The request comes from this
            site's server, not from your device. Remove the GUID to stop sending
            it.
          </li>
        )}
        {facts.services.googleSignIn && (
          <li>
            <strong>Sign in with Google:</strong> only if you choose it. Google
            then knows you signed in to this site; this site receives your email
            address, name and Google account id. It uses the address and name
            for your account, and doesn&rsquo;t store the Google account id.
          </li>
        )}
        {browser.turnstile && (
          <li>
            <strong>Sign-up check:</strong> the registration page and the region
            request on the home page use Cloudflare Turnstile to tell people
            from bots; it runs in your browser and Cloudflare sees that visit.
          </li>
        )}
        {facts.services.garminSync && (
          <li>
            <strong>Garmin Connect:</strong> if you connected it, the sync
            service uses your key to ask Garmin, from this site&rsquo;s server,
            for the list of your walks, hikes and rides, and for the whole
            recording of each new one. Garmin sends more than the service needs:
            the list also has details such as your name at Garmin, distance and
            average heart rate, and a recording has everything your device
            measured, which can include your heart rate during the walk. The
            service passes on to this site only the activity&rsquo;s Garmin id
            and name, the positions with their times, whether you walked or
            cycled, and whether there was a heart rate. It doesn&rsquo;t keep
            the list or the recordings, and it doesn&rsquo;t ask for other
            activities. This site keeps a walk from Garmin only if you visited a
            cache on it that wasn&rsquo;t yet marked as found here when the walk
            began; it stores nothing of the others. Garmin sees these requests,
            under its own privacy terms. Garmin doesn&rsquo;t let a key be
            limited to activities — it could read more of your Garmin data —
            which is why only the sync service holds it.
          </li>
        )}
        <li>
          <strong>Garmin (Garmin Connect app):</strong> the GCTP device app on a
          watch or handheld reaches this site through the Garmin Connect app on
          your phone — Garmin's software. Everything the device exchanges with
          this site passes through it: the device's key, its rough position when
          it asks for your tours, your list of saved tours, and the route and
          cache positions of your tours (which can include where you park); and,
          when an activity ends and <em>Sync walks after an activity</em> is on,
          a request asking this site to fetch your walks from Garmin now — it
          carries nothing from the activity. This happens only when you use the
          device app, under Garmin's privacy terms.
        </li>
      </ul>

      <h2>How long</h2>
      <p>
        Until you delete it, or delete your account — except where a shorter
        time is named above. Backups are deleted after{" "}
        {days(facts.backupRetentionDays)}, so anything you delete is gone from
        every copy by then. If a backup ever has to be restored, accounts
        deleted since are deleted again straight away.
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
          where they are shown, a region request with its withdraw link, or
          everything at once with <Link to="/account">Account</Link> → Privacy →{" "}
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
