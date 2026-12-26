// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { KNOWN_ISSUES, type KnownIssue } from "./ux-known-issues.js";

/** Repo floor for touch targets (`--tap-min`, docs/design/ux-strategy.md). */
const TAP_MIN = 44;
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SCREENSHOTS = fileURLToPath(
  new URL("../ux-screenshots/", import.meta.url),
);

export interface Finding {
  /** An axe rule id, or `touch-target`. */
  rule: string;
  /** `parent > element`: tag and classes, plus an input's `name` attribute. */
  element: string;
  /** Its `aria-label`, or else its text. */
  name: string;
  /** Its text, without `aria-label`. */
  text: string;
  /** Rendered width and height in px (of the label, for a control inside one). */
  size: [number, number];
  detail: string;
}

/** The known issue that covers this finding, if any. */
export const knownIssue = (f: Finding): KnownIssue | undefined =>
  KNOWN_ISSUES.find(
    (k) =>
      k.rule === f.rule &&
      k.element.test(f.element) &&
      (k.names?.test(f.name) ?? true) &&
      (k.detail?.test(f.detail) ?? true) &&
      // Fonts differ between machines: a little in height, more in the width of
      // a text. A side of 44 px or more is not what makes the target too small.
      (k.atLeast?.every((min, i) => f.size[i]! >= Math.min(min - 3, TAP_MIN)) ??
        true) &&
      (k.only?.(f) ?? true),
  );

/** Known issues seen so far in this worker, to find the ones that are gone. */
export const seenIssues = new Set<KnownIssue>();

/** The map, exposed by `VITE_E2E=1`. */
interface GctpWindow {
  __gctp?: { map?: { loaded(): boolean; isMoving(): boolean } };
}

/** Wait until the map, if there is one, shows its tiles; at most a few seconds. */
async function mapSettled(page: Page): Promise<void> {
  if ((await page.locator(".maplibregl-canvas").count()) === 0) return;
  await page
    .waitForFunction(
      () => {
        const map = (window as unknown as GctpWindow).__gctp?.map;
        return !map || (map.loaded() && !map.isMoving());
      },
      null,
      { timeout: 8_000 },
    )
    .catch(() => undefined); // Slow tiles only make a poorer screenshot.
}

/** Describe elements the same way for both checks. Runs in the page. */
function describe(el: Element): Omit<Finding, "rule" | "detail"> {
  const text = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  const box = (el.closest("label") ?? el).getBoundingClientRect();
  return {
    element: [el.parentElement, el]
      .filter((e) => e !== null)
      .map((e) => [e.tagName.toLowerCase(), ...e.classList].join("."))
      .join(" > ")
      .concat(
        el.matches("input[name]") ? `[name=${el.getAttribute("name")}]` : "",
      ),
    name: el.getAttribute("aria-label") ?? text,
    text,
    size: [Math.round(box.width), Math.round(box.height)],
  };
}

/**
 * WCAG 2.2 A/AA violations, and what axe couldn't decide (mostly text over the
 * map or outside a scrolled panel).
 */
export async function axeFindings(
  page: Page,
): Promise<{ violations: Finding[]; undecided: string[] }> {
  const { violations, incomplete } = await new AxeBuilder({ page })
    .withTags(WCAG)
    .analyze();
  const found: Finding[] = [];
  for (const v of violations)
    for (const n of v.nodes) {
      const selector = n.target.flat().join(" ");
      found.push({
        rule: v.id,
        ...(await page.locator(selector).first().evaluate(describe)),
        detail: (n.failureSummary ?? v.help).replace(/\s*\n\s*/g, " "),
      });
    }
  return {
    violations: found,
    undecided: incomplete.flatMap((v) =>
      v.nodes.map((n) => `${v.id} | ${n.target.flat().join(" ")}`),
    ),
  };
}

/**
 * Visible controls smaller than the touch floor. A control inside a label
 * counts at the label's size; links inside running text are exempt, as in WCAG.
 */
export async function touchFindings(page: Page): Promise<Finding[]> {
  const controls = page.locator(
    'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="option"], [role^="menuitem"], [role="switch"], [role="tab"]',
  );
  const operable = await controls.evaluateAll((els) =>
    els.map((el) => {
      if (!el.checkVisibility({ opacityProperty: true })) return false;
      if (el.closest('[aria-hidden="true"], [inert]')) return false;
      const inText =
        el.matches("a") &&
        getComputedStyle(el).display === "inline" &&
        [...(el.parentElement?.childNodes ?? [])].some(
          (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
        );
      return !inText;
    }),
  );
  const all = await controls.evaluateAll((els, source) => {
    const describe = new Function(`return (${source})`)() as (
      el: Element,
    ) => Omit<Finding, "rule" | "detail">;
    return els.map((el) => describe(el));
  }, describe.toString());
  return all
    .filter(({ size: [w, h] }, i) => {
      // Visually hidden inputs (1 px) are operated through their own button.
      return operable[i] && w > 1 && h > 1 && (w < TAP_MIN || h < TAP_MIN);
    })
    .map((f) => ({
      rule: "touch-target",
      ...f,
      detail: `${f.size.join("×")} px, needs ${TAP_MIN}×${TAP_MIN}`,
    }));
}

/**
 * Screenshot the screen, then report every new accessibility problem on it. The
 * `.json` beside the screenshot lists everything found, the known issues and
 * what axe couldn't decide too. Soft: the remaining screens are still checked,
 * so one run lists everything.
 */
export async function auditScreen(page: Page, screen: string): Promise<void> {
  const phone = page.viewportSize()!.width < 768;
  const device = phone ? "phone" : "desktop";
  await test.step(`audit ${screen} (${device})`, async () => {
    await mapSettled(page);
    const file = `${SCREENSHOTS}${device}/${screen}`;
    await page.screenshot({ path: `${file}.png`, fullPage: true });
    const { violations, undecided } = await axeFindings(page);
    const found = [...violations, ...(phone ? await touchFindings(page) : [])];
    const fresh: Finding[] = [];
    const known: Finding[] = [];
    for (const f of found) {
      const issue = knownIssue(f);
      if (issue) seenIssues.add(issue);
      (issue ? known : fresh).push(f);
    }
    writeFileSync(
      `${file}.json`,
      JSON.stringify({ fresh, known, undecided }, null, 1),
    );
    expect
      .soft(
        fresh.map(
          (f) => `${f.rule} | ${f.element} | "${f.name}" | ${f.detail}`,
        ),
        `${screen} (${device})`,
      )
      .toEqual([]);
  });
}
