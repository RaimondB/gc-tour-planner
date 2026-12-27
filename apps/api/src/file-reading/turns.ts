// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

export interface TurnLimits {
  /** Turns held at the same time, all keys together. */
  total: number;
  /** Turns held at the same time by one key. */
  perKey: number;
  /** How many may wait per key; one more is refused. */
  maxWaiting: number;
  /** How long one waits before it is refused. */
  maxWaitMs: number;
}

/** There are too many waiting for this key, or this one waited too long. */
export class TooManyWaitingError extends Error {}

/**
 * Turns for work that must not all run at once. When a turn comes free, the
 * keys (accounts) that wait take it in rotation, so a key with much to do
 * doesn't hold up the others.
 *
 * It counts in this process only. That is enough because one API process runs;
 * with more, each would hand out its own turns.
 */
export class Turns {
  private held = 0;
  private readonly heldBy = new Map<string, number>();
  /**
   * What starts each waiting turn. The order of the keys is the rotation: a key
   * that gets a turn goes to the back.
   */
  private readonly waiting = new Map<string, (() => void)[]>();

  constructor(private readonly limits: TurnLimits) {}

  /** Does `work` in a turn of `key`. */
  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const giveBack = await this.take(key);
    try {
      return await work();
    } finally {
      giveBack();
    }
  }

  /**
   * Waits for a turn and returns the function that gives it back. Rejects with
   * {@link TooManyWaitingError}, or with the reason of `left` when that aborts
   * first.
   */
  take(key: string, left?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (left?.aborted) return reject(left.reason as Error);
      let timer: NodeJS.Timeout | undefined;
      const stopWaiting = (reason: Error) => {
        this.remove(key, start);
        settle();
        reject(reason);
      };
      const leave = () => stopWaiting(left!.reason as Error);
      const settle = () => {
        clearTimeout(timer);
        left?.removeEventListener("abort", leave);
      };
      const start = () => {
        settle();
        resolve(this.hold(key));
      };

      const queue = this.waiting.get(key);
      if (queue) queue.push(start);
      else this.waiting.set(key, [start]);
      this.startNext();

      const position = this.waiting.get(key)?.indexOf(start) ?? -1;
      if (position === -1) return; // its turn came at once
      if (position >= this.limits.maxWaiting)
        return stopWaiting(new TooManyWaitingError());
      left?.addEventListener("abort", leave);
      // setTimeout can't wait forever: it takes Infinity for "now".
      if (Number.isFinite(this.limits.maxWaitMs))
        timer = setTimeout(
          () => stopWaiting(new TooManyWaitingError()),
          this.limits.maxWaitMs,
        );
    });
  }

  private hold(key: string): () => void {
    this.held += 1;
    this.heldBy.set(key, (this.heldBy.get(key) ?? 0) + 1);
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.held -= 1;
      const left = this.heldBy.get(key)! - 1;
      if (left === 0) this.heldBy.delete(key);
      else this.heldBy.set(key, left);
      this.startNext();
    };
  }

  private startNext(): void {
    // A key that is moved to the back comes by again in the same loop.
    for (const [key, queue] of this.waiting) {
      if (this.held >= this.limits.total) return;
      if ((this.heldBy.get(key) ?? 0) >= this.limits.perKey) continue;
      const start = queue.shift()!;
      this.waiting.delete(key);
      if (queue.length > 0) this.waiting.set(key, queue);
      start();
    }
  }

  private remove(key: string, start: () => void): void {
    const queue = this.waiting.get(key);
    const at = queue?.indexOf(start) ?? -1;
    if (!queue || at === -1) return;
    queue.splice(at, 1);
    if (queue.length === 0) this.waiting.delete(key);
  }
}
