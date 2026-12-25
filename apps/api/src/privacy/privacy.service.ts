// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
} from "@nestjs/common";
import type { Database } from "@gctp/db";
import { Privacy } from "@gctp/shared";
import type { Transaction } from "kysely";
import { PasswordService } from "../auth/password.service.js";
import { ResetNoticeService } from "../auth/reset-notice.service.js";
import { SessionService } from "../auth/session.service.js";
import { UsersRepository } from "../auth/users.repository.js";
import { GpxStorageService } from "../gpx/gpx-storage.service.js";
import { PRIVACY_CONFIG, type PrivacyConfig } from "./privacy.config.js";
import { PrivacyRepository } from "./privacy.repository.js";

type Purge = (userId: string, trx: Transaction<Database>) => Promise<void>;
/** Work outside the database once a purge or account deletion committed. */
type AfterHook = (userId: string) => Promise<void>;
/** Data a user has outside this database, for the export (FR-P16). */
type ExternalExport = (userId: string) => Promise<unknown>;

/**
 * Where features that store consent-based data register how to delete it, so
 * withdrawing a consent removes that data in the same transaction (FR-P14).
 * The walks feature (ADR-0044) registers the "walks" purpose. Features with
 * data in a separate service (the Garmin sync, ADR-0052) also register what
 * to do after the commit, after an account deletion, and for the export.
 */
@Injectable()
export class ConsentPurgeRegistry {
  private readonly purges = new Map<Privacy.ConsentPurpose, Purge[]>();
  private readonly afterPurge = new Map<Privacy.ConsentPurpose, AfterHook[]>();
  private readonly afterAccountDeletion: AfterHook[] = [];
  private readonly exports = new Map<string, ExternalExport>();

  register(purpose: Privacy.ConsentPurpose, purge: Purge): void {
    this.purges.set(purpose, [...(this.purges.get(purpose) ?? []), purge]);
  }

  /** All of the purpose's purges, in registration order, as one. */
  get(purpose: Privacy.ConsentPurpose): Purge {
    const all = this.purges.get(purpose) ?? [];
    return async (userId, trx) => {
      for (const purge of all) await purge(userId, trx);
    };
  }

  registerAfterPurge(purpose: Privacy.ConsentPurpose, hook: AfterHook): void {
    this.afterPurge.set(purpose, [
      ...(this.afterPurge.get(purpose) ?? []),
      hook,
    ]);
  }

  registerAfterAccountDeletion(hook: AfterHook): void {
    this.afterAccountDeletion.push(hook);
  }

  registerExport(name: string, fn: ExternalExport): void {
    this.exports.set(name, fn);
  }

  afterPurgeHooks(purpose: Privacy.ConsentPurpose): readonly AfterHook[] {
    return this.afterPurge.get(purpose) ?? [];
  }

  accountDeletionHooks(): readonly AfterHook[] {
    return this.afterAccountDeletion;
  }

  externalExports(): ReadonlyMap<string, ExternalExport> {
    return this.exports;
  }
}

/** Privacy policy notice, consents, data export and account deletion (ADR-0045). */
@Injectable()
export class PrivacyService {
  private readonly log = new Logger(PrivacyService.name);

  constructor(
    private readonly repo: PrivacyRepository,
    private readonly purges: ConsentPurgeRegistry,
    private readonly users: UsersRepository,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly resetNotices: ResetNoticeService,
    private readonly gpxFiles: GpxStorageService,
    @Inject(PRIVACY_CONFIG) private readonly cfg: PrivacyConfig,
  ) {}

  /** The deployment's facts for the public policy page — the enforced values. */
  policy(): Privacy.PolicyFacts {
    return {
      version: Privacy.PRIVACY_VERSION,
      controller: this.cfg.controller,
      contact: this.cfg.contact,
      hosting: this.cfg.hosting,
      logRetentionDays: this.cfg.logRetentionDays,
      backupRetentionDays: this.cfg.backupRetentionDays,
      services: {
        adventureLabs: this.cfg.adventureLabsHost,
        googleSignIn: this.cfg.googleSignIn,
        garminSync: this.cfg.garminSync,
      },
    };
  }

  async consents(userId: string): Promise<Privacy.ConsentList> {
    const active = new Map(
      (await this.repo.activeConsents(userId)).map((r) => [r.purpose, r]),
    );
    return Privacy.ConsentPurpose.options.map((purpose) => {
      const row = active.get(purpose);
      return {
        purpose,
        granted: row !== undefined,
        policyVersion: row?.policy_version ?? null,
        grantedAt: row?.granted_at.toISOString() ?? null,
      };
    });
  }

