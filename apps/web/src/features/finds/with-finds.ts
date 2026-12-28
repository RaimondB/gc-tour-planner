// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Lay finds the server's lists don't have yet over a list of caches. Only the
 * caches that differ become new objects, and without any the list itself comes
 * back: a tap doesn't make all of a large list look changed.
 */
export function withFinds<C extends { id: number; foundByMe: boolean }>(
  caches: readonly C[] | undefined,
  finds: ReadonlyMap<number, boolean>,
): readonly C[] | undefined {
  if (!caches || finds.size === 0) return caches;
  const differs = (c: C) => (finds.get(c.id) ?? c.foundByMe) !== c.foundByMe;
  if (!caches.some(differs)) return caches;
  return caches.map((c) =>
    differs(c) ? { ...c, foundByMe: !c.foundByMe } : c,
  );
}
