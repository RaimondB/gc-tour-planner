// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { assertModuleRule } from "@gctp/config/module-rule";
import ts from "typescript";
import { it } from "vitest";

// The check itself is tested in test/module-rule.spec.ts.
it("the API modules follow the module rule (ADR-0060)", () => {
  assertModuleRule(ts, "api");
});