  /** Whether the user currently consents to the purpose (FR-P14). */
  async hasConsent(
    userId: string,
    purpose: Privacy.ConsentPurpose,
  ): Promise<boolean> {
    const active = await this.repo.activeConsents(userId);
    return active.some((r) => r.purpose === purpose);
  }

  async grant(
    userId: string,
    purpose: Privacy.ConsentPurpose,
  ): Promise<Privacy.ConsentList> {
    await this.repo.grant(userId, purpose, Privacy.PRIVACY_VERSION);
    return this.consents(userId);
  }

  /** Withdraw and delete the purpose's data at once. */
  async withdraw(
    userId: string,
    purpose: Privacy.ConsentPurpose,
  ): Promise<Privacy.ConsentList> {
    // `purpose` arrives from the URL: accept only the closed list, and call only
    // a registered function (defence in depth — the controller validates too).
    if (!Privacy.ConsentPurpose.options.includes(purpose)) {
      throw new NotFoundException("Unknown consent purpose");
    }
    const purge = this.purges.get(purpose);
    if (typeof purge !== "function") {
      throw new Error(`no purge for consent purpose ${purpose}`);
    }
    const done = await this.repo.withdraw(userId, purpose, (trx) =>
      purge(userId, trx),
    );
    if (!done) throw new NotFoundException("No consent given for this purpose");
    await this.runHooks(this.purges.afterPurgeHooks(purpose), userId);
    return this.consents(userId);
  }

  /** Hooks never fail the request: each one retries on its own (a queued job). */
  private async runHooks(
    hooks: readonly ((userId: string) => Promise<void>)[],
    userId: string,
  ): Promise<void> {
    for (const hook of hooks) {
      try {
        await hook(userId);
      } catch (err) {
        this.log.warn(`after-commit hook failed: ${(err as Error).name}`);
      }
    }
  }

  async seenVersion(userId: string): Promise<string | null> {
    return this.repo.seenVersion(userId);
  }

  async markSeen(userId: string, version: string): Promise<void> {
    if (version !== Privacy.PRIVACY_VERSION)
      throw new BadRequestException("Unknown policy version");
    await this.repo.markSeen(userId, version);
  }

  /** Everything stored for the user (FR-P16), here and in separate services. */
  async exportData(userId: string): Promise<Record<string, unknown>> {
    const services: Record<string, unknown> = {};
    for (const [name, fn] of this.purges.externalExports()) {
      try {
        const data = await fn(userId);
        if (data !== null && data !== undefined) services[name] = data;
      } catch {
        services[name] = {
          error: "This service didn't answer; try again later.",
        };
      }
    }
    return {
      exportedAt: new Date().toISOString(),
      privacyPolicyVersion: Privacy.PRIVACY_VERSION,
      tables: await this.repo.exportAll(userId),
      ...(Object.keys(services).length > 0 ? { services } : {}),
    };
  }

  /**
   * Delete the account and everything it owns (FR-P15): confirmed by the
   * typed email (and the password when the account has one). Removes the
   * user (all owned tables cascade), the stored GPX files, and every session.
   */
  async deleteAccount(
    userId: string,
    input: Privacy.DeleteAccountInput,
  ): Promise<void> {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException("Account not found");
    if (input.email.trim().toLowerCase() !== user.email.toLowerCase()) {
      throw new BadRequestException("The email doesn't match this account");
    }
    if (user.passwordHash) {
      const ok = input.password
        ? await this.passwords.verify(user.passwordHash, input.password)
        : false;
      // 403, not 401: the web client treats a 401 as "session expired" and signs out.
      if (!ok) throw new ForbiddenException("Password incorrect");
    }

    const uploads = await this.repo.uploadIds(userId);
    await this.repo.deleteUser(userId, this.cfg.backupRetentionDays);
    // After the rows are gone: files and sessions can't be recreated by the user any more.
    for (const id of uploads) await this.gpxFiles.delete(id);
    await this.runHooks(this.purges.accountDeletionHooks(), userId);
    const sessions = await this.sessions.destroyAllForUser(userId);
    await this.resetNotices.forget(userId);
    this.log.log(
      `account deleted (${uploads.length} upload files, ${sessions} sessions)`,
    );
  }
}
