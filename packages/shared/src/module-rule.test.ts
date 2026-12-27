// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { assertModuleRule } from "@gctp/config/module-rule";
import ts from "typescript";
import { it } from "vitest";

// Reads every source file: more than the default time on a busy machine.
it("the shared modules follow the module rule (ADR-0060)", () => {
  assertModuleRule(ts, "shared");
}, 60_000);
