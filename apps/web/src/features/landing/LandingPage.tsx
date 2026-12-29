// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { lazy, Suspense, useEffect, useRef, useState, type JSX } from "react";
import { Link } from "@tanstack/react-router";
import { Logo } from "../shell/Logo.js";
import { analyticsEnabled } from "../../lib/cloudflare-analytics.js";
import { GARMIN_APP_NOTE, GARMIN_APP_URL } from "../../lib/garmin-app.js";

const REPO_URL = "https://github.com/RaimondB/gc-tour-planner";

/** One of the three "how it works" steps, mirroring the in-app JourneyRail. */
interface Step {
  readonly n: number;
  readonly title: string;
  readonly body: string;
  readonly img: string;
  readonly alt: string;
}

const STEPS: readonly Step[] = [
  {
    n: 1,
    title: "Find caches",
    body: "Upload your Pocket Query or GPX, then filter by cache type, attributes, and surroundings — prefer forest and parks over urban filler.",
    img: "/landing/step-1-find.webp",
    alt: "The planner showing geocaches on the map with the Find caches filter controls.",
  },
  {
    n: 2,
    title: "Pick a cluster",
    body: "The planner discovers dense clusters of caches that fit a walking-loop distance and time budget, and ranks the best candidates — or draw around an area on the map, or build your own set by hand, and plan that instead.",
    img: "/landing/step-2-cluster.webp",
    alt: "Discovered cache clusters previewed on the map, ready to choose from.",
  },
  {
    n: 3,
    title: "Plan & export",
    body: "Get an optimised closed loop that starts and finishes at a sensible parking spot, with a score breakdown — then save it or export GPX for the field.",
    img: "/landing/step-3-plan.webp",
    alt: "A planned closed walking loop with a parking marker and route on the map.",
  },
];

/**
 * A shipped capability worth advertising. KEEP IN SYNC with what the app
 * actually does: when a PR changes what users can do, update this list in the
 * same PR (docs-policy.md / PR checklist / CLAUDE.md "marketing page parity").
 */
