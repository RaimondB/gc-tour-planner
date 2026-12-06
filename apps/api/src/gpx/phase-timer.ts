// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Wall-clock per phase of one upload, logged as a single line so an operator
 * can see where an import's time goes (hash / dedup / store / parse / upsert …).
 * Transfer time isn't visible here: nginx logs `request_time` vs
 * `upstream_response_time` for that.
 */
export class PhaseTimer {
  private readonly start = performance.now();
  private last = this.start;
  private readonly phases: [string, number][] = [];

  /** Close the phase that ran since the previous mark. */
  mark(phase: string): void {
    const now = performance.now();
    this.phases.push([phase, now - this.last]);
    this.last = now;
  }

  totalMs(): number {
    return Math.round(performance.now() - this.start);
  }

  /** `hash=2ms dedup=4ms … total=812ms` */
  format(): string {
    return [
      ...this.phases.map(([p, ms]) => `${p}=${Math.round(ms)}ms`),
      `total=${this.totalMs()}ms`,
    ].join(" ");
  }
}
