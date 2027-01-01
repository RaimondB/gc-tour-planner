// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountResetRegistry } from "./account-reset.registry.js";
import { AuthService } from "./auth.service.js";
import type { GoogleProfile } from "./google-oauth.service.js";
import type { LoginLimiterService } from "./login-limiter.service.js";
import type { PasswordService } from "./password.service.js";
import type { ResetNoticeService } from "./reset-notice.service.js";
import type { SessionService } from "./session.service.js";
import type { UserRow, UsersRepository } from "./users.repository.js";

const USER: UserRow = {
  id: "u1",
  email: "jane@example.com",
  displayName: "Jane",
  passwordHash: "$argon2id$stored",
  emailConfirmed: false,
  isAdmin: false,
  gcUserGuid: null,
  foundSource: "gctp",
};

describe("AuthService", () => {
  let users: Record<keyof UsersRepository, ReturnType<typeof vi.fn>>;
  let passwords: Record<keyof PasswordService, ReturnType<typeof vi.fn>>;
  let sessions: Record<
    "create" | "destroy" | "destroyAllForUser" | "exists",
    ReturnType<typeof vi.fn>
  >;
  let notices: Record<"remember" | "take" | "forget", ReturnType<typeof vi.fn>>;
  let resetDevices: ReturnType<typeof vi.fn<(id: string) => Promise<void>>>;
  let limiter: Record<keyof LoginLimiterService, ReturnType<typeof vi.fn>>;
  let service: AuthService;

  beforeEach(() => {
    users = {
      findByEmail: vi.fn(),
      findById: vi.fn(),
      create: vi.fn(),
      replacePasswordHash: vi.fn().mockResolvedValue(true),
      removeUnconfirmedPassword: vi.fn().mockResolvedValue(true),
      confirmEmail: vi.fn().mockResolvedValue(true),
    } as never;
    passwords = { hash: vi.fn(), verify: vi.fn() } as never;
    sessions = {
      create: vi.fn().mockResolvedValue({ sessionId: "sid", csrf: "csrf" }),
      destroy: vi.fn(),
      destroyAllForUser: vi.fn().mockResolvedValue(1),
      exists: vi.fn().mockResolvedValue(true),
    };
    resetDevices = vi.fn<(id: string) => Promise<void>>();
    let toTell = false;
    notices = {
      remember: vi.fn(async () => void (toTell = true)),
      take: vi.fn(async () => {
        const told = toTell;
        toTell = false;
        return told;
      }),
      forget: vi.fn(),
    };
    const resets = new AccountResetRegistry();
    resets.register(resetDevices);
    limiter = { hit: vi.fn(), reset: vi.fn() } as never;
    service = new AuthService(
      users as unknown as UsersRepository,
      passwords as unknown as PasswordService,
      sessions as unknown as SessionService,
      limiter as unknown as LoginLimiterService,
      resets,
      notices as unknown as ResetNoticeService,
    );
  });

  describe("register", () => {
    it("hashes, creates, and establishes a session", async () => {
      passwords.hash.mockResolvedValue("$argon2id$new");
      users.create.mockResolvedValue(USER);
      users.findById.mockResolvedValue(USER);
      const result = await service.register({
        email: "jane@example.com",
        password: "correct-horse-battery",
        displayName: "Jane",
      });
      expect(passwords.hash).toHaveBeenCalledWith("correct-horse-battery");
      expect(result.user).toEqual({
        id: "u1",
        email: "jane@example.com",
        displayName: "Jane",
        isAdmin: false,
      });
      expect(result.sessionId).toBe("sid");
    });

    it("throws 409 on a duplicate email", async () => {
      passwords.hash.mockResolvedValue("$argon2id$new");
      users.create.mockResolvedValue(null); // unique violation
      await expect(
        service.register({
          email: "jane@example.com",
          password: "correct-horse-battery",
          displayName: "Jane",
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("login", () => {
    it("verifies the password and resets the per-email limiter", async () => {
      users.findByEmail.mockResolvedValue(USER);
      users.findById.mockResolvedValue(USER);
      passwords.verify.mockResolvedValue(true);
      const result = await service.login({
        email: "jane@example.com",
        password: "pw",
      });
      expect(result.user.id).toBe("u1");
      expect(sessions.destroy).not.toHaveBeenCalled();
      expect(limiter.reset).toHaveBeenCalledWith("login", "jane@example.com");
    });

    it("ends the new session when the password changed meanwhile", async () => {
      users.findByEmail.mockResolvedValue(USER);
      users.findById.mockResolvedValue({ ...USER, passwordHash: null });
      passwords.verify.mockResolvedValue(true);
      await expect(
        service.login({ email: "jane@example.com", password: "pw" }),
      ).rejects.toThrow("Invalid credentials");
      expect(sessions.destroy).toHaveBeenCalledWith("sid");
    });

    it("returns a generic 401 and burns a hash when the user is missing (anti-enumeration)", async () => {
      users.findByEmail.mockResolvedValue(undefined);
      await expect(
        service.login({ email: "ghost@example.com", password: "pw" }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(passwords.hash).toHaveBeenCalled(); // timing equalisation
      expect(passwords.verify).not.toHaveBeenCalled();
    });

    it("401s on a wrong password", async () => {
      users.findByEmail.mockResolvedValue(USER);
      passwords.verify.mockResolvedValue(false);
      await expect(
        service.login({ email: "jane@example.com", password: "nope" }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it("401s for an OAuth-only user (no password hash)", async () => {
      users.findByEmail.mockResolvedValue({ ...USER, passwordHash: null });
      await expect(
        service.login({ email: "jane@example.com", password: "pw" }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(passwords.hash).toHaveBeenCalled();
    });
  });

  describe("setPassword", () => {
    it("sets a first password on an OAuth-only account without a current one", async () => {
      const read = { ...USER, passwordHash: null, emailConfirmed: true };
      users.findById.mockResolvedValue(read);
      passwords.hash.mockResolvedValue("$argon2id$new");
      await service.setPassword(
        "u1",
        { newPassword: "correct-horse-battery" },
        "sid",
      );
      expect(passwords.verify).not.toHaveBeenCalled();
      expect(users.replacePasswordHash).toHaveBeenCalledWith(
        read,
        "$argon2id$new",
      );
    });

    it("changes an existing password when the current one verifies", async () => {
      users.findById.mockResolvedValue(USER);
      passwords.verify.mockResolvedValue(true);
      passwords.hash.mockResolvedValue("$argon2id$new");
      await service.setPassword(
        "u1",
        {
          currentPassword: "old-passphrase-9",
          newPassword: "correct-horse-battery",
        },
        "sid",
      );
      expect(passwords.verify).toHaveBeenCalledWith(
        "$argon2id$stored",
        "old-passphrase-9",
      );
      expect(users.replacePasswordHash).toHaveBeenCalledWith(
        USER,
        "$argon2id$new",
      );
      expect(limiter.reset).toHaveBeenCalledWith("password", USER.email);
    });

    it("409s when the account changed since it was read", async () => {
      users.findById.mockResolvedValue({ ...USER, passwordHash: null });
      users.replacePasswordHash.mockResolvedValue(false);
      await expect(
        service.setPassword(
          "u1",
          { newPassword: "correct-horse-battery" },
          "sid",
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("409s and writes nothing when the request's session has ended", async () => {
      users.findById.mockResolvedValue({ ...USER, passwordHash: null });
      sessions.exists.mockResolvedValue(false);
      await expect(
        service.setPassword(
          "u1",
          { newPassword: "correct-horse-battery" },
          "sid",
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(users.replacePasswordHash).not.toHaveBeenCalled();
    });

    it("400s when changing an existing password without the current one", async () => {
      users.findById.mockResolvedValue(USER);
      await expect(
        service.setPassword(
          "u1",
          { newPassword: "correct-horse-battery" },
          "sid",
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(users.replacePasswordHash).not.toHaveBeenCalled();
    });

    it("401s when the current password is wrong", async () => {
      users.findById.mockResolvedValue(USER);
      passwords.verify.mockResolvedValue(false);
      await expect(
        service.setPassword(
          "u1",
          {
            currentPassword: "nope",
            newPassword: "correct-horse-battery",
          },
          "sid",
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(users.replacePasswordHash).not.toHaveBeenCalled();
    });

    it("401s when the user no longer exists", async () => {
      users.findById.mockResolvedValue(undefined);
      await expect(
        service.setPassword(
          "u1",
          { newPassword: "correct-horse-battery" },
          "sid",
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe("oauthLogin", () => {
    const verified: GoogleProfile = {
      sub: "g-sub",
      email: "jane@example.com",
      emailVerified: true,
      name: "Jane G",
    };

    beforeEach(() => {
      users.findById.mockResolvedValue({ ...USER, emailConfirmed: true });
    });

    it("signs in to a confirmed account and resets nothing", async () => {
      users.findByEmail.mockResolvedValue({ ...USER, emailConfirmed: true });
      const result = await service.oauthLogin(verified);
      expect(result.user.id).toBe("u1");
      expect(result.tellReset).toBe(false);
      expect(users.create).not.toHaveBeenCalled();
      expect(users.removeUnconfirmedPassword).not.toHaveBeenCalled();
      expect(sessions.destroyAllForUser).not.toHaveBeenCalled();
      expect(resetDevices).not.toHaveBeenCalled();
    });

    it("links to an unconfirmed account after resetting its sign-in methods, in order", async () => {
      users.findByEmail.mockResolvedValue(USER);
      const result = await service.oauthLogin(verified);
      expect(result.user.id).toBe("u1");
      expect(result.tellReset).toBe(true);
      const steps = [
        users.removeUnconfirmedPassword,
        sessions.destroyAllForUser,
        resetDevices,
        notices.remember,
        users.confirmEmail,
        sessions.create,
        notices.take,
      ].map((step) => step.mock.invocationCallOrder);
      expect(steps.map((calls) => calls.length)).toEqual([1, 1, 1, 1, 1, 1, 1]);
      expect(steps.flat()).toEqual(steps.flat().toSorted((a, b) => a - b));
    });

    it("doesn't confirm the address when the message can't be remembered", async () => {
      users.findByEmail.mockResolvedValue(USER);
      notices.remember.mockRejectedValue(new Error("valkey went away"));
      await expect(service.oauthLogin(verified)).rejects.toThrow(
        "valkey went away",
      );
      expect(users.confirmEmail).not.toHaveBeenCalled();
      expect(sessions.create).not.toHaveBeenCalled();
    });

    it("starts the reset again when a password was set meanwhile", async () => {
      users.findByEmail.mockResolvedValue(USER);
      users.confirmEmail.mockResolvedValueOnce(false);
      expect((await service.oauthLogin(verified)).tellReset).toBe(true);
      expect(users.removeUnconfirmedPassword).toHaveBeenCalledTimes(2);
      expect(resetDevices).toHaveBeenCalledTimes(2);
    });

    it("signs in without a reset when another sign-in just finished it", async () => {
      users.findByEmail.mockResolvedValue(USER);
      users.removeUnconfirmedPassword.mockResolvedValue(false);
      users.findById.mockResolvedValue({ ...USER, emailConfirmed: true });
      expect((await service.oauthLogin(verified)).tellReset).toBe(false);
      expect(sessions.destroyAllForUser).not.toHaveBeenCalled();
    });

    it("gives no session when the account is deleted meanwhile", async () => {
      users.findByEmail.mockResolvedValue(USER);
      users.removeUnconfirmedPassword.mockResolvedValue(false);
      users.findById.mockResolvedValue(undefined);
      await expect(service.oauthLogin(verified)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(sessions.create).not.toHaveBeenCalled();
      expect(notices.forget).toHaveBeenCalledWith("u1");
    });

    it.each([
      ["", () => Promise.resolve()],
      [
        ", also when the session can't be removed",
        () => Promise.reject(new Error("valkey went away")),
      ],
    ])(
      "gives no session and reports the error when the account can't be read%s",
      async (_, destroy) => {
        users.findByEmail.mockResolvedValue({ ...USER, emailConfirmed: true });
        users.findById.mockRejectedValue(new Error("database went away"));
        sessions.destroy.mockImplementation(destroy);
        await expect(service.oauthLogin(verified)).rejects.toThrow(
          "database went away",
        );
        expect(sessions.destroy).toHaveBeenCalledWith("sid");
      },
    );

    it("signs in only to an account that exists", async () => {
      users.findByEmail.mockResolvedValue({ ...USER, emailConfirmed: true });
      users.findById.mockResolvedValue(undefined);
      await expect(service.oauthLogin(verified)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(sessions.destroy).toHaveBeenCalledWith("sid");
    });

    it("keeps the new session when the password changed meanwhile", async () => {
      users.findByEmail.mockResolvedValue({ ...USER, emailConfirmed: true });
      users.findById.mockResolvedValue({
        ...USER,
        passwordHash: "$argon2id$new",
        emailConfirmed: true,
      });
      expect((await service.oauthLogin(verified)).sessionId).toBe("sid");
      expect(sessions.destroy).not.toHaveBeenCalled();
    });

    it("creates an OAuth-only user when none exists", async () => {
      users.findByEmail.mockResolvedValue(undefined);
      users.create.mockResolvedValue({
        ...USER,
        passwordHash: null,
        emailConfirmed: true,
      });
      const result = await service.oauthLogin(verified);
      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "jane@example.com",
          passwordHash: null,
          emailConfirmed: true,
        }),
      );
      expect(result.user.id).toBe("u1");
      expect(result.tellReset).toBe(false);
    });

    it("refuses an unverified Google email", async () => {
      await expect(
        service.oauthLogin({ ...verified, emailVerified: false }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(users.findByEmail).not.toHaveBeenCalled();
    });
  });
});
