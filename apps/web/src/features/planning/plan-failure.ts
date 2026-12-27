// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  LAB_NOT_REACHABLE_MESSAGE,
  LAB_TOO_LARGE_MESSAGE,
  TOO_FEW_LINKED_MESSAGE,
} from "@gctp/shared/tours";
import { ApiError, serverUnavailable } from "../../lib/api.js";

const REFUSALS = [
  LAB_TOO_LARGE_MESSAGE,
  LAB_NOT_REACHABLE_MESSAGE,
  TOO_FEW_LINKED_MESSAGE,
];

/**
 * What to tell by the button when a plan failed; null for any other refusal,
 * which is shown as the server gave it.
 */
export function planFailure(error: unknown): string | null {
  if (serverUnavailable(error))
    return "Not planned. Check your connection and try again.";
  if (!(error instanceof ApiError)) return null;
  return REFUSALS.find((text) => error.body.includes(text)) ?? null;
}
