// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useState, type FormEvent, type JSX } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  RouteProfile,
  RouteProfileSettings,
} from "@gctp/shared/route-profiles";
import { createRouteProfile, updateRouteProfile } from "../../lib/api.js";
import { AllSettingsSections } from "../settings/SettingsSections.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { SlideInPanel } from "../shell/SlideInPanel.js";
import { withTweaks, type QuickTweaks } from "./planner-settings.js";
import { canonical } from "./profile-mapping.js";
import {
  ROUTE_PROFILES_KEY,
  saveErrorMessage,
} from "./RouteProfilesSection.js";

/**
 * The planner's profile editor (ADR-0046 §3): every profile setting, edited
 * as a DRAFT — nothing applies until Save. Own profiles can be saved; system
 * presets only as a new profile; custom settings (no profile) can also be
 * used without saving.
 */
export function ProfilePanel({
  profile,
  initial,
  currentTweaks,
  onClose,
  onSaved,
  onUseUnsaved,
}: {
  /** The saved profile being edited, or null for custom settings. */
  profile: RouteProfile | null;
  /** What the editor starts from (the planner's copy of the settings). */
  initial: RouteProfileSettings;
  /** The planner's current quick-tweak values ("use as defaults"). */
  currentTweaks: Required<QuickTweaks>;
  onClose: () => void;
  onSaved: (saved: RouteProfile) => void;
  onUseUnsaved: (settings: RouteProfileSettings) => void;
}): JSX.Element {
  const online = useOnline();
  const qc = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const dirty = canonical(draft) !== canonical(initial);
  const own = profile !== null && profile.ownerId !== null;

  const done = async (saved: RouteProfile) => {
    await qc.invalidateQueries({ queryKey: ROUTE_PROFILES_KEY });
    onSaved(saved);
    onClose();
  };
  const update = useMutation({
    mutationFn: () =>
      updateRouteProfile(profile!.id, {
        name: profile!.name,
        description: profile!.description,
        settings: draft,
      }),
    onSuccess: done,
    onError: (e) => setError(saveErrorMessage(e)),
  });
  const create = useMutation({
    mutationFn: (n: string) =>
      createRouteProfile({ name: n, description: null, settings: draft }),
    onSuccess: done,
    onError: (e) => setError(saveErrorMessage(e)),
  });
  const pending = update.isPending || create.isPending;

  const requestClose = useCallback(() => {
    if (!dirty || window.confirm("Discard your changes to these settings?"))
      onClose();
  }, [dirty, onClose]);

  const submitName = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };

  const footer = naming ? (
    <form className="profile-panel__actions" onSubmit={submitName}>
      <input
        autoFocus
        placeholder="Name of the new profile"
        maxLength={80}
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="Name of the new profile"
      />
      <button
        type="submit"
        className="auth-submit"
        disabled={!online || pending || !name.trim()}
      >
        Save
      </button>
      <button
        type="button"
        className="link-button"
        onClick={() => setNaming(false)}
      >
        Back
      </button>
    </form>
  ) : (
    <div className="profile-panel__actions">
      {own && (
        <button
          type="button"
          className="auth-submit"
          disabled={!online || pending || !dirty}
          onClick={() => update.mutate()}
          title={online ? undefined : "Saving needs a connection."}
        >
          {update.isPending ? "Saving…" : `Save “${profile.name}”`}
        </button>
      )}
      <button
        type="button"
        className={own ? "link-button" : "auth-submit"}
        disabled={!online || pending}
        onClick={() => setNaming(true)}
      >
        Save as new profile…
      </button>
      {profile === null && (
        <button
          type="button"
          className="link-button"
          disabled={!dirty}
          onClick={() => (onUseUnsaved(draft), onClose())}
        >
          Use without saving
        </button>
      )}
      <button type="button" className="link-button" onClick={requestClose}>
        Cancel
      </button>
    </div>
  );

  return (
    <SlideInPanel
      title={profile ? `Profile: ${profile.name}` : "Custom settings"}
      onRequestClose={requestClose}
      footer={footer}
    >
      {profile && profile.ownerId === null && (
        <p className="muted">
          A built-in profile can't be changed — save your version as a new
          profile.
        </p>
      )}
      <p className="muted">
        Settings that stay the same for all your tours. What you change per tour
        (radius, distance, time, start point, Adventure Labs) is set in the
        planner; the values here are their defaults.
      </p>
      <button
        type="button"
        className="link-button"
        onClick={() => setDraft((d) => withTweaks(d, currentTweaks))}
      >
        Use the planner's current radius, distance, time, start and Adventure
        Labs as defaults
      </button>
      <div className="sidebar profile-panel__settings">
        <AllSettingsSections value={draft} onChange={setDraft} />
      </div>
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
    </SlideInPanel>
  );
}
