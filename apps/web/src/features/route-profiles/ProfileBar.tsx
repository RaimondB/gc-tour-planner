// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState, type JSX, type ReactNode } from "react";
import type { RouteProfile } from "@gctp/shared/route-profiles";
import type {
  PlannerSettingsState,
  QuickTweakKey,
  QuickTweaks,
  StartPreference,
} from "./planner-settings.js";
import { filterSummary } from "./profile-summary.js";

export type PlannerStep = "caches" | "clusters" | "tour";

const RADII = [1_000, 2_000, 5_000, 10_000, 20_000];
const STARTS: { value: StartPreference; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "parking-waypoint", label: "Cache parking" },
  { value: "osm-parking", label: "Car park" },
  { value: "osrm-nearest-road", label: "Nearest road" },
  { value: "user-supplied-point", label: "Pick on map" },
];
/** Which quick tweaks each step shows (one bar; never the same one twice). */
const STEP_TWEAKS: Record<PlannerStep, QuickTweakKey[]> = {
  caches: ["radiusM", "adventuresInclude"],
  clusters: ["distanceBudgetMeters", "durationMinutes", "adventuresInclude"],
  tour: [
    "distanceBudgetMeters",
    "durationMinutes",
    "startPreference",
    "adventuresInclude",
  ],
};
const LABEL: Record<QuickTweakKey, string> = {
  radiusM: "Radius",
  distanceBudgetMeters: "Distance",
  durationMinutes: "Time",
  startPreference: "Start",
  adventuresInclude: "Adventure Labs",
};

export const km = (m: number) =>
  `${Number.isInteger(m / 1000) ? m / 1000 : (m / 1000).toFixed(1)} km`;
