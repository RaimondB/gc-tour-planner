// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { JSX, ReactNode } from "react";
import { PRIVACY_VERSION } from "@gctp/shared/privacy";
import { ApiError } from "../../lib/api.js";
import {
  operatorComplete,
  privacyOperator,
  type PrivacyOperator,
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

const { PrivacyPage } = await import("./PrivacyPage.js");
const { deleteErrorMessage } = await import("./PrivacySection.js");

const complete: PrivacyOperator = {
  controller: "Example Operator",
  contact: "privacy@example.org",
  hosting: "a rented server in the EU",
  logRetention: "14 days",
  backupRetention: "30 days",
  analytics: false,
};

afterEach(cleanup);

describe("privacy policy page (FR-P13)", () => {
  it("names the operator's details, the version, and where each right is exercised", () => {
    render(<PrivacyPage operator={complete} />);
    expect(screen.getByText(`Version ${PRIVACY_VERSION}`)).toBeTruthy();
    expect(screen.getByText(/is run by Example Operator/)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "privacy@example.org" })
        .getAttribute("href"),
    ).toBe("mailto:privacy@example.org");
    expect(screen.getByText(/kept for 14 days/)).toBeTruthy();
    expect(screen.getByText("Download my data")).toBeTruthy();
    expect(screen.getByText("Delete my account")).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
    // Analytics only appears when enabled.
    expect(screen.queryByText(/Page statistics/)).toBeNull();
  });

  it("says plainly when the operator's details are missing", () => {
    render(
      <PrivacyPage
        operator={{ ...complete, controller: null, logRetention: null }}
      />,
    );
    expect(screen.getByRole("note").textContent).toMatch(/missing/);
    expect(screen.getAllByText(/not filled in by the operator/)).toHaveLength(
      2,
    );
  });

  it("mentions analytics when the deployment enables it", () => {
    render(<PrivacyPage operator={{ ...complete, analytics: true }} />);
    expect(screen.getByText(/Page statistics/)).toBeTruthy();
  });
});

describe("privacy config + messages", () => {
  it("reads the operator from env, trimming blanks to missing", () => {
    const op = privacyOperator({
      VITE_PRIVACY_CONTROLLER: " Op ",
      VITE_PRIVACY_CONTACT: "",
      VITE_PRIVACY_HOSTING: "EU",
      VITE_PRIVACY_LOG_RETENTION: "7 days",
      VITE_PRIVACY_BACKUP_RETENTION: "30 days",
    } as ImportMetaEnv);
    expect(op.controller).toBe("Op");
    expect(op.contact).toBeNull();
    expect(operatorComplete(op)).toBe(false);
    expect(operatorComplete(complete)).toBe(true);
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
