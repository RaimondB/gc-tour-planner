// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// `pnpm modules <folder>`: which modules a change in that folder can reach
// (docs/adr/0060-modules-without-circles.md). Reads files, changes nothing.
// Exit codes: 0 done, 64 wrong or unknown folder.

import ts from "typescript";
import { describeReach } from "../packages/config/module-rule.mjs";

const folders = process.argv.slice(2);
const { text, error } =
  folders.length === 1
    ? describeReach(ts, folders[0])
    : {
        error:
          "Usage: pnpm modules <folder>, such as pnpm modules apps/web/src/features/tours",
      };

if (error) {
  console.error(`✘ ${error}`);
  process.exitCode = 64;
} else {
  console.log(text);
}
