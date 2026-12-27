// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Logger,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { Auth } from "@gctp/shared";
import type { Request, Response } from "express";
import type { AuthUser } from "./auth.types.js";
import type { AuthConfig } from "./auth.config.js";
import { AUTH_CONFIG } from "./auth.config.js";
import { AuthService, type EstablishedSession } from "./auth.service.js";
import { clientIp, trustCfFromEnv, type IpRequest } from "./client-ip.js";
import {
  clearAuthCookies,
  clearGoogleStateCookie,
  GOOGLE_STATE_COOKIE,
  setAuthCookies,
  setGoogleStateCookie,
  SESSION_COOKIE,
} from "./cookies.js";
import { CurrentUser } from "./current-user.decorator.js";
import { GoogleOAuthService } from "./google-oauth.service.js";
import { postLoginUrl, signInFailedUrl } from "./post-login-redirect.js";
import { Public } from "./public.decorator.js";
import { TurnstileService } from "./turnstile.service.js";

const sessionCookie = (req: Request): string | undefined =>
  (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];

/**
 * Whether the `state` that came back is the one in this browser's cookie. A
 * link can carry it twice (a list), and cookie-parser reads some values as an
 * object: only one plain text on each side counts.
 */
function sameState(returned: unknown, kept: unknown): boolean {
  if (typeof returned !== "string" || typeof kept !== "string") return false;
  const [a, b] = [Buffer.from(returned), Buffer.from(kept)];
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** Per-IP throttle for the credential endpoints (FR-P9). */
const AUTH_THROTTLE = { default: { limit: 10, ttl: 60_000 } } as const;

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly auth: AuthService,
    private readonly google: GoogleOAuthService,
    private readonly turnstile: TurnstileService,
    @Inject(AUTH_CONFIG) private readonly cfg: AuthConfig,
  ) {}

  /**
   * Set both auth cookies from a freshly established session. A browser has one
   * session: the one it had until now ends.
   */
  private async applySession(
    req: Request,
    res: Response,
    established: EstablishedSession,
  ): Promise<AuthUser> {
    try {
      await this.auth.logout(sessionCookie(req));
    } catch (err) {
      // No reason to refuse the sign-in: that session ends by itself.
      this.logger.warn(`Couldn't end the session before: ${String(err)}`);
    }
    setAuthCookies(res, this.cfg, established.sessionId, established.csrf);
    return established.user;
  }

  @Post("register")
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: "Self-service registration (email + password)" })
  @ApiResponse({ status: 201, description: "Registered; session established." })
  @ApiResponse({
    status: 400,
    description: "Invalid input or missing captcha.",
  })
  @ApiResponse({ status: 403, description: "Captcha verification failed." })
  @ApiResponse({ status: 409, description: "Email already registered." })
  async register(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthUser> {
    const parsed = Auth.RegisterInput.safeParse(req.body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    // Human-verification gate (FR-P5, Gate 1.4). The token rides alongside the
    // account fields in the body; RegisterInput strips it. No-op when disabled.
    const body = req.body as { turnstileToken?: unknown };
    const token =
      typeof body?.turnstileToken === "string"
        ? body.turnstileToken
        : undefined;
    await this.turnstile.verify(
      token,
      clientIp(req as unknown as IpRequest, {
        trustCfConnectingIp: trustCfFromEnv(),
      }),
    );
    const established = await this.auth.register(parsed.data);
    return this.applySession(req, res, established);
  }

  @Post("login")
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle(AUTH_THROTTLE)
  @HttpCode(200)
  @ApiOperation({ summary: "Password login; establishes a session" })
  @ApiResponse({ status: 200, description: "Logged in; session established." })
  @ApiResponse({ status: 401, description: "Invalid credentials." })
  async login(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthUser> {
    const parsed = Auth.LoginInput.safeParse(req.body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const established = await this.auth.login(parsed.data);
    return this.applySession(req, res, established);
  }

  @Post("logout")
  @HttpCode(204)
  @ApiOperation({ summary: "Logout; clears cookies and deletes the session" })
  @ApiResponse({ status: 204, description: "Logged out." })
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(sessionCookie(req));
    clearAuthCookies(res, this.cfg);
  }

  @Post("password")
  @HttpCode(204)
  @ApiOperation({
    summary: "Set or change the signed-in user's password",
  })
  @ApiResponse({ status: 204, description: "Password updated." })
  @ApiResponse({
    status: 400,
    description: "Invalid input, or current password required but missing.",
  })
  @ApiResponse({
    status: 401,
    description: "Not authenticated, or current password incorrect.",
  })
  @ApiResponse({
    status: 409,
    description: "The account's sign-in changed meanwhile; nothing was set.",
  })
  async setPassword(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<void> {
    const parsed = Auth.SetPasswordInput.safeParse(req.body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    await this.auth.setPassword(user.id, parsed.data, req.sessionId);
  }

  @Get("me")
  @ApiOperation({ summary: "The currently authenticated user" })
  @ApiResponse({ status: 200, description: "The current AuthUser." })
  @ApiResponse({ status: 401, description: "Not authenticated." })
  me(@CurrentUser() user: AuthUser): AuthUser {
    return user;
  }

  @Get("profile")
  @ApiOperation({ summary: "The signed-in user's editable profile settings" })
  @ApiResponse({ status: 200, description: "The current profile settings." })
  @ApiResponse({ status: 401, description: "Not authenticated." })
  async getProfile(
    @CurrentUser() user: AuthUser,
  ): Promise<Auth.ProfileResponse> {
    return this.auth.getProfile(user.id);
  }

  @Post("profile")
  @ApiOperation({
    summary: "Update the signed-in user's profile (Geocaching account GUID)",
  })
  @ApiResponse({ status: 201, description: "Updated profile settings." })
  @ApiResponse({ status: 400, description: "Invalid input." })
  @ApiResponse({ status: 401, description: "Not authenticated." })
  async updateProfile(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<Auth.ProfileResponse> {
    const parsed = Auth.UpdateProfileInput.safeParse(req.body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.auth.updateProfile(user.id, parsed.data);
  }

  @Get("google")
  @Public()
  @ApiOperation({ summary: "Begin Google OAuth (redirects to Google)" })
  @ApiResponse({
    status: 302,
    description:
      "Redirect to the Google consent screen, with a cookie that ties the return to this browser.",
  })
  @ApiResponse({ status: 503, description: "Google OAuth isn't configured." })
  googleStart(@Res() res: Response): void {
    const state = randomBytes(32).toString("base64url");
    const url = this.google.authorizationUrl(state);
    setGoogleStateCookie(res, this.cfg, state);
    res.redirect(url);
  }

  @Get("google/callback")
  @Public()
  @ApiOperation({ summary: "Google OAuth return; establishes a session" })
  @ApiResponse({
    status: 302,
    description:
      "Redirect to the app after sign-in, with `google_linked=1` when earlier sign-in methods were reset; or to `/login?google=failed` when it isn't completed.",
  })
  async googleCallback(
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    let next: string;
    try {
      next = await this.finishGoogle(req, res);
    } catch (err) {
      this.logGoogleFailure(err);
      next = signInFailedUrl(this.cfg.postLoginRedirect);
    }
    res.redirect(next);
  }

  /** Sign in whoever comes back from Google; returns where they go next. */
  private async finishGoogle(req: Request, res: Response): Promise<string> {
    const { state, code } = req.query;
    const cookies = req.cookies as Record<string, unknown> | undefined;
    if (!sameState(state, cookies?.[GOOGLE_STATE_COOKIE]))
      throw new UnauthorizedException("Not started in this browser");
    clearGoogleStateCookie(res, this.cfg);
    const profile = await this.google.exchangeCode(
      typeof code === "string" ? code : undefined,
    );
    const established = await this.auth.oauthLogin(profile);
    await this.applySession(req, res, established);
    return postLoginUrl(this.cfg.postLoginRedirect, established.tellReset);
  }

  /** Never logs what the link carried: its code and state are secrets. */
  private logGoogleFailure(err: unknown): void {
    const what = "Google sign-in wasn't completed";
    if (err instanceof HttpException && err.getStatus() < 500)
      this.logger.warn(`${what}: ${err.message}`);
    else
      this.logger.error(
        `${what}: ${String(err)}`,
        err instanceof Error ? err.stack : undefined,
      );
  }
}
