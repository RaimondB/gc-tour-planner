// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { JSX, ReactNode } from "react";
import { PRIVACY_VERSION, type PolicyFacts } from "@gctp/shared/privacy";
import { ApiError } from "../../lib/api.js";
import {
  analyticsEnabled,
  operatorComplete,
} from "../../lib/privacy-config.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
  }: {
    to: string;
    children: ReactNode;
  }): JSX.Element => <a href={to}>{children}</a>,
}));

const { PrivacyPolicy } = await import("./PrivacyPage.js");
const { deleteErrorMessage } = await import("./PrivacySection.js");

const facts: PolicyFacts = {
  version: PRIVACY_VERSION,
  controller: "Example Operator",
  contact: "privacy@example.org",
  hosting: "a rented server in the EU",
  logRetentionDays: 30,
  backupRetentionDays: 90,
  services: {
    adventureLabs: "labs.example.org",
    googleSignIn: true,
    garminSync: true,
  },
};
const browser = {
  analytics: false,
  turnstile: false,
  mapHosts: ["tile.example.org"],
};

afterEach(cleanup);

describe("privacy policy page (FR-P13)", () => {
  it("shows the operator, the version, the enforced retention, and where each right is exercised", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    expect(screen.getByText(`Version ${PRIVACY_VERSION}`)).toBeTruthy();
    expect(screen.getByText(/is run by Example Operator/)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "privacy@example.org" })
        .getAttribute("href"),
    ).toBe("mailto:privacy@example.org");
    expect(screen.getByText(/deleted after 30 days/)).toBeTruthy();
    expect(screen.getByText(/Backups are deleted after 90 days/)).toBeTruthy();
    expect(screen.getByText("Download my data")).toBeTruthy();
    expect(screen.getByText("Delete my account")).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByText(/Page statistics/)).toBeNull();
  });

  it("says that unsent finds stay on the device after signing out", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    expect(screen.getByText(/also after you sign out/).textContent).toMatch(
      /mark a cache as found without a connection, or take that back.*account id, the cache.*and the time/,
    );
  });

  it("names OpenFreeMap, which the browser asks for a map to save", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    expect(
      screen.getByText("Offline maps:").parentElement?.textContent,
    ).toMatch(
      /tiles\.openfreemap\.org.*IP address and the area.*until you remove it, delete the tour or sign out/,
    );
  });

  it("says what the browser keeps after signing out, and until when", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    expect(
      screen.getByText(/^Your planner in this browser:/).parentElement
        ?.textContent,
    ).toMatch(
      /changed routes, how you sort and filter My Tours, and whether you count official finds only.*internal id \(no name or email\).*show them to another account.*only while you are signed in: they are deleted when you sign out or your session has expired.*shared while nobody is signed in is not kept.*Deleting your account from this browser.*removes all of this.*before the deletion is confirmed.*can stay in this browser.*clearing this site’s data removes them/,
    );
  });

  it("says that a watch can save a tour's caches as locations, only when turned on, and how they go again (FR-D2.7)", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    // A paragraph of its own, so it isn't lost in the long text on devices.
    const text = screen.getByText("Caches as locations").closest("p");
    expect(text?.textContent).toMatch(
      /^On a watch, with Caches as locations on \(off by default\).*among the watch’s own saved locations.*removes them from the watch when you start another tour, turn the setting off or unpair the watch, and after the walk.*Turn the setting off before you delete the app, or they stay until you delete them on the watch\.$/,
    );
  });

  it("says that courses stay on a device until the user removes them (FR-D4)", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    const text = screen.getByText(/^Paired Garmin devices:/).parentElement;
    expect(text?.textContent).toMatch(
      /of the tours you download or start\..*Courses stay on the device until you remove them in the app, one by one or with Clean up, also when the tour is done or deleted\. When you unpair the device, the app removes all its courses and lists; if you do that on the Account page, it happens the next time the app opens with a connection\..*fetches the caches of the tours you download or start, as geocaches/,
    );
    expect(text?.textContent).not.toMatch(/Keep tours on the device/);
  });

  it("explains once when a tour is done, as the site counts it (ADR-0057)", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    expect(
      screen.getAllByText(
        /A tour is done when you have walked it, or found all its caches that can still be found\./,
      ),
    ).toHaveLength(1);
  });

  it("says when a session ends, and how long its cookies stay (FR-P7)", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    expect(
      screen.getByText(/^Technical data:/).parentElement?.textContent,
    ).toMatch(
      /ends after 30 days without use, and 180 days after you signed in at the latest. The cookies stay in your browser until you sign out, for up to 180 days/,
    );
  });

  it("says plainly when the operator's details are missing", () => {
    render(
      <PrivacyPolicy
        facts={{ ...facts, controller: null, hosting: null }}
        browser={browser}
      />,
    );
    expect(screen.getByRole("note").textContent).toMatch(/missing/);
    expect(screen.getAllByText(/not filled in by the operator/)).toHaveLength(
      2,
    );
  });

  it("mentions analytics when the build enables it", () => {
    render(
      <PrivacyPolicy facts={facts} browser={{ ...browser, analytics: true }} />,
    );
    expect(screen.getByText(/Page statistics/)).toBeTruthy();
  });
});

