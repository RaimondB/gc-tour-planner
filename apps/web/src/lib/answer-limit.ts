// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/** Longer than a slow phone connection needs; then it counts as no answer. */
const ANSWER_LIMIT_MS = 15_000;

/**
 * Give up on a change when no answer comes: a signal that dies unnoticed leaves
 * a request open, and it could still go out much later. Pass the signal to every
 * request in `ask`. The server may have got the change all the same.
 */
export async function withAnswerLimit<T>(
  ask: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), ANSWER_LIMIT_MS);
  try {
    return await ask(limit.signal);
  } finally {
    clearTimeout(timer);
  }
}
