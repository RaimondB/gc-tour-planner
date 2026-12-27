// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import type { ClusterCandidate, PlanResult } from "@gctp/shared/tours";
import { discoverClusters, planLoop } from "../../lib/api.js";
import { subscribeCurrentAccount } from "../../lib/account-storage.js";
import { useAccountState } from "../../lib/persistent-state.js";
import type { JourneyStep } from "../shell/journey.js";
import { useTourSession } from "../tours/TourSessionProvider.js";
import type { DiscoverRequest, PlanRequest } from "./plan-request.js";
import {
  NOTHING_PLANNED,
  planningStep,
  type FoundClusters,
  type PlanningStep,
  type SaveTarget,
} from "./planning-session.js";

/**
 * What the map already did for the things on it, so that it isn't done again
 * when the user comes back: a circle they made smaller doesn't grow back.
 */
interface Handled {
  /** Covered with the search circle. */
  coveredCluster: ClusterCandidate | null;
  coveredPlan: PlanResult | null;
  coveredTour: string | null;
  /** Framed by the camera. */
  framedPlan: PlanResult | null;
}
const NOTHING_HANDLED: Handled = {
  coveredCluster: null,
  coveredPlan: null,
  coveredTour: null,
  framedPlan: null,
};

type Saving = "saving" | "preview" | null;

/** "gone": the saved tour to change no longer exists, so a retry can't help. */
interface FailedSave {
  plan: PlanResult;
  reason: "gone" | "other";
}

interface PlanningSessionValue extends FoundClusters {
  activeStep: JourneyStep;
  setActiveStep: (step: JourneyStep) => void;

  discover: (request: DiscoverRequest) => Promise<void>;
  searching: boolean;
  searchError: Error | null;
  pickCluster: (id: string) => void;
  focusCluster: (id: string | null) => void;
  growCluster: (id: string, cacheIds: number[]) => void;
  selectCaches: (ids: ReadonlySet<number>) => void;
  /** The user moved the search circle: leaves an opened tour. */
  searchAreaChanged: () => void;
  /** The circle moved by itself: the keys of the search before and after. */
  searchAreaCovered: (from: string, to: string) => void;

  /** The unsaved plan; null while a saved tour is open or being opened. */
  unsavedPlan: PlanResult | null;
  plannedKey: string | null;
  pickedStart: [number, number] | null;
  pickStart: (point: [number, number] | null) => void;
  /** The saved tour that "Save changes" overwrites. */
  editingTour: SaveTarget | null;
  plan: (request: PlanRequest) => Promise<void>;
  planning: boolean;
  /** Why the last plan failed, while the same tour, or none, is on screen. */
  planError: Error | null;

  /** How far saving is; it goes on when the user leaves the map. */
  saving: Saving;
  setSaving: (saving: Saving) => void;
  /** Why the tour on screen couldn't be saved; null when nothing failed. */
  saveFailed: FailedSave["reason"] | null;
  /** The plan that couldn't be saved; null at a new try. */
  setFailedSave: (failed: FailedSave | null) => void;
  /** `plan` was saved as the new tour `id`, which is now the opened one. */
  savedAsNew: (plan: PlanResult, id: string) => void;

  openTour: (id: string) => void;
  /** Goes up with every `openTour`, also of the tour that is open already. */
  timesOpened: number;
  /** A saved tour was asked for and isn't there yet. */
  opening: boolean;
  openError: string | null;
  dismissOpenError: () => void;
  tourRenamed: (id: string, name: string) => void;
  tourDeleted: (id: string) => void;

  /** Forget the found clusters and the unsaved tour. */
  clear: () => void;
  /** True the first time it is asked about this value; see `Handled`. */
  firstTime: <K extends keyof Handled>(what: K, value: Handled[K]) => boolean;
}

const PlanningSessionContext = createContext<PlanningSessionValue | null>(null);

/**
 * The found clusters and the unsaved tour, kept while the user visits another
 * page (FR-T22). Lives above the router and inside `TourSessionProvider`, which
 * owns the *saved* tour that is open. Of those two tours one is shown: an
 * opened tour hides the unsaved one, and replaces it once it has loaded.
 *
 * In memory only, for the signed-in account: a reload starts without it, and so
 * does every change of account. The searches and plans run here too, so they
 * finish when the map is gone. The rules are in `planning-session.ts`.
 */