export function hours(min: number | null): string {
  if (min === null) return "No limit";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m}`;
}
function describe(
  key: QuickTweakKey,
  v: Required<QuickTweaks>[QuickTweakKey],
): string {
  switch (key) {
    case "radiusM":
    case "distanceBudgetMeters":
      return km(v as number);
    case "durationMinutes":
      return hours(v as number | null);
    case "startPreference":
      return STARTS.find((s) => s.value === v)?.label ?? String(v);
    case "adventuresInclude":
      return v ? "included" : "left out";
  }
}

/**
 * The planner's profile bar (ADR-0046 §2): the active profile, the quick
 * tweaks for this tour as tap controls (no sliders — nothing changes while
 * scrolling), Reset to profile + Undo, and the profile's active filters in one
 * line so none can hide.
 */
export function ProfileBar({
  step,
  profiles,
  state,
  tweaks,
  savedProfile,
  onChoose,
  onTweak,
  onReset,
  onEditProfile,
}: {
  step: PlannerStep;
  profiles: RouteProfile[] | undefined;
  state: PlannerSettingsState;
  tweaks: { values: Required<QuickTweaks>; changed: QuickTweakKey[] };
  savedProfile: RouteProfile | undefined;
  onChoose: (p: RouteProfile | null) => void;
  onTweak: <K extends QuickTweakKey>(
    key: K,
    value: Required<QuickTweaks>[K],
  ) => void;
  onReset: () => void;
  onEditProfile: () => void;
}): JSX.Element {
  const [menu, setMenu] = useState(false);
  const [undo, setUndo] = useState<{
    key: QuickTweakKey;
    prev: unknown;
    text: string;
  } | null>(null);
  const undoTimer = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  useEffect(
    () => () => {
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
    },
    [],
  );

  const v = tweaks.values;
  const changed = new Set(tweaks.changed);
  const set = <K extends QuickTweakKey>(
    key: K,
    value: Required<QuickTweaks>[K],
  ) => {
    if (value === v[key]) return;
    onTweak(key, value);
    setUndo({
      key,
      prev: v[key],
      text: `${LABEL[key]}: ${describe(key, value)}`,
    });
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setUndo(null), 5_000);
  };
  const name =
    savedProfile?.name ?? (state.profileId ? "Profile" : "Custom settings");
  const filters = filterSummary(state.profile);
  const shown = STEP_TWEAKS[step];

  const row = (key: QuickTweakKey, control: ReactNode) => (
    <div
      className={`profile-bar__tweak${changed.has(key) ? " profile-bar__tweak--changed" : ""}`}
      key={key}
    >
      <span className="profile-bar__label">
        {LABEL[key]}
        {changed.has(key) && (
          <span
            className="profile-bar__dot"
            title="Changed from the profile"
            aria-label="changed"
          />
        )}
      </span>
      {control}
    </div>
  );

  return (
    <section className="profile-bar" aria-label="Profile and tour settings">
      <div className="profile-bar__head">
        <div className="profile-bar__picker" ref={menuRef}>
          <button
            type="button"
            className="profile-bar__chip"
            aria-haspopup="listbox"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
          >
            {name} <span aria-hidden="true">▾</span>
          </button>
          {menu && (
            <ul
              className="profile-bar__menu"
              role="listbox"
              aria-label="Route profiles"
            >
              {(profiles ?? []).map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={p.id === state.profileId}
                    onClick={() => {
                      setMenu(false);
                      onChoose(p);
                    }}
                  >
                    {p.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button type="button" className="link-button" onClick={onEditProfile}>
          ✎ Edit profile
        </button>
        {changed.size > 0 && (
          <button
            type="button"
            className="link-button profile-bar__reset"
            onClick={onReset}
          >
            Reset to profile
          </button>
        )}
      </div>

      {state.unsaved && savedProfile && (
        <p className="profile-bar__notice" role="status">
          Your earlier settings differ from “{savedProfile.name}”.{" "}
          <button type="button" className="link-button" onClick={onEditProfile}>
            Save them…
          </button>{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => onChoose(savedProfile)}
          >
            Use the profile
          </button>
        </p>
      )}

      <div className="profile-bar__tweaks">
        {shown.includes("radiusM") &&
          row(
            "radiusM",
            <div className="walk-chips" role="group" aria-label="Search radius">
              {[...new Set([...RADII, v.radiusM])]
                .sort((a, b) => a - b)
                .map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={`walk-chip${v.radiusM === r ? " walk-chip--on" : ""}`}
                    aria-pressed={v.radiusM === r}
                    onClick={() => set("radiusM", r)}
                  >
                    {km(r)}
                  </button>
                ))}
            </div>,
          )}
        {shown.includes("distanceBudgetMeters") &&
          row(
            "distanceBudgetMeters",
            <Stepper
              label="Distance"
              value={km(v.distanceBudgetMeters)}
              onMinus={
                v.distanceBudgetMeters > 1_000
                  ? () =>
                      set(
                        "distanceBudgetMeters",
                        Math.max(1_000, v.distanceBudgetMeters - 1_000),
                      )
                  : undefined
              }
              onPlus={
                v.distanceBudgetMeters < 25_000
                  ? () =>
                      set(
                        "distanceBudgetMeters",
                        Math.min(25_000, v.distanceBudgetMeters + 1_000),
                      )
                  : undefined
              }
            />,
          )}
        {shown.includes("durationMinutes") &&
          row(
            "durationMinutes",
            <div className="profile-bar__time">
              <Stepper
                label="Time"
                value={hours(v.durationMinutes)}
                onMinus={
                  v.durationMinutes !== null && v.durationMinutes > 15
                    ? () =>
                        set(
                          "durationMinutes",
                          Math.max(15, v.durationMinutes! - 15),
                        )
                    : undefined
                }
                onPlus={
                  v.durationMinutes !== null && v.durationMinutes < 720
                    ? () =>
                        set(
                          "durationMinutes",
                          Math.min(720, v.durationMinutes! + 15),
                        )
                    : undefined
                }
              />
              <button
                type="button"
                className={`walk-chip${v.durationMinutes === null ? " walk-chip--on" : ""}`}
                aria-pressed={v.durationMinutes === null}
                onClick={() =>
                  set(
                    "durationMinutes",
                    v.durationMinutes === null
                      ? (state.profile.budget.durationMinutes ?? 120)
                      : null,
                  )
                }
              >
                No limit
              </button>
            </div>,
          )}
        {shown.includes("startPreference") &&
          row(
            "startPreference",
            <div className="walk-chips" role="group" aria-label="Start point">
              {STARTS.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  className={`walk-chip${v.startPreference === s.value ? " walk-chip--on" : ""}`}
                  aria-pressed={v.startPreference === s.value}
                  onClick={() => set("startPreference", s.value)}
                >
                  {s.label}
                </button>
              ))}
            </div>,
          )}
        {shown.includes("adventuresInclude") &&
          row(
            "adventuresInclude",
            <button
              type="button"
              role="switch"
              aria-checked={v.adventuresInclude}
              className={`profile-bar__switch${v.adventuresInclude ? " profile-bar__switch--on" : ""}`}
              onClick={() => set("adventuresInclude", !v.adventuresInclude)}
            >
              {v.adventuresInclude ? "Included" : "Left out"}
            </button>,
          )}
      </div>

      <button
        type="button"
        className="profile-bar__filters"
        onClick={onEditProfile}
        title="Change in the profile"
      >
        {filters.length > 0 ? (
          <>Filters: {filters.join(" · ")}</>
        ) : (
          <>No cache filters</>
        )}{" "}
        <span aria-hidden="true">✎</span>
      </button>

      {undo && (
        <div className="profile-bar__toast" role="status">
          {undo.text}
          <button
            type="button"
            onClick={() => {
              onTweak(undo.key, undo.prev as never);
              setUndo(null);
            }}
          >
            Undo
          </button>
        </div>
      )}
    </section>
  );
}

function Stepper({
  label,
  value,
  onMinus,
  onPlus,
}: {
  label: string;
  value: string;
  onMinus?: () => void;
  onPlus?: () => void;
}): JSX.Element {
  return (
    <div className="profile-bar__stepper" role="group" aria-label={label}>
      <button
        type="button"
        aria-label={`Less ${label.toLowerCase()}`}
        disabled={!onMinus}
        onClick={onMinus}
      >
        −
      </button>
      <output aria-live="polite">{value}</output>
      <button
        type="button"
        aria-label={`More ${label.toLowerCase()}`}
        disabled={!onPlus}
        onClick={onPlus}
      >
        +
      </button>
    </div>
  );
}