describe("other services in the policy follow the configuration", () => {
  it("names the services that receive personal data: map servers (IP), Lab2Gpx (GUID), Google, Garmin", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    expect(
      screen.getByText(/loads map images and labels from/).textContent,
    ).toContain("tile.example.org");
    expect(screen.getByText(/sent to labs\.example\.org/)).toBeTruthy();
    expect(screen.getByText(/Lab2Gpx\):/).parentElement?.textContent).toMatch(
      /Geocaching account GUID/,
    );
    expect(screen.getByText(/Sign in with Google:/)).toBeTruthy();
    expect(
      screen.getByText(/If a first Google sign-in is interrupted/).textContent,
    ).toMatch(/for at most\s+30 days that we still have to show you a message/);
    expect(
      screen.getByText(/^Technical data:/).parentElement?.textContent,
    ).toContain(
      "until you sign out, for up to 180 days. While you sign in with Google there is a third cookie, for at most 10 minutes. It checks that you finish in the same browser. To stop abuse",
    );
    expect(
      screen.getByText(/Garmin \(Garmin Connect app\):/).parentElement
        ?.textContent,
    ).toMatch(
      /device's key, its rough position when it asks for your tours, your list of saved tours, and the route/,
    );
    expect(screen.queryByText(/Sign-up check:/)).toBeNull();
    expect(
      screen.getByText(/^Your Garmin Connect link/).parentElement?.textContent,
    ).toMatch(/this site itself does not keep\s+it/);
    expect(
      screen.getByText(/^Garmin Connect:$/).parentElement?.textContent,
    ).toMatch(/list of your walks, hikes and rides/);
  });

  it("says that a whole recording is downloaded, heart rate included, and what is passed on (FR-A6)", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    const text = screen.getByText(/^Garmin Connect:$/).parentElement;
    expect(text?.textContent).toMatch(
      /the whole recording of each new one\. Garmin sends more than the service needs:.*everything your device measured, which can include your heart rate.*passes on to this site only the activity’s Garmin id and name, the positions with their times, whether you walked or cycled, and whether there was a heart rate\. It doesn’t keep the list or the recordings.*This site keeps a walk from Garmin only if you visited a cache on it that wasn’t yet marked as found here when the walk began; it stores nothing of the others\./,
    );
    expect(text?.textContent).not.toMatch(/nothing else is read/);
  });

  it("names the access token, how long it works and when it is deleted (FR-A6)", () => {
    render(<PrivacyPolicy facts={facts} browser={browser} />);
    expect(
      screen.getByText(/^Your Garmin Connect link/).parentElement?.textContent,
    ).toMatch(
      /access token from Garmin that works for at most 24 hours\. It keeps that encrypted too\. The service also keeps when you connected, when the key expires, when it last checked, the last problem it had, when your newest walk started, .*Disconnecting, withdrawing the walks consent or deleting your account deletes the key and the token\.$/,
    );
  });

  it("leaves out services this deployment doesn't use", () => {
    render(
      <PrivacyPolicy
        facts={{
          ...facts,
          services: {
            adventureLabs: null,
            googleSignIn: false,
            garminSync: false,
          },
        }}
        browser={{ ...browser, turnstile: true }}
      />,
    );
    expect(screen.queryByText(/Lab2Gpx/)).toBeNull();
    // The device app is always part of the service: Garmin is always listed.
    expect(screen.getByText(/Garmin \(Garmin Connect app\):/)).toBeTruthy();
    expect(screen.queryByText(/\(it is sent to/)).toBeNull();
    expect(screen.queryByText(/Sign in with Google:/)).toBeNull();
    expect(screen.queryByText(/first Google sign-in/)).toBeNull();
    expect(screen.queryByText(/third cookie/)).toBeNull();
    expect(screen.getByText(/Sign-up check:/)).toBeTruthy();
    expect(screen.queryByText(/Garmin Connect link/)).toBeNull();
    expect(screen.queryByText(/^Garmin Connect:$/)).toBeNull();
  });
});

describe("privacy config + messages", () => {
  it("analytics follows the build token; completeness needs controller, contact and hosting", () => {
    expect(
      analyticsEnabled({ VITE_CF_WEB_ANALYTICS_TOKEN: " " } as ImportMetaEnv),
    ).toBe(false);
    expect(
      analyticsEnabled({ VITE_CF_WEB_ANALYTICS_TOKEN: "tok" } as ImportMetaEnv),
    ).toBe(true);
    expect(operatorComplete(facts)).toBe(true);
    expect(operatorComplete({ ...facts, contact: null })).toBe(false);
  });

  it("maps delete-account errors without treating a wrong password as a sign-out", () => {
    expect(
      deleteErrorMessage(new ApiError(400, "/privacy/delete-account", "")),
    ).toMatch(/email/);
    expect(
      deleteErrorMessage(new ApiError(403, "/privacy/delete-account", "")),
    ).toMatch(/password/);
    expect(
      deleteErrorMessage(new ApiError(429, "/privacy/delete-account", "")),
    ).toMatch(/Too many/);
  });
});
