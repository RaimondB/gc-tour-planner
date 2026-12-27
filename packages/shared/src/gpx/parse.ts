// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { XMLParser } from "fast-xml-parser";
import {
  CACHE_TYPES,
  type CacheType,
  type WaypointType,
} from "../caches/index.js";
import { scanDescriptionHints } from "../caches/description-hints.js";
import {
  GPX_MAX_CODE_LENGTH,
  GPX_MAX_NAME_LENGTH,
  GPX_MAX_TEXT_LENGTH,
  GPX_MAX_WARNINGS,
} from "./batch.js";
import type { ParsedCache, ParsedGpx, ParsedWaypoint } from "./types.js";

/**
 * Parse a Groundspeak Pocket Query (or generic) GPX document into the project's
 * canonical shapes.
 *
 * Behavior:
 * - Each `<wpt>` with a `<groundspeak:cache>` child becomes a `ParsedCache`.
 * - Other `<wpt>` rows are heuristically classified as additional waypoints
 *   (parking, reference, stages, trailhead, final, question) using `<sym>` and
 *   the `<name>` prefix conventions used by GSAK and the Groundspeak app.
 * - The parser never throws on a recoverable problem; it records the issue in
 *   `warnings` and skips the offending row. A file it can't read throws a
 *   {@link GpxParseError}.
 * - Long names, hints and notes are cut, rows with a code that is too long are
 *   skipped, and the warnings end after `GPX_MAX_WARNINGS` with a total.
 */
export function parseGpx(xml: string): ParsedGpx {
  let doc: GpxDocument;
  try {
    doc = parseXml(xml);
  } catch (err) {
    throw new GpxParseError(withoutContents(err));
  }
  try {
    return fromDocument(doc);
  } catch (err) {
    // This message can quote the file anywhere, so only the kind of error.
    const kind = err instanceof Error ? err.name : "error";
    throw new GpxParseError(`${kind} in a file that is valid XML`);
  }
}

/**
 * The file can't be read. The message is technical, for a log: it never holds
 * a part of the file, which can be personal. Users see `IMPORT_TEXTS.damaged`.
 */
export class GpxParseError extends Error {
  override name = "GpxParseError";
}

/**
 * What the XML parser says, up to where it quotes the file: after a colon, a
 * quotation mark or "name", or in its `Context`.
 */
function withoutContents(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  return message.split(/\. Context|[:"'<]|(?<=\bname) /)[0]!.trim();
}

interface GpxDocument {
  gpx?: { wpt?: GpxWpt[]; time?: string | number; name?: string | number };
}

function parseXml(xml: string): GpxDocument {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    removeNSPrefix: false,
    parseTagValue: true,
    parseAttributeValue: true,
    trimValues: true,
    isArray: (name) => name === "wpt" || name === "groundspeak:attribute",
    // A hint is text, never a number: returning a changed value skips the
    // number parsing (`007` would become 7). toParsedCache trims it again.
    tagValueProcessor: (name, value) =>
      name === "groundspeak:encoded_hints" ? ` ${value}` : undefined,
  });

  return parser.parse(xml) as GpxDocument;
}

