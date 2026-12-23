// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Finding } from "./ux-audit.js";

/**
 * Accessibility problems that existed when the UX checks were added, limited to
 * those elements and their size then, so that new or worse ones fail. Remove an
 * entry together with its fix; add one only with a reason the owner agreed to.
 */
export interface KnownIssue {
  /** An axe rule id, or `touch-target`. */
  rule: string;
  /** Matches `parent > element`, each a tag with its classes. */
  element: RegExp;
  /** Matches the element's name, where its class is used for new controls too. */
  names?: RegExp;
  /** Matches the failure's explanation. */
  detail?: RegExp;
  /** Smallest width and height in px seen when the entry was added. */
  atLeast?: [number, number];
  only?: (f: Finding) => boolean;
  /** Not on every run (it depends on the database or the setup), so not reported as gone. */
  sometimes?: true;
  reason: string;
}

const touch = (
  element: RegExp,
  atLeast: [number, number],
  names?: RegExp,
  sometimes?: true,
): KnownIssue => ({
  rule: "touch-target",
  element,
  atLeast,
  names,
  sometimes,
  reason: "Smaller than 44×44 px since before the checks",
});

/** White on the brand orange, in normal text of at least 13 px. */
const WHITE_ON_ORANGE =
  /foreground color: #ffffff, background color: #d84315, font size: \S+ \((1[3-9]|[2-9]\d)/;
const whiteOnOrange = (element: RegExp, names?: RegExp): KnownIssue => ({
  rule: "color-contrast",
  element,
  names,
  detail: WHITE_ON_ORANGE,
  reason: "White on the brand orange is 4.43:1; AA asks 4.5:1",
});

const STEPS = /^(Find caches|Pick a cluster|Plan & export)$/;

export const KNOWN_ISSUES: KnownIssue[] = [
  whiteOnOrange(/> button\.primary$/),
  whiteOnOrange(/> button\.auth-submit$/),
  whiteOnOrange(/> a\.landing__cta(\.landing__cta--lg)?$/),
  whiteOnOrange(
    /^button\.journey-chip\.journey-chip--current > span\.journey-chip__label$/,
    STEPS,
  ),
  {
    rule: "color-contrast",
    element: /> span\.cluster-card__rank$/,
    detail: /foreground color: #d84315, background color: #fff7ed/,
    reason: "Orange rank on the picked card's tint is 4.17:1",
  },
  {
    rule: "label-content-name-mismatch",
    element: /> button\.journey-chip[^ ]*$/,
    names: STEPS,
    only: (f) => f.text.replace(/^\d\s*/, "") === f.name,
    reason: "The step number is decorative; the name is the step's label",
  },
  {
    rule: "nested-interactive",
    element: /> div\.cluster-card[^ ]*$/,
    reason: "The card is focusable and holds its own buttons",
  },
  {
    rule: "target-size",
    element: /^label\.checkbox > input\[name=(filter|preferred)-type\]$/,
    detail: /\(13px by 13px/,
    reason: "Small on desktop, but the whole label row is clickable",
  },
  {
    rule: "target-size",
    element: /> summary\.maplibregl-ctrl-attrib-button$/,
    detail: /partially obscured/,
    reason: "Desktop: the map's round button covers the attribution toggle",
  },

  // Header, map and step rail
  touch(/> button\.app-header__hamburger$/, [44, 35]),
  touch(/> (a|button)\.app-header__tours-quick[^ ]*$/, [38, 38]),
  touch(/> button\.journey-chip[^ ]*$/, [40, 40], STEPS),
  touch(/> button\.command-panel__grip-toggle$/, [36, 36]),
  touch(/> button\.map-(overlay|draw-area|locate|walk)-btn$/, [42, 42]),
  touch(/> button\.map-saved-tours-btn[^ ]*$/, [42, 42]),
  touch(/> summary\.maplibregl-ctrl-attrib-button$/, [24, 24]),
  touch(/> button\.cluster-card__info$/, [40, 40]),

  // Profile bar and panel
  touch(/^div\.profile-bar__stepper > button$/, [40, 36], /^(Less|More) /),
  touch(/> button\.profile-bar__chip$/, [100, 36]),
  touch(/> button\.profile-bar__switch[^ ]*$/, [100, 36]),
  touch(/> button\.profile-bar__filters$/, [100, 16]),
  touch(/> button\.auth-submit$/, [186, 39], /^Save as new profile/),
  touch(/^label > input$/, [376, 41], /^$/),
  touch(/^label\.select > select$/, [376, 38], /^\(no preference\)/),
  touch(/^details\.settings-per-type > summary$/, [380, 15]),
  touch(
    /> button\.advanced-section__summary$/,
    [380, 32],
    /(Advanced settings|More filters|Upload options|Developer downloads)$/,
  ),

  // Buttons and links that are one text line high
  touch(/> button\.link-button$/, [89, 16], /Edit profile$/),
  // 46 px wide with wider fonts, 42 with narrower ones.
  touch(/> button\.link-button$/, [43, 16], /^(Cancel|Update)$/),
  touch(/> button\.link-button$/, [130, 16], /^Use without saving$/),
  touch(/> button\.link-button$/, [165, 16], /^Show where on the map$/),
  touch(/> button\.link-button$/, [380, 32], /^Use the planner's current /),
  touch(/> button\.link-button\.your-caches__data-age$/, [285, 16]),
  touch(/> a\.landing__signin(\.landing__signin--lg)?$/, [52, 18], /^Sign in$/),
  touch(/> a\.tours-page__back$/, [145, 19]),
  touch(/> a\.shared-tour__cta$/, [147, 19]),
  touch(/^p > a$/, [146, 19], /^← GC Tour Planner$/),
  // Only when the plan found a parking spot.
  touch(/> a\.parking-nav-link$/, [80, 15], undefined, true),

  // Forms and lists
  touch(/> button\.auth-submit$/, [294, 39], /^(Sign in|Create account)$/),
  touch(/> a\.auth-oauth$/, [294, 36]),
  touch(/> button\.tours-sort__btn[^ ]*$/, [65, 28]),
  touch(/^label\.checkbox > input$/, [357, 38]),
  // Only when the fixture was uploaded before.
  touch(/> button\.chip$/, [117, 21], /^Upload anyway$/, true),
];