const FEATURES: readonly {
  title: string;
  body: string;
  link?: { text: string; href: string } | null;
  note?: string | null;
}[] = [
  {
    title: "GPX import, kept private",
    body: "Bring your own Groundspeak Pocket Queries: drop the PQ zip as it downloads, or on Android share it straight to the app. Uploaded caches are isolated per user — visible only to you. When the caches or Adventure Labs in the area you're planning are getting old, the planner says so and lets you update them in a tap or two, and a data-age map shows where your caches need a fresh Pocket Query. Caches your newer Pocket Queries of an area no longer include — most likely archived — are cleaned up, or kept and flagged when one of your tours holds them.",
  },
  {
    title: "Type, rating & attribute filters",
    body: "Hard-filter by cache type, difficulty and terrain range, and Groundspeak attributes (dog-allowed, needs special tool, and more).",
  },
  {
    title: "Route profiles",
    body: "Your style lives in a profile — which caches, what makes a walk interesting, time per cache, walking pace — so the planner stays simple: per tour you only pick the radius (or drag the search circle’s edge on the map), how far, how long, where to start and whether to include Adventure Labs. Nothing changes by accident while you scroll. Start from built-in presets like Quick traditionals, Forest walk or Adventure Lab day.",
  },
  {
    title: "Surroundings-aware scoring",
    body: "Soft preferences scored against OpenStreetMap landuse — favour forest and parks, avoid residential filler.",
  },
  {
    title: "Cluster discovery — or build your own",
    body: "Automatically detects dense clusters of caches that admit a closed walking loop within your budget, or draw your own area on the map — the planner trims it to your budget, and a bigger budget fits more of it in — or hand-pick a set. A cache-density map shows where caches bunch up with your filters, so you can spot a good area at a glance. Discovery favours clusters near the centre of your search and skips caches already in your saved tours, so it keeps finding new ground — both adjustable. When a cache is left out, the planner tells you why.",
  },
  {
    title: "Adventure Lab aware",
    body: "Folds Adventure Labs into your loop — kept whole, and linear adventures routed stage-by-stage in the right order, with normal caches in between. Choose whether labs join cluster discovery at all.",
  },
  {
    title: "Adventure Lab progress",
    body: "Add your Geocaching account GUID and completed Adventure Lab stages are crossed off automatically — finished adventures drop out of planning like any found cache, partly-done ones keep only their remaining stages.",
  },
  {
    title: "Parking-aware loops",
    body: "Frames each loop around real parking — GPX parking waypoints, OSM parking facilities, or the nearest routable road. Walking to a cache with no mapped path counts in the distance, and those stretches are drawn dotted on the map so you know to check them.",
  },
  {
    title: "Saved tours & Google sign-in",
    body: "Create an account or sign in with Google, then save your planned tours and pick up where you left off — edit and re-save a tour, or save a copy.",
  },
  {
    title: "Saved tours on the map",
    body: "Your saved loops show on the planner map, and their caches carry a badge, so you can see at a glance which areas you've already covered. Show all of them, only the ones still to do, or only the done ones — walked, or with every cache found. Each tour says how many caches it still has to find, counted from your finds on geocaching.com and in Adventure Lab, and optionally the ones you mark found here. Click one to open it. No signal on the way? Save a tour's map on your device before you go, and mark caches as found all the same: they are sent once you're back online. A tour whose caches have since been archived is flagged, so you can replan it without them or delete it, and replanning a tour skips the caches you have already found.",
  },
  {
    title: "Import your walks",
    body: "Walked a tour? Import the recorded walk (a GPX from Garmin Connect or your GPS app) and see the route you actually walked next to the plan, how long you spent at each cache, how many of the tour's caches you found, didn't find or skipped (plus any extra finds along the way), and your walking speed — and filter your tours to the ones you walked or still have to. A walk that matches none of your tours becomes a new one. Record on a Garmin? Connect Garmin Connect once and your walks — and geocaching bike rides — arrive by themselves. Walks are stored only with your consent, visible only to you, and deleted when you ask.",
  },
  {
    title: "Share a read-only link",
    body: "Send anyone a private link to a tour — they see the map, the stops, and the totals, no account needed. Revoke it anytime. Tours with a mystery, multi, letterbox or Wherigo cache can’t be shared.",
  },
  {
    title: "Plan as you go — always back in time",
    body: "Start a walk from where you are: pick a profile and when you need to be back. The route keeps updating as you find caches, skip one or pick your own next cache — and always gets you back to your car before your deadline, even if you lose signal.",
  },
  {
    title: "Find tours near you & follow on foot",
    body: "Turn on your location to see your position on the map, how far each saved tour is, and which are closest — then follow a tour stop-by-stop with walking directions handed to your phone’s maps app. Your location stays on your device.",
  },
  {
    title: "Tours on your Garmin",
    body: "Pair the GCTP app on a Garmin watch or handheld once: the tours you haven't walked yet wait on it as native courses and start even without a phone connection. A watch alerts you at every cache. On a GPS handheld the tour's caches also appear as real geocaches, with their type, size, difficulty and hint. Finish the walk and it's back in GCTP within minutes, finds and all.",
    link: GARMIN_APP_URL
      ? { text: "Get the app in the Connect IQ Store ↗", href: GARMIN_APP_URL }
      : null,
    note: GARMIN_APP_NOTE,
  },
];

/**
 * Public `/welcome` route — the marketing landing page shown to anonymous
 * visitors (the `/` planner bounces here when signed out). No auth required.
 */