function fromDocument(doc: GpxDocument): ParsedGpx {
  const wpts = doc.gpx?.wpt ?? [];
  // Top-level `<gpx><time>` is Groundspeak's PQ generation timestamp
  // (e.g. "2026-05-24T08:05:56.3784912Z"). We surface it on
  // `ParsedGpx.exportedAt` so the upsert path can apply the staleness
  // guard. Normalize to RFC3339 string; null when missing or unparseable.
  const exportedAt = normalizeTimestamp(doc.gpx?.time);
  // A "My Finds" Pocket Query is stamped by geocaching.com with the
  // top-level `<gpx><name>My Finds Pocket Query</name>`. Detecting it
  // lets the ingest path mark every cache as found automatically — no
  // manual toggle. Match leniently (case-insensitive, substring) so a
  // localized or slightly-renamed variant still trips it.
  const gpxName = textOrNull(doc.gpx?.name);
  const isMyFinds = gpxName !== null && /my finds/i.test(gpxName);

  const caches: ParsedCache[] = [];
  const waypoints: ParsedWaypoint[] = [];
  const warnings: string[] = [];

  for (const wpt of wpts) {
    const lat = numOrNull(wpt["@_lat"]);
    const lon = numOrNull(wpt["@_lon"]);
    if (lat === null || lon === null) {
      warnings.push(
        `<wpt> missing lat/lon (name="${inWarning(wpt.name)}") — skipped`,
      );
      continue;
    }

    const gsCache = wpt["groundspeak:cache"];
    const sym = textOrNull(wpt.sym);
    const name = textOrNull(wpt.name) ?? "";

    if (gsCache) {
      const adventureId = extractAdventureId(textOrNull(wpt.url));
      const { stageSequence, stageTotal } = extractStageInfo(wpt);
      // Lab2Gpx (fetched with a userGuid) stamps `<sym>Geocache Found</sym>` on
      // each stage the user has completed — the per-stage ground truth for
      // crossing off Adventure Lab progress (FR-I19). Completion is per stage,
      // not in sequence, so the sym is authoritative (not a count inference).
      const found = (sym ?? "").toLowerCase().includes("found");
      const cache = toParsedCache(
        name,
        lat,
        lon,
        gsCache,
        { adventureId, stageSequence, stageTotal, found },
        warnings,
      );
      if (cache) caches.push(cache);
      continue;
    }

    const wpType = classifyWaypoint(sym, name);
    if (!wpType) {
      warnings.push(
        `<wpt name="${inWarning(name)}" sym="${inWarning(sym)}"> not recognized — skipped`,
      );
      continue;
    }

    const parentCode = extractParentCode(name);
    if (parentCode.length > GPX_MAX_CODE_LENGTH) {
      warnings.push(`<wpt> with a code that is too long — skipped`);
      continue;
    }

    waypoints.push({
      parentCode,
      type: wpType,
      name: name.slice(0, GPX_MAX_NAME_LENGTH),
      location: [lon, lat],
      note:
        (textOrNull(wpt.desc) ?? textOrNull(wpt.cmt))?.slice(
          0,
          GPX_MAX_TEXT_LENGTH,
        ) ?? null,
    });
  }

  return {
    caches,
    waypoints,
    warnings: shortList(warnings),
    exportedAt,
    isMyFinds,
  };
}

/** The first warnings and, when there are more, how many there are in total. */
function shortList(warnings: string[]): string[] {
  if (warnings.length <= GPX_MAX_WARNINGS) return warnings;
  return [
    ...warnings.slice(0, GPX_MAX_WARNINGS),
    `${warnings.length} warnings in total, of which the first ${GPX_MAX_WARNINGS} are listed`,
  ];
}

/** Text from the file as a warning quotes it. */
function inWarning(v: unknown): string {
  return (textOrNull(v) ?? "").slice(0, GPX_MAX_CODE_LENGTH);
}

/**
 * Convert a Groundspeak `<time>` value to an RFC-3339 string with
 * timezone offset, or null if the input is missing or unparseable.
 * Groundspeak emits values like `2026-05-24T08:05:56.3784912Z` (UTC,
 * sub-microsecond precision) and `2022-02-01T00:00:00` (naive). The
 * naive form is treated as UTC by JS Date — fine for our use (we only
 * compare for ordering).
 */
function normalizeTimestamp(raw: string | number | undefined): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const s = String(raw);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/* --- internal helpers --------------------------------------------------- */

interface GpxWpt {
  "@_lat"?: string | number;
  "@_lon"?: string | number;
  name?: string;
  desc?: string;
  cmt?: string;
  sym?: string;
  type?: string;
  url?: string;
  urlname?: string;
  "lab2gpx:adventureLab"?: { "lab2gpx:stagesTotal"?: string | number };
  "groundspeak:cache"?: GroundspeakCache;
}

/**
 * Adventure Lab stage position + total, parsed from a Lab2Gpx stage `<wpt>`.
 * The 1-based sequence is the `S{n}` prefix of `<urlname>` (e.g.
 * `S2 Adventure Title`); the total is the `<lab2gpx:stagesTotal>` extension.
 * Both null for ordinary caches (no `urlname` S-prefix, no lab2gpx extension).
 */
function extractStageInfo(wpt: GpxWpt): {
  stageSequence: number | null;
  stageTotal: number | null;
} {
  const urlname = textOrNull(wpt.urlname);
  const seqMatch = urlname?.match(/^\s*S(\d+)\b/i);
  const stageSequence = seqMatch?.[1] ? Number(seqMatch[1]) : null;
  const stageTotal = numOrNull(
    wpt["lab2gpx:adventureLab"]?.["lab2gpx:stagesTotal"],
  );
  return { stageSequence, stageTotal };
}

