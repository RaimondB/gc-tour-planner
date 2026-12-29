// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { lazy, Suspense, useEffect, useRef, useState, type JSX } from "react";
import { Link } from "@tanstack/react-router";
import { Logo } from "../shell/Logo.js";
import { analyticsEnabled } from "../../lib/cloudflare-analytics.js";
import { GARMIN_APP_NOTE, GARMIN_APP_URL } from "../../lib/garmin-app.js";
import { GarminSection } from "./GarminSection.js";
import {
  ALSO_INCLUDED,
  COVERAGE,
  HERO,
  HIGHLIGHTS,
  STEPS,
} from "./landing-texts.js";
import goNow from "./pictures/go-now.webp";
import heroDesktop from "./pictures/hero-desktop.webp";
import heroPhone from "./pictures/hero-phone.webp";
import offline from "./pictures/offline.webp";
import plan from "./pictures/plan.webp";
import step1 from "./pictures/step-1.webp";
import step2 from "./pictures/step-2.webp";
import step3 from "./pictures/step-3.webp";

const REPO_URL = "https://github.com/RaimondB/gc-tour-planner";
const OSM_CREDIT = "© OpenStreetMap contributors";

const PICTURES = {
  "step-1": step1,
  "step-2": step2,
  "step-3": step3,
  plan,
  "go-now": goNow,
  offline,
};

/** The map that the app saves comes from somewhere else (LICENSING.md). */
const SAVED_MAP_CREDIT = "OpenFreeMap © OpenMapTiles Data from OpenStreetMap";

/**
 * Public `/welcome` route: what the planner does, for visitors who aren't
 * signed in (`/` leads here). The texts are in `landing-texts.ts`.
 */
export function LandingPage(): JSX.Element {
  return (
    <div className="landing">
      <header className="landing__topbar">
        <span className="landing__brand">
          <Logo size={30} />
          <span className="landing__brand-name">gc-tour-planner</span>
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
        <section className="landing__section landing__hero">
          <div>
            <h1 className="landing__hero-title">{HERO.title}</h1>
            <p className="landing__hero-lede">{HERO.text}</p>
            <div className="landing__hero-actions">
              <Link to="/register" className="landing__cta landing__cta--lg">
                Create account
              </Link>
              <Link to="/login" className="landing__signin">
                Sign in
              </Link>
            </div>
            <p className="landing__fine">
              {HERO.note} <a href="#coverage">See where it works</a>.
            </p>
          </div>
          <div className="landing__hero-pictures">
            <div className="landing__shot landing__shot--hero">
              <picture>
                <source
                  media="(max-width: 768px)"
                  srcSet={step3}
                  width={720}
                  height={628}
                />
                <img
                  src={heroDesktop}
                  width={1280}
                  height={708}
                  alt={HERO.pictureAlt}
                />
              </picture>
              <small className="landing__credit">{OSM_CREDIT}</small>
            </div>
            {/* Lazy, so that a phone, where it isn't shown, doesn't load it. */}
            <img
              className="landing__hero-phone"
              src={heroPhone}
              width={620}
              height={1240}
              loading="lazy"
              alt={HERO.phoneAlt}
            />
          </div>
        </section>

        <section className="landing__section" aria-labelledby="how-heading">
          <h2 id="how-heading" className="landing__section-title">
            How it works
          </h2>
          <ol className="landing__steps">
            {STEPS.map((step, i) => (
              <li key={step.title} className="landing__step">
                <div className="landing__shot landing__shot--step">
                  <img
                    src={PICTURES[step.picture]}
                    alt={step.alt}
                    width={720}
                    height={628}
                    loading="lazy"
                  />
                  <small className="landing__credit">{OSM_CREDIT}</small>
                </div>
                <div>
                  <h3 className="landing__step-title">
                    <span className="landing__step-num" aria-hidden="true">
                      {i + 1}
                    </span>
                    {step.title}
                  </h3>
                  <p>{step.text}</p>
                  {step.note && <p className="landing__fine">{step.note}</p>}
                </div>
              </li>
            ))}
          </ol>
          <p className="landing__steps-credit">Maps {OSM_CREDIT}</p>
        </section>

        <section
          className="landing__section landing__section--tint"
          aria-labelledby="features-heading"
        >
          <h2 id="features-heading" className="landing__section-title">
            What you get
          </h2>
          <ul className="landing__highlights">
            {HIGHLIGHTS.map((h) => (
              <li key={h.title} className="landing__highlight">
                <div className="landing__shot landing__shot--highlight">
                  <img
                    src={PICTURES[h.picture]}
                    alt={h.alt}
                    width={720}
                    height={540}
                    loading="lazy"
                  />
                  {/* "plan" has no map; "go-now" has the credit in the picture. */}
                  {h.picture === "offline" && (
                    <small className="landing__credit">
                      {SAVED_MAP_CREDIT}
                    </small>
                  )}
                </div>
                <div className="landing__highlight-text">
                  <h3>{h.title}</h3>
                  <p>{h.text}</p>
                </div>
              </li>
            ))}
          </ul>
          <h2 className="landing__also-title">Also included</h2>
          <ul className="landing__also">
            {ALSO_INCLUDED.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>

        <GarminSection storeUrl={GARMIN_APP_URL} note={GARMIN_APP_NOTE} />

        <section
          id="coverage"
          className="landing__section"
          aria-labelledby="coverage-heading"
        >
          <h2 id="coverage-heading" className="landing__section-title">
            {COVERAGE.title}
          </h2>
          <p className="landing__coverage-text">{COVERAGE.text}</p>
          <LazyCoverageMap />
        </section>

        <section
          className="landing__section landing__end"
          aria-labelledby="end-heading"
        >
          <h2 id="end-heading" className="landing__section-title">
            Plan your first walk
          </h2>
          <Link
            to="/register"
            className="landing__cta landing__cta--lg landing__cta--white"
          >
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
          . <a href={REPO_URL}>Open source</a> under GPL-3.0-or-later.
        </p>
        <p>An independent project, not connected to Geocaching HQ or Garmin.</p>
        <p>
          {/* A Link: after a full page load, going back starts at the top. */}
          <Link to="/privacy">Privacy policy</Link>: what is stored about you,
          and how to download or delete it.
        </p>
        {analyticsEnabled && (
          <p>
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
