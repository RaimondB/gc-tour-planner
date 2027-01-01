// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * What the welcome page says; `LandingPage.tsx` lays it out. When a change
 * alters what users can do: change a line, replace a picture
 * (`pnpm --filter @gctp/web shoot:welcome`), or leave the page alone. The page
 * isn't a list of everything the app does, so a new feature rarely gets a line
 * of its own. `LandingPage.test.tsx` holds the limits on the length.
 */

export const HERO = {
  title: "Turn a map full of caches into a walking loop",
  text: "Import your caches from geocaching.com. The planner turns them into a round trip from a parking spot.",
  pictureAlt:
    "A planned walk past 11 numbered caches, starting and ending at a parking spot.",
  phoneAlt: "The same walk on a phone.",
  note: "Free and open source, on your phone and computer.",
};

/** Shown with a shared link and by search engines; the title is in `lib/app-identity.ts`. */
export const LINK_PREVIEW = {
  description:
    "Import your caches from geocaching.com and get a round trip from a parking spot. For your phone and computer.",
  pictureAlt:
    "A planned walk on a map, past 11 numbered caches and back to the parking spot.",
};

export interface Step {
  readonly title: string;
  readonly text: string;
  readonly note?: string;
  readonly picture: "step-1" | "step-2" | "step-3";
  readonly alt: string;
}

export const STEPS: readonly Step[] = [
  {
    title: "Find caches",
    text: "Import a Pocket Query or GPX file from geocaching.com. Only you see your caches, unless you share a tour.",
    note: "Pocket Queries need a Premium membership there.",
    picture: "step-1",
    alt: "Caches of different types as coloured dots on a map, inside a search circle.",
  },
  {
    title: "Pick a cluster",
    text: "The planner finds clusters: groups of caches that fit in one walk. Or draw your own area on the map.",
    picture: "step-2",
    alt: "Caches close together, joined by a dashed line.",
  },
  {
    title: "Plan & export",
    text: "You get a route with its distance and time. Save it, or download it as GPX for your GPS.",
    picture: "step-3",
    alt: "A walking route past numbered caches, back to the parking spot.",
  },
];

export interface Highlight {
  /** At most 6 words. */
  readonly title: string;
  /** At most 25 words. */
  readonly text: string;
  readonly picture: "plan" | "go-now" | "offline";
  readonly alt: string;
}

export const HIGHLIGHTS: readonly Highlight[] = [
  {
    title: "Plan at home, walk it later",
    text: "Let the planner find clusters, or choose the caches yourself. Set your distance and time, and keep your settings in a profile.",
    picture: "plan",
    alt: "Settings for a walk: profile Forest walk, distance 8 km, time 2 hours 30 minutes.",
  },
  {
    title: "Go now, plan as you walk",
    text: "Say how long you have. The planner keeps picking the next cache, and gets you back in time. This needs a connection.",
    picture: "go-now",
    alt: "Walk screen: 8 minutes to spare, and the next cache at 390 m.",
  },
  {
    title: "No signal? Keep walking",
    text: "Save a tour’s map before you go. Mark caches as found on the way.",
    picture: "offline",
    alt: "A tour on its offline map without a connection; found caches are faded.",
  },
];

export const ALSO_INCLUDED: readonly string[] = [
  "Filter by cache type, difficulty, terrain and attributes",
  "Prefer forest and parks over streets",
  "Adventure Labs in the same walk, without the stages you’ve done",
  "Change a planned route yourself",
  "All your tours on one map, with the caches still to find",
  "Import your recorded walk and compare it with the plan",
  "A warning when caches in a saved tour are archived",
  "Share most tours with a link, no account needed to look",
];

export const GARMIN = {
  title: "Your tours on your Garmin",
  titleSoon: "Coming soon: your tours on your Garmin",
  text: "Walk your planned tours on many Garmin watches and GPS handhelds, also without your phone nearby. Planning as you walk isn’t on Garmin yet.",
  link: "Get the app in the Connect IQ Store ↗",
  pictureAlt:
    "Drawing of a watch that shows a walking loop with numbered caches.",
};

export const COVERAGE = {
  title: "Where it works today",
  text: "The planner works in the green areas. Is your region missing? Draw a circle on the map and leave your email address. We add new regions where most people ask.",
};
