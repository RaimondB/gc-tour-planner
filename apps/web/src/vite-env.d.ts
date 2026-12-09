/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_MAP_STYLE_URL?: string;
  /** Cloudflare Turnstile site key. When set, /register shows the captcha. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  /**
   * Cloudflare Web Analytics token (public). When set, the cookieless beacon is
   * injected and a privacy note shows in the footer. Set in production only; left
   * unset in dev/UAT/e2e so they emit no analytics. See lib/cloudflare-analytics.ts.
   */
  readonly VITE_CF_WEB_ANALYTICS_TOKEN?: string;
  /**
   * Deployment environment: "production" or "uat" (default). Drives the app name
   * suffix and badged icons so an installed UAT PWA is distinguishable from prod.
   * Prod sets "production"; dev/UAT leave it unset. See lib/app-identity.ts.
   */
  readonly VITE_APP_ENV?: string;
  /**
   * When set (e2e/dev only), injects test helpers under `window.__gctp` — e.g.
   * the live MapLibre map for Playwright assertions. Unset in normal builds, so
   * the helper code tree-shakes away. See src/lib/test-helpers.ts.
   */
  readonly VITE_E2E?: string;
  /**
   * Privacy-policy facts about this deployment (FR-P13, ADR-0045): who runs it,
   * how to reach them, where it is hosted, how long logs and backups are kept.
   * Operator-provided at build time, never committed. See lib/privacy-config.ts.
   */
  readonly VITE_PRIVACY_CONTROLLER?: string;
  readonly VITE_PRIVACY_CONTACT?: string;
  readonly VITE_PRIVACY_HOSTING?: string;
  readonly VITE_PRIVACY_LOG_RETENTION?: string;
  readonly VITE_PRIVACY_BACKUP_RETENTION?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** ISO-8601 build timestamp, injected by Vite `define`. See vite.config.ts. */
declare const __APP_BUILD_TIME__: string;