export function LandingPage(): JSX.Element {
  return (
    <div className="landing">
      <header className="landing__topbar">
        <span className="landing__brand">
          <Logo size={30} />
          gc-tour-planner
        </span>
        <nav className="landing__nav">
          <Link to="/login" className="landing__signin">
            Sign in
          </Link>
          <Link to="/register" className="landing__cta">
            Create account
          </Link>
        </nav>
      </header>

      <main>
        <section className="landing__hero">
          <Logo size={72} />
          <h1 className="landing__hero-title">
            Plan closed-loop geocaching tours from filtered cache clusters
          </h1>
          <p className="landing__hero-lede">
            Pick a starting point and radius, filter caches by type, attributes,
            and surroundings, find a dense cluster, and get a closed walking
            loop that starts and ends at a parking spot.
          </p>
          <div className="landing__hero-actions">
            <Link to="/register" className="landing__cta landing__cta--lg">
              Create account
            </Link>
            <Link to="/login" className="landing__signin landing__signin--lg">
              Sign in
            </Link>
          </div>
          <p className="landing__coverage-note">
            <a href="#coverage">See where it works today</a>, and ask for your
            region.
          </p>
        </section>

        <section className="landing__section" aria-labelledby="how-heading">
          <h2 id="how-heading" className="landing__section-title">
            How it works
          </h2>
          <ol className="landing__steps">
            {STEPS.map((step) => (
              <li key={step.n} className="landing__step">
                <img
                  className="landing__step-shot"
                  src={step.img}
                  alt={step.alt}
                  loading="lazy"
                  width={640}
                  height={400}
                />
                <div className="landing__step-text">
                  <span className="landing__step-num">{step.n}</span>
                  <h3 className="landing__step-title">{step.title}</h3>
                  <p>{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section
          className="landing__section landing__everywhere"
          aria-labelledby="everywhere-heading"
        >
          <div className="landing__everywhere-text">
            <h2 id="everywhere-heading" className="landing__section-title">
              Works on mobile and desktop
            </h2>
            <p>
              The same planner adapts to your screen: a docked control panel on
              the desktop, a draggable bottom sheet on your phone. Plan at home,
              then take it into the field.
            </p>
          </div>
          <img
            className="landing__everywhere-shot"
            src="/landing/responsive.webp"
            alt="The planner shown side by side in a desktop browser and on a phone."
            loading="lazy"
            width={760}
            height={420}
          />
        </section>

        <section
          className="landing__section"
          aria-labelledby="features-heading"
        >
          <h2 id="features-heading" className="landing__section-title">
            What you get
          </h2>
          <ul className="landing__features">
            {FEATURES.map((f) => (
              <li key={f.title} className="landing__feature">
                <h3 className="landing__feature-title">{f.title}</h3>
                <p>{f.body}</p>
                {f.note && <p>{f.note}</p>}
                {f.link && (
                  <a
                    className="landing__feature-link"
                    href={f.link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {f.link.text}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section
          id="coverage"
          className="landing__section landing__coverage"
          aria-labelledby="coverage-heading"
        >
          <h2 id="coverage-heading" className="landing__section-title">
            Where it works today
          </h2>
          <p className="landing__coverage-text">
            The planner works where we host OpenStreetMap map and walking-route
            data: the green regions below. Want your part of the world? Draw a
            circle and leave your email — we open new regions where the most
            people ask.
          </p>
          <LazyCoverageMap />
        </section>

        <section className="landing__finalcta">
          <h2 className="landing__section-title">
            Ready to plan your next tour?
          </h2>
          <Link to="/register" className="landing__cta landing__cta--lg">
            Create account
          </Link>
        </section>
      </main>

      <footer className="landing__footer">
        <p>
          Map data &copy;{" "}
          <a href="https://www.openstreetmap.org/copyright">
            OpenStreetMap contributors
          </a>
          . Open source under{" "}
          <a href={`${REPO_URL}/blob/main/LICENSE`}>GPL-3.0-or-later</a> —{" "}
          <a href={REPO_URL}>source on GitHub</a>.
        </p>
        <p className="landing__footer-note">
          Built on OpenStreetMap data. Bring your own Pocket Query — geocache
          data is never redistributed.
        </p>
        <p className="landing__footer-note">
          <a href="/privacy">Privacy policy</a> — what is stored about you, and
          how to download or delete it.
        </p>
        {analyticsEnabled && (
          <p className="landing__footer-note">
            Privacy-friendly, cookieless analytics via{" "}
            <a href="https://www.cloudflare.com/web-analytics/">Cloudflare</a>.
          </p>
        )}
      </footer>
    </div>
  );
}

const CoverageMap = lazy(() => import("./CoverageMap.js"));

/**
 * The coverage map (FR-R1–R3), loaded only once its section nears the screen:
 * MapLibre is heavy, and most visitors read the top of the page first.
 */
function LazyCoverageMap(): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (show || !ref.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setShow(true);
      },
      { rootMargin: "400px" },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [show]);
  return (
    <div ref={ref} className="landing__coverage-map">
      {show ? (
        <Suspense fallback={<p className="coverage-map__note">Loading map…</p>}>
          <CoverageMap />
        </Suspense>
      ) : (
        <p className="coverage-map__note">Loading map…</p>
      )}
    </div>
  );
}