export function PlanningSessionProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const {
    openTourId,
    detail,
    error: tourError,
    openTour: openSaved,
    closeTour,
    tourRenamed: renameSaved,
    tourDeleted: forgetSaved,
  } = useTourSession();
  const [activeStep, setActiveStep] = useAccountState<JourneyStep>(
    "ui:active-step",
    "caches",
  );

  const [state, setState] = useState(NOTHING_PLANNED);
  /** The state after the latest step, for answers that arrive between renders. */
  const latest = useRef(state);
  const step = useCallback((next: PlanningStep) => {
    latest.current = planningStep(latest.current, next);
    setState(latest.current);
  }, []);
  const lastRequest = useRef(0);

  const handled = useRef<Handled>({ ...NOTHING_HANDLED });
  const firstTime = useCallback(
    <K extends keyof Handled>(what: K, value: Handled[K]) => {
      if (handled.current[what] === value) return false;
      handled.current[what] = value;
      return true;
    },
    [],
  );
  const [saving, setSaving] = useState<Saving>(null);
  const [failedOpen, setFailedOpen] = useState<string | null>(null);
  const [failedSave, setFailedSave] = useState<FailedSave | null>(null);
  const [timesOpened, setTimesOpened] = useState(0);

  // Everything here belongs to the account and ends with it, in the same reset
  // as its other data (`workAs` in AuthProvider).
  useEffect(
    () =>
      subscribeCurrentAccount(() => {
        step({ type: "reset" });
        handled.current = { ...NOTHING_HANDLED };
        setSaving(null);
        setFailedOpen(null);
        setFailedSave(null);
      }),
    [step],
  );

  const { found, unsaved } = state;
  const opening = openTourId !== null && !detail && !tourError;
  const unsavedPlan = openTourId === null ? unsaved.plan : null;
  const editingTour = useMemo<SaveTarget | null>(
    () => (detail ? { id: detail.id, name: detail.name } : unsaved.editingTour),
    [detail, unsaved.editingTour],
  );
  const planOnScreen = detail?.plan ?? unsavedPlan;
  const shownPlan = useRef(planOnScreen);
  shownPlan.current = planOnScreen;

  // ── Search ─────────────────────────────────────────────────────────────
  const discover = useCallback(
    async ({ input, key }: DiscoverRequest) => {
      const request = ++lastRequest.current;
      setActiveStep("clusters");
      step({ type: "searchStarted", request, key });
      try {
        const res = await discoverClusters(input);
        const waiting = latest.current.searching;
        if (waiting?.request !== request) return;
        step({
          type: "clustersFound",
          request,
          clusters: res.candidates,
          diagnostics: res.diagnostics,
        });
        // A new search leaves the opened tour, unless that was opened since.
        if (!waiting.tourIsNewer) closeTour();
      } catch (err) {
        step({ type: "searchFailed", request, error: err as Error });
      }
    },
    [step, closeTour, setActiveStep],
  );

  // ── Plan ───────────────────────────────────────────────────────────────
  const plan = useCallback(
    async ({ clusterId, input, key }: PlanRequest) => {
      const request = ++lastRequest.current;
      // The latest wish counts: not the tour that is still loading.
      if (openTourId !== null && !detail) closeTour();
      step({
        type: "planStarted",
        request,
        key,
        clusterId,
        target: editingTour,
      });
      try {
        const res = await planLoop(input);
        if (latest.current.planning?.request !== request) return;
        step({ type: "planReady", request, plan: res });
        closeTour();
        setFailedOpen(null);
        setActiveStep("tour");
      } catch (err) {
        step({
          type: "planFailed",
          request,
          error: err as Error,
          shown: shownPlan.current,
        });
      }
    },
    [step, openTourId, detail, editingTour, closeTour, setActiveStep],
  );

  // ── Saved tours ────────────────────────────────────────────────────────
  const loadedId = detail?.id ?? null;
  const showOpened = useCallback(() => {
    step({ type: "tourOpened" });
    setFailedSave(null);
    setActiveStep("tour");
  }, [step, setActiveStep]);

  const openTour = useCallback(
    (id: string) => {
      setFailedOpen(null);
      if (id !== openTourId) handled.current.coveredTour = null;
      handled.current.framedPlan = null;
      setTimesOpened((n) => n + 1);
      step({ type: "tourOpening" });
      openSaved(id);
      if (id === loadedId) showOpened();
    },
    [step, openSaved, openTourId, loadedId, showOpened],
  );
  // Only now is the unsaved plan given up: a tour that can't be opened doesn't
  // cost it.
  useEffect(() => {
    if (loadedId !== null) showOpened();
  }, [loadedId, showOpened]);
  useEffect(() => {
    if (tourError === null || latest.current.unsaved.plan === null) return;
    setFailedOpen(tourError);
    closeTour();
  }, [tourError, closeTour]);
  const dismissOpenError = useCallback(() => {
    if (tourError !== null) closeTour();
    setFailedOpen(null);
  }, [tourError, closeTour]);

  const savedAsNew = useCallback(
    (saved: PlanResult, id: string) => {
      // Something else is on screen by now: that stays.
      if (shownPlan.current !== saved) return;
      openTour(id);
      handled.current.coveredTour = id;
    },
    [openTour],
  );
  const tourRenamed = useCallback(
    (id: string, name: string) => {
      step({ type: "tourRenamed", id, name });
      renameSaved(id, name);
    },
    [step, renameSaved],
  );
  const tourDeleted = useCallback(
    (id: string) => {
      step({ type: "tourDeleted", id });
      forgetSaved(id);
    },
    [step, forgetSaved],
  );
  const searchAreaChanged = useCallback(() => {
    closeTour();
    step({ type: "searchAreaChanged" });
  }, [step, closeTour]);

  /** The steps that are nothing more than that; they never change identity. */
  const plainSteps = useMemo(
    () => ({
      pickCluster: (id: string) => step({ type: "clusterPicked", id }),
      focusCluster: (id: string | null) => step({ type: "clusterFocused", id }),
      growCluster: (id: string, cacheIds: number[]) =>
        step({ type: "clusterGrown", id, cacheIds }),
      selectCaches: (ids: ReadonlySet<number>) =>
        step({ type: "cachesSelected", ids }),
      searchAreaCovered: (from: string, to: string) =>
        step({ type: "searchAreaCovered", from, to }),
      pickStart: (point: [number, number] | null) =>
        step({ type: "startPicked", point }),
      clear: () => step({ type: "cleared" }),
    }),
    [step],
  );

  const value = useMemo<PlanningSessionValue>(
    () => ({
      ...found,
      ...plainSteps,
      activeStep,
      setActiveStep,
      discover,
      searching: state.searching !== null,
      searchError: state.searchError,
      searchAreaChanged,
      unsavedPlan,
      plannedKey: unsaved.plannedKey,
      pickedStart: unsaved.pickedStart,
      editingTour,
      plan,
      planning: state.planning !== null,
      planError:
        state.failedPlan !== null && state.failedPlan.shown === planOnScreen
          ? state.failedPlan.error
          : null,
      saving,
      setSaving,
      saveFailed:
        failedSave !== null && failedSave.plan === planOnScreen
          ? failedSave.reason
          : null,
      setFailedSave,
      savedAsNew,
      openTour,
      timesOpened,
      opening,
      openError: tourError ?? failedOpen,
      dismissOpenError,
      tourRenamed,
      tourDeleted,
      firstTime,
    }),
    [
      found,
      plainSteps,
      unsaved,
      state.searching,
      state.searchError,
      state.planning,
      state.failedPlan,
      activeStep,
      setActiveStep,
      discover,
      searchAreaChanged,
      unsavedPlan,
      editingTour,
      plan,
      saving,
      failedSave,
      planOnScreen,
      savedAsNew,
      openTour,
      timesOpened,
      opening,
      tourError,
      failedOpen,
      dismissOpenError,
      tourRenamed,
      tourDeleted,
      firstTime,
    ],
  );

  return (
    <PlanningSessionContext.Provider value={value}>
      {children}
    </PlanningSessionContext.Provider>
  );
}

export function usePlanningSession(): PlanningSessionValue {
  const ctx = useContext(PlanningSessionContext);
  if (!ctx) {
    throw new Error(
      "usePlanningSession must be used within a PlanningSessionProvider",
    );
  }
  return ctx;
}
