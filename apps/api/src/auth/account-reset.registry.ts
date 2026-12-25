// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Injectable } from "@nestjs/common";

type Reset = (userId: string) => Promise<void>;

/**
 * Where features with their own way into an account (paired devices) register
 * how to end it, for the first Google sign-in (FR-P5b, ADR-0021 §5). Auth can't
 * import those modules: they import auth.
 */
@Injectable()
export class AccountResetRegistry {
  private readonly resets: Reset[] = [];

  register(reset: Reset): void {
    this.resets.push(reset);
  }

  /** Runs every reset; a failure is the caller's, so the sign-in stops. */
  async run(userId: string): Promise<void> {
    for (const reset of this.resets) await reset(userId);
  }
}
