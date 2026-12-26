// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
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
import { clearAuthCookies, setAuthCookies, SESSION_COOKIE } from "./cookies.js";
import { CurrentUser } from "./current-user.decorator.js";
import { GoogleOAuthService } from "./google-oauth.service.js";
import { postLoginUrl } from "./post-login-redirect.js";
import { Public } from "./public.decorator.js";
import { SessionService } from "./session.service.js";
import { TurnstileService } from "./turnstile.service.js";

const sessionCookie = (req: Request): string | undefined =>
  (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];

/** Per-IP throttle for the credential endpoints (FR-P9). */
const AUTH_THROTTLE = { default: { limit: 10, ttl: 60_000 } } as const;

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly google: GoogleOAuthService,
    private readonly turnstile: TurnstileService,
    private readonly sessions: SessionService,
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
    await this.auth.logout(sessionCookie(req));
    setAuthCookies(res, this.cfg, established);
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
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "The currently authenticated user; renews the auth cookies",
  })
  @ApiResponse({ status: 200, description: "The current AuthUser." })
  @ApiResponse({ status: 401, description: "Not authenticated." })
  async me(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthUser> {
    // Besides signing in, only this answer sets the cookies. The web client
    // stops waiting for it before a sign-in, so it can't replace newer ones.
    // The dev bypass has no session.
    if (req.sessionId) {
      const session = await this.sessions.get(req.sessionId);
      if (!session) throw new UnauthorizedException("Session expired");
      setAuthCookies(res, this.cfg, { ...session, sessionId: req.sessionId });
    }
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
    description: "Redirect to the Google consent screen.",
  })
  async googleStart(@Res() res: Response): Promise<void> {
    const url = await this.google.authorizationUrl();
    res.redirect(url);
  }

  @Get("google/callback")
  @Public()
  @ApiOperation({ summary: "Google OAuth return; establishes a session" })
  @ApiResponse({
    status: 302,
    description:
      "Redirect to the app after sign-in; with `google_linked=1` when earlier sign-in methods were reset.",
  })
  async googleCallback(
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const query = req.query as Record<string, string | undefined>;
    await this.google.verifyState(query.state);
    const profile = await this.google.exchangeCode(query.code);
    const established = await this.auth.oauthLogin(profile);
    await this.applySession(req, res, established);
    res.redirect(
      postLoginUrl(this.cfg.postLoginRedirect, established.tellReset),
    );
  }
}