/**
 * Parse the Adventure Lab deep-link id out of a stage `<wpt>`'s `<url>`.
 * Lab2Gpx emits `<url>https://labs.geocaching.com/goto/<id></url>` per stage,
 * where `<id>` is the value the `/goto/` endpoint resolves — either a GUID
 * (`…/goto/0f5c…`) or a human slug the adventure owner set
 * (`…/goto/MooieMonumenten`). Both forms are identical across an adventure's
 * stages, so either groups them correctly, and `goto/<id>` is a working deep
 * link in both cases. We grab the whole path segment rather than insisting on a
 * GUID — older imports whose adventures use a slug were silently left without an
 * id otherwise. Canonical GUIDs are lower-cased (Lab2Gpx already emits them so);
 * a slug keeps its original case so the deep link still resolves. Returns null
 * for any non-AL URL (e.g. a normal PQ listing link), so ordinary caches are
 * unaffected.
 */
function extractAdventureId(url: string | null): string | null {
  if (!url) return null;
  const m = url.match(/labs\.geocaching\.com\/goto\/([^\s/?#<>"']+)/i);
  const seg = m?.[1];
  if (!seg || seg.length > GPX_MAX_CODE_LENGTH) return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    seg,
  )
    ? seg.toLowerCase()
    : seg;
}

interface GroundspeakCache {
  "@_id"?: string | number;
  "@_archived"?: string | boolean;
  "@_available"?: string | boolean;
  "groundspeak:name"?: string;
  "groundspeak:type"?: string;
  "groundspeak:difficulty"?: string | number;
  "groundspeak:terrain"?: string | number;
  "groundspeak:container"?: string;
  "groundspeak:attributes"?: {
    "groundspeak:attribute"?: GroundspeakAttribute[];
  };
  // Cache descriptions. `html="True"` is the common case (PQs ship
  // markup); fast-xml-parser hands us the decoded inner text either
  // way. `#text` is fast-xml-parser's bucket for the element's text
  // content when the element also has attributes (like `html`).
  "groundspeak:short_description"?:
    | string
    | { "#text"?: string; "@_html"?: string | boolean };
  "groundspeak:long_description"?:
    | string
    | { "#text"?: string; "@_html"?: string | boolean };
  "groundspeak:encoded_hints"?: string | number | { "#text"?: string };
}

interface GroundspeakAttribute {
  "@_id"?: string | number;
  "@_inc"?: string | number;
  "#text"?: string;
}

/** Map a Groundspeak cache type string to our canonical enum, or null if unknown. */
export function normalizeCacheType(raw: string | undefined): CacheType | null {
  if (!raw) return null;
  // PQs label types like "Traditional Cache", "Multi-cache", "Unknown Cache", "Earthcache".
  const head = raw.split("|")[0]?.trim() ?? raw.trim();
  const lower = head.toLowerCase();
  if (lower.startsWith("traditional")) return "Traditional";
  if (lower.startsWith("multi")) return "Multi";
  if (
    lower.startsWith("unknown") ||
    lower.startsWith("mystery") ||
    lower.startsWith("puzzle")
  )
    return "Mystery";
  if (lower.startsWith("letterbox")) return "Letterbox";
  if (lower.startsWith("earth")) return "EarthCache";
  if (
    lower.startsWith("event") ||
    lower.startsWith("mega-event") ||
    lower.startsWith("giga-event")
  )
    return "Event";
  if (lower.startsWith("virtual")) return "Virtual";
  if (lower.startsWith("webcam")) return "Webcam";
  if (lower.startsWith("wherigo")) return "Wherigo";
  // A pocket query spells it out: "Cache In Trash Out Event".
  if (lower.startsWith("cito") || lower.startsWith("cache in trash out"))
    return "CITO";
  // Adventure Lab stages. Lab2Gpx exports `<groundspeak:type>Lab Cache</…>` by
  // default; a synthesized export may use "Adventure Lab" directly. Both map to
  // our canonical "Adventure Lab" type.
  if (lower.startsWith("lab") || lower.startsWith("adventure"))
    return "Adventure Lab";
  for (const t of CACHE_TYPES) if (lower === t.toLowerCase()) return t;
  return "Other";
}

function toParsedCache(
  name: string,
  lat: number,
  lon: number,
  gs: GroundspeakCache,
  adventure: {
    adventureId: string | null;
    stageSequence: number | null;
    stageTotal: number | null;
    found: boolean;
  },
  warnings: string[],
): ParsedCache | null {
  const code = name.trim();
  if (!code) {
    warnings.push("<wpt> with groundspeak:cache but no <name> — skipped");
    return null;
  }
  if (code.length > GPX_MAX_CODE_LENGTH) {
    warnings.push("cache with a code that is too long — skipped");
    return null;
  }
  const type = normalizeCacheType(
    textOrNull(gs["groundspeak:type"]) ?? undefined,
  );
  if (!type) {
    warnings.push(
      `cache ${code} has unknown type "${inWarning(gs["groundspeak:type"])}" — using 'Other'`,
    );
  }
  const archivedAttr = gs["@_archived"];
  const archived =
    typeof archivedAttr === "boolean"
      ? archivedAttr
      : String(archivedAttr ?? "").toLowerCase() === "true";
  // Groundspeak distinguishes available=false from archived=true:
  //   - archived=true: cache is permanently gone (delete-it gone).
  //   - available=false + archived=false: temporarily disabled by the
  //     owner (typically for maintenance). May come back.
  // We map the temp-disabled case to `disabled=true`. An archived
  // cache is also "not available" but we report it under archived;
  // disabled stays false to keep the booleans orthogonal in the UI.
  const availableAttr = gs["@_available"];
  const available =
    availableAttr === undefined
      ? true
      : typeof availableAttr === "boolean"
        ? availableAttr
        : String(availableAttr).toLowerCase() === "true";
  const disabled = !available && !archived;

  const attributes = (
    gs["groundspeak:attributes"]?.["groundspeak:attribute"] ?? []
  )
    .map((a) => ({
      id: Number(a["@_id"] ?? 0),
      positive: String(a["@_inc"] ?? "1") !== "0",
    }))
    .filter((a) => Number.isInteger(a.id) && a.id > 0);

  // FR-SF8: scan short + long descriptions for tool-related keywords.
  // Descriptions are usually HTML; we strip tags + entities to plain
  // text before passing to the scanner so regex word-boundary matches
  // aren't blocked by `<strong>fishing rod</strong>` style markup.
  const descText = extractDescriptionText(gs);
  const descriptionHints = descText ? scanDescriptionHints(descText) : [];

  // Lab2Gpx `mark` mode prefixes a *linear* adventure's stage names with
  // "[L] " (the GC `IsLinear` flag). Strip it from the display name and record
  // linearity — meaningful only for AL stages (those with an adventureId);
  // `null` for ordinary caches so they're never mistaken for random-order ALs.
  const rawName = (textOrNull(gs["groundspeak:name"]) ?? code).trim();
  const linearMark = /^\[L\]\s*/i.exec(rawName);
  const displayName = (
    linearMark ? rawName.slice(linearMark[0].length) : rawName
  ).slice(0, GPX_MAX_NAME_LENGTH);
  const adventureSequential =
    adventure.adventureId !== null ? linearMark !== null : null;

  return {
    sourceId: code,
    code,
    type: type ?? "Other",
    name: displayName,
    location: [lon, lat],
    difficulty: numOrNull(gs["groundspeak:difficulty"]),
    terrain: numOrNull(gs["groundspeak:terrain"]),
    size:
      textOrNull(gs["groundspeak:container"])?.slice(0, GPX_MAX_NAME_LENGTH) ??
      null,
    archived,
    disabled,
    attributes,
    descriptionHints,
    ...("groundspeak:encoded_hints" in gs
      ? { hint: hintText(gs["groundspeak:encoded_hints"]) }
      : {}),
    adventureId: adventure.adventureId,
    stageSequence: adventure.stageSequence,
    stageTotal: adventure.stageTotal,
    adventureSequential,
    found: adventure.found,
  };
}

/**
 * The hint as stored: the export's plain text, numeric character references
 * decoded (the XML parser leaves `&#233;` as is), trimmed and cut; `null` when
 * empty.
 */
function hintText(raw: unknown): string | null {
  const text =
    typeof raw === "object" && raw !== null
      ? (raw as { "#text"?: unknown })["#text"]
      : raw;
  if (text === undefined || text === null) return null;
  const decoded = String(text)
    .replace(/&#x([0-9a-f]+);/gi, (m, h: string) =>
      fromCode(parseInt(h, 16), m),
    )
    .replace(/&#(\d+);/g, (m, d: string) => fromCode(Number(d), m))
    .trim()
    .slice(0, GPX_MAX_TEXT_LENGTH);
  return decoded === "" ? null : decoded;
}

function fromCode(code: number, original: string): string {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : original;
}

/**
 * Pull short + long description text out of a `<groundspeak:cache>`
 * element. Returns `""` when nothing usable is present. Tolerant of
 * both string-typed elements (plain `<groundspeak:short_description>`)
 * and object-typed (`<… html="True">…</…>` which fast-xml-parser
 * collapses into `{ "#text": …, "@_html": … }`).
 *
 * HTML is stripped to plain text via a small helper — the scanner
 * runs against the visible prose, not the markup. We intentionally
 * keep this loose (no DOM parser) since the dictionary entries use
 * word-boundary regex which would otherwise miss
 * `<strong>fishing rod</strong>`.
 */
function extractDescriptionText(gs: GroundspeakCache): string {
  const pieces: string[] = [];
  const short = gs["groundspeak:short_description"];
  const long = gs["groundspeak:long_description"];
  for (const raw of [short, long]) {
    if (!raw) continue;
    if (typeof raw === "string") {
      pieces.push(raw);
    } else if (typeof raw === "object" && typeof raw["#text"] === "string") {
      pieces.push(raw["#text"]);
    }
  }
  if (pieces.length === 0) return "";
  return stripHtml(pieces.join("\n"));
}

/**
 * Replace HTML tags with spaces and decode the handful of entities
 * Groundspeak descriptions commonly emit (`&lt; &gt; &amp; &quot;
 * &nbsp;`). Not a full HTML parser — by design. Anything else is
 * left as-is and the regex scanner just doesn't match it.
 *
 * Order matters: `&amp;` is decoded **last** so an ampersand it produces
 * cannot be re-read as the start of another entity (e.g. literal `&amp;lt;`
 * must stay `&lt;`, not collapse to `<` via a second pass).
 *
 * Exported for unit testing of the entity-decode ordering invariant.
 */
export function stripHtml(s: string): string {
  return (
    s
      // `[^<>]` (not `[^>]`) keeps this linear: an unclosed `<<<<…` can't make
      // one match scan across later `<`s, avoiding O(n²) backtracking (ReDoS) on
      // untrusted GPX input. Well-formed tags never contain `<`, so it's equivalent.
      .replace(/<[^<>]*>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * Classify an additional waypoint by `<sym>` (preferred) or by `<name>` prefix
 * (the GSAK/Groundspeak convention: PK = parking, RP = reference point,
 * ST = stages, TH = trailhead, FN = final, QA = question to answer).
 */
function classifyWaypoint(
  sym: string | null,
  name: string,
): WaypointType | null {
  const s = (sym ?? "").toLowerCase();
  if (s.includes("parking")) return "parking";
  if (s.includes("trailhead")) return "trailhead";
  if (s.includes("reference")) return "reference";
  if (
    s.includes("stages") ||
    s.includes("stage of") ||
    s.includes("virtual stage") ||
    s.includes("physical stage")
  )
    return "stages";
  if (s.includes("final")) return "final";
  if (s.includes("question")) return "question";

  const upper = name.toUpperCase();
  if (upper.startsWith("PK")) return "parking";
  if (upper.startsWith("TH")) return "trailhead";
  if (upper.startsWith("RP")) return "reference";
  if (upper.startsWith("ST")) return "stages";
  if (upper.startsWith("FN")) return "final";
  if (upper.startsWith("QA")) return "question";
  return null;
}

/**
 * Extract the parent cache code from a waypoint name.
 *
 * Groundspeak PQ companion files (`*-wpts.gpx`) name waypoints as
 * `<2-char prefix><cache-code-without-GC>` — e.g. `PA278XH` for parking,
 * `FL278XH` for the final, `018ZQ1F` for the first numbered stage. The first
 * two chars encode the waypoint type or sequence; the remaining 4–7 chars are
 * the cache code suffix.
 *
 * GSAK-style names instead embed the full `GCxxxxx` substring, e.g. `PK GC12345`.
 *
 * Returns the original name as a last resort so the upsert can still match if
 * a cache happens to share that exact code.
 */
function extractParentCode(name: string): string {
  const upper = name.toUpperCase();
  const gcMatch = upper.match(/GC[A-Z0-9]{1,7}/);
  if (gcMatch) return gcMatch[0];
  const prefixMatch = upper.match(/^[A-Z0-9]{2}([A-Z0-9]{4,7})$/);
  if (prefixMatch) return `GC${prefixMatch[1]}`;
  return name;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function textOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  // fast-xml-parser sometimes returns an object like { '#text': '...' } when attributes coexist with text.
  if (typeof v === "object" && "#text" in v) {
    const t = (v as { "#text": unknown })["#text"];
    return typeof t === "string" ? t : t == null ? null : String(t);
  }
  return null;
}
