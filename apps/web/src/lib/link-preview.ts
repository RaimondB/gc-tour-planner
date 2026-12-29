// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The picture that other sites and chat apps show with a shared link. They need
 * its full address, and only the deployment knows that: the public build arg
 * `VITE_SITE_URL`. Unset, there is no picture; the title and description in
 * `index.html` don't need it. Used by vite.config.ts.
 */

/** The site's address without a path, or null when it isn't set. */
export function siteOrigin(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  // A name without a dot can't be reached by other sites. It is also what is
  // left of "https://https://…", which is a valid address of the host "https".
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes("."))
    throw new Error(
      "VITE_SITE_URL must be the site's full public address, with https:// once and a domain name, such as https://<app-host>. Leave it empty for no picture with a shared link.",
    );
  return url.origin;
}

export interface PreviewPicture {
  /** Its path on the site, starting with a slash. */
  path: string;
  type: string;
  width: number;
  height: number;
  alt: string;
}

export interface MetaTag {
  tag: "meta";
  attrs: Record<string, string>;
  injectTo: "head";
}

export function pictureTags(
  origin: string,
  picture: PreviewPicture,
): MetaTag[] {
  const tag = (attrs: Record<string, string>): MetaTag => ({
    tag: "meta",
    attrs,
    injectTo: "head",
  });
  return [
    tag({ property: "og:image", content: `${origin}${picture.path}` }),
    tag({ property: "og:image:type", content: picture.type }),
    tag({ property: "og:image:width", content: String(picture.width) }),
    tag({ property: "og:image:height", content: String(picture.height) }),
    tag({ property: "og:image:alt", content: picture.alt }),
    // Without it, some sites show the picture small beside the text.
    tag({ name: "twitter:card", content: "summary_large_image" }),
  ];
}
