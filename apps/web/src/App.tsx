// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";
import type * as maplibregl from "maplibre-gl";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  MAX_LOOP_CACHES,
  deadTourCaches,
  tourDone,
  type ClusterCandidate,
  type ClusterDiagnostics,
  type PlanResult,
  type SavedTourDetail,
  type SavedTourSummary,
} from "@gctp/shared/tours";
import {
  augmentClusterLabs,
  discoverClusters,
  listCaches,
  listCachesByIds,
  planLoop,
  saveTour,
  saveTourPreview,
  tourPreviewUrl,
  updateTour,
} from "./lib/api.js";
import { planToGpxRoute, planToGpxTrack } from "./lib/gpx-export.js";
import {
  skippedBySavedTour,
  useSavedTourFootprints,
} from "./features/tours/saved-tour-footprints.js";
import { SkippedSavedToursNote } from "./features/tours/SkippedSavedToursNote.js";
import {
  TourCacheNotice,
  TourFindStatus,
} from "./features/tours/TourCacheNotice.js";
import { unavailableById } from "./features/tours/unavailable-caches.js";
import { useFoundSource } from "./features/auth/use-profile.js";
import type { ActivityDetail } from "@gctp/shared/activities";
import { ImportWalkDialog } from "./features/activities/ImportWalkDialog.js";
import { TourWalks } from "./features/activities/TourWalks.js";
import { useTourWalks } from "./features/activities/use-tour-walks.js";
import { WalkedTrackLayer } from "./features/map/WalkedTrackLayer.js";
import { DrawAreaLayer } from "./features/map/DrawAreaLayer.js";
import { DrawnAreaCard } from "./features/planning/DrawnAreaCard.js";
import {
  areaCandidate,
  ringSearchCircle,
  type Ring,
} from "./features/planning/drawn-area.js";
import { downloadGpx } from "./lib/gpx-download.js";
import { suggestTourName, tourFilename } from "./lib/tour-filename.js";
import { captureMapSnapshot } from "./lib/map-snapshot.js";
import { formatMinutes, walkingMinutes } from "./lib/duration.js";
import {
  useOnline,
  useRecheckConnectivity,
} from "./features/shell/ConnectivityProvider.js";
import { useTourSession } from "./features/tours/TourSessionProvider.js";
import {
  applyLegEdits,
  buildEditedPolyline,
  type LegPicks,
  planSignature,
  prunePlanEditKeys,
  useLocalStorageState,
} from "./lib/persistent-state.js";
import { narrowRange, type SearchParams } from "./lib/search-params.js";
import { coverCircle } from "./lib/cover-circle.js";
import { useDebouncedValue } from "./lib/use-debounced-value.js";
import type { ListCachesParams } from "./lib/api.js";
import { MapView } from "./features/map/MapView.js";
import { CurrentLocationLayer } from "./features/map/CurrentLocationLayer.js";
import { FollowTargetLayer } from "./features/map/FollowTargetLayer.js";
import { useLocation } from "./features/location/LocationProvider.js";
import { advanceFollow } from "./features/location/follow.js";
import {
  CachesLayer,
  type SelectedParking,
} from "./features/map/CachesLayer.js";
import { ClustersPreviewLayer } from "./features/map/ClustersPreviewLayer.js";
import { SavedToursLayer } from "./features/map/SavedToursLayer.js";
import { LanduseLayer } from "./features/map/LanduseLayer.js";
import { LegAlternativePreviewLayer } from "./features/map/LegAlternativePreviewLayer.js";
import {
  LegViaPointLayer,
  type ViaDragState,
} from "./features/map/LegViaPointLayer.js";
import { ZoomDebugBadge } from "./features/map/ZoomDebugBadge.js";
import { OsmParkingLayer } from "./features/map/OsmParkingLayer.js";
import { ParkingOwnerLinkLayer } from "./features/map/ParkingOwnerLinkLayer.js";
import { ParkingPreviewLayer } from "./features/map/ParkingPreviewLayer.js";
import { RadiusLayer } from "./features/map/RadiusLayer.js";
import { StartPointPickLayer } from "./features/map/StartPointPickLayer.js";
import { TourLayer } from "./features/map/TourLayer.js";
import { WalkingGraphLayer } from "./features/map/WalkingGraphLayer.js";
import { TestRouteLayer } from "./features/map/TestRouteLayer.js";
import type {
  TestRouteResponse,
  WalkingGraphResponse,
} from "@gctp/shared/tours";
import { FilterSidebar } from "./features/search/FilterSidebar.js";
import {
  ProfileBar,
  type PlannerStep,
} from "./features/route-profiles/ProfileBar.js";
import { ProfilePanel } from "./features/route-profiles/ProfilePanel.js";
import { usePlannerSettings } from "./features/route-profiles/use-planner-settings.js";
import { useWalk } from "./features/walk/WalkSessionProvider.js";
import {
  useGoHereNext,
  WalkBody,
  WalkPeek,
  WalkStartForm,
  type PickTarget,
} from "./features/walk/WalkPanel.js";
import { nextStopId } from "./features/walk/walk-session.js";
import { WalkLayer } from "./features/map/WalkLayer.js";
import { timeBudgetMinutes } from "@gctp/shared/route-profiles";
import {
  PlannerSidebar,
  PlanResultPanel,
  TourSettingsPanel,
  type PlanSettings,
} from "./features/planning/PlannerSidebar.js";
import { ClusterCarousel } from "./features/planning/ClusterCarousel.js";
import { replanCacheIds } from "./features/planning/replan-cache-ids.js";
import { missingPlanCacheIds } from "./features/planning/missing-plan-cache-ids.js";
import {
  haloRadiusMeters,
  mergeCachesById,
} from "./features/planning/halo-caches.js";
import { useImportBatch } from "./features/upload/use-import-batch.js";
import {
  YourCachesPanel,
  type YourCachesSection,
} from "./features/data/YourCachesPanel.js";
import { FreshnessNotice } from "./features/data/FreshnessNotice.js";
import { useAlSync } from "./features/data/use-al-sync.js";
import {
  cacheFreshness,
  cachesStale,
  circleAround,
  labsStale,
  CACHE_FRESH_DAYS,
} from "./features/data/freshness.js";
import {
  readMapOverlay,
  writeMapOverlay,
  type MapOverlay,
} from "./features/map/map-overlay-pref.js";
import { MapOverlayMenu } from "./features/map/MapOverlayMenu.js";
import {
  SavedToursMenu,
  type SavedToursChoice,
} from "./features/map/SavedToursMenu.js";
import {
  filterFootprints,
  readSavedToursFilter,
  writeSavedToursFilter,
  type SavedToursFilter,
} from "./features/map/saved-tours-filter.js";
import { DensityLayer, type DensityPool } from "./features/map/DensityLayer.js";
import { DensityLegend } from "./features/map/DensityLegend.js";
import { DataAgeLegend } from "./features/data/DataAgeLegend.js";
import { DataAgeLayer } from "./features/map/DataAgeLayer.js";
import { SharedImportDialog } from "./features/upload/SharedImportDialog.js";
import { PqReturnCard } from "./features/upload/PqReturnCard.js";
import {
  Crosshair,
  Download,
  LocateFixed,
  Menu,
  Navigation,
  Route,
  Save,
  Wrench,
  Footprints,
  Lasso,
  Database,
} from "lucide-react";
import { parkingNavTarget } from "./lib/maps.js";
import { fetchAdventureLabCoverage } from "./lib/api.js";
import { haversineMeters } from "@gctp/shared/geo";
import { analyticsEnabled } from "./lib/cloudflare-analytics.js";
import { Logo } from "./features/shell/Logo.js";
import { OfflineBadge, OfflineBanner } from "./features/shell/OfflineBadge.js";
import { JourneyRail } from "./features/shell/JourneyRail.js";
import { CommandPanel } from "./features/shell/CommandPanel.js";
import { AboutDialog } from "./features/shell/AboutDialog.js";
import { usePwaInstall } from "./features/shell/PwaInstallProvider.js";
import { AdminToolsPanel } from "./features/shell/AdminToolsPanel.js";
import { JOURNEY_LABELS, type JourneyStep } from "./features/shell/journey.js";
import { useAuth } from "./features/auth/AuthProvider.js";

/**
 * Stable key over just the settings (+ user-supplied start) that feed
 * `planLoop`. Used to detect when the Tour step's controls have drifted from
 * the settings the current `planResult` was built with, so we can surface a
 * "settings changed → Replan" affordance. `avgWalkingKmh` only counts while a
 * time budget is set (it then feeds the plan's time model); otherwise it's a
 * client-side display factor (tour stats recompute live, no replan needed).
 */
function planLoopSettingsKey(
  s: PlanSettings,
  pickedStart: readonly [number, number] | null,
): string {
  return JSON.stringify({
    distanceBudgetMeters: s.distanceBudgetMeters,
    timePerCacheMinutes: s.timePerCacheMinutes,
    alStageVisitMinutes: s.alStageVisitMinutes,
    completeAdventuresOnly: s.completeAdventuresOnly,
    adventureInterleave: s.adventureInterleave,
    toolBonusMinutes: s.toolBonusMinutes,
    startPreference: s.startPreference,
    maxLinkMeters: s.maxLinkMeters,
    fringeTrimMeters: s.fringeTrimMeters,
    osmParkingAccessFilter: [...s.osmParkingAccessFilter].sort(),
    osmParkingFeeFilter: s.osmParkingFeeFilter,
    visitMinutesByType: Object.entries(s.visitMinutesByType).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
    timeBudgetMinutes: planTimeBudget(s) ?? null,
    walkingKmh: planTimeBudget(s) === undefined ? null : s.avgWalkingKmh,
    // The start rides on the map-picked point now (not the search center), so
    // re-picking a start flags the plan stale.
    userStart: s.startPreference === "user-supplied-point" ? pickedStart : null,
  });
}

/** The plan's time budget: time available minus the buffer, or none. */
function planTimeBudget(s: PlanSettings): number | undefined {
  return timeBudgetMinutes({
    distanceBudgetMeters: s.distanceBudgetMeters,
    durationMinutes: s.durationMinutes,
    bufferMinutes: s.bufferMinutes,
  });
}

/**
 * Stable key over EVERY input to `discoverClusters` — the search params that
 * define the cluster pool plus the discovery-influencing plan settings. When
 * this drifts after clusters were discovered, the discovered clusters no longer
 * match the inputs → we mark them stale and prompt a re-discover (so a moved
 * circle, a tighter filter, or a changed clustering knob all surface the
 * "Re-discover" affordance).
 */
function discoverInputKey(p: SearchParams, s: PlanSettings): string {
  return JSON.stringify({
    // Search pool
    center: p.center,
    radiusM: p.radiusM,
    types: [...p.types].sort(),
    excludeFound: p.excludeFound,
    contexts: [...p.contexts].sort(),
    includeDisabled: p.includeDisabled,
    solvedMysteriesOnly: p.solvedMysteriesOnly,
    multiSubtype: p.multiSubtype,
    hideToolCaches: p.hideToolCaches,
    difficulty: narrowRange(p.difficulty),
    terrain: narrowRange(p.terrain),
    // Discovery settings (all feed discoverClusters)
    minClusterSize: s.minClusterSize,
    maxLinkMeters: s.maxLinkMeters,
    distanceBudgetMeters: s.distanceBudgetMeters,
    clusteringStrategy: s.clusteringStrategy,
    includeAdventuresInClustering: s.includeAdventuresInClustering,
    topNClusters: s.topNClusters,
    landuseWeight: s.landuseWeight,
    centerProximityWeight: s.centerProximityWeight,
    varietyWeight: s.varietyWeight,
    preferredTypes: [...s.preferredTypes].sort(),
    preferredTypeWeight: s.preferredTypeWeight,
    excludeSavedTourCaches: s.excludeSavedTourCaches,
    landuseProfileId: s.landuseProfileId ?? null,
    startPreference: s.startPreference,
    osmParkingAccessFilter: [...s.osmParkingAccessFilter].sort(),
    osmParkingFeeFilter: s.osmParkingFeeFilter,
  });
}

/** Shared tooltip for online-only controls disabled while offline. */
const OFFLINE_REASON = "Unavailable offline — reconnect to continue.";

/** How long a phone's bottom sheet gets to settle before a step change frames the map. */
const SHEET_SETTLE_MS = 150;

export default function App(): JSX.Element {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const onLogout = useCallback(async () => {
    await logout();
    // An explicit sign-out lands on the public welcome page, not the login form.
    void navigate({ to: "/welcome" });
  }, [logout, navigate]);
  // Planner settings = the chosen route profile + remembered quick tweaks
  // (ADR-0046); `params` / `planSettings` are derived from them.
  const plannerSettings = usePlannerSettings();
  const { params, planSettings, editSearch, setCenter, setCenterAndRadius } =
    plannerSettings;
  // Persisted map viewport — restored on first mount of MapView, refreshed
  // on every `moveend`. Decoupled from `params.center` so panning around to
  // browse parking doesn't churn the search.
  const [viewport, setViewport] = useLocalStorageState<{
    center: [number, number];
    zoom: number;
  } | null>("viewport", null);
  // One-time teaching hint for the reticle: shown in the Find step until the
  // user pans for the first time, then never again.
  const [reticleHintSeen, setReticleHintSeen] = useLocalStorageState<boolean>(
    "reticle-hint-seen",
    false,
  );
  const [clusters, setClusters] = useState<ClusterCandidate[] | null>(null);
  const [diagnostics, setDiagnostics] = useState<ClusterDiagnostics | null>(
    null,
  );
  const [chosenClusterId, setChosenClusterId] = useState<string | null>(null);
  const [focusedClusterId, setFocusedClusterId] = useState<string | null>(null);
  // "Already covered the search circle for this …" guards (coverSearchCircle),
  // so a cover runs once per opened tour / selected cluster — not on every
  // re-render. Reset to re-cover (e.g. after an AL pull-in grows the cluster).
  const coveredTourRef = useRef<string | null>(null);
  const coveredClusterRef = useRef<string | null>(null);
  // Discover-input key captured when clusters were discovered. Compared against
  // the live inputs to light up the "Re-discover" stale guard.
  const [discoveredInputKey, setDiscoveredInputKey] = useState<string | null>(
    null,
  );
  // `planLoopSettingsKey` snapshot captured at the start of the request that
  // produced the current `planResult`. Compared against the live settings to
  // light up the Tour step's "Replan" affordance when they drift.
  const pendingPlanKeyRef = useRef<string | null>(null);
  const [plannedKey, setPlannedKey] = useState<string | null>(null);
  /**
   * Most recently clicked parking spot — drives the yellow dotted line to
   * the cache that listed it.
   */
  const [selectedParking, setSelectedParking] =
    useState<SelectedParking | null>(null);
  // Ephemeral, online-only output of the live planning flow (discover → plan).
  // The OTHER source of a renderable plan — an opened *saved* tour — is owned by
  // `TourSessionProvider` (durable, offline). The two are reconciled into a
  // single `planResult` below.
  const [plannedResult, setPlannedResultRaw] = useState<PlanResult | null>(
    null,
  );
  /**
   * Authoritative connectivity (probes `/api/health`), decoupled from tile
   * rendering so cached tiles can't make it flap. When offline, an opened tour
   * with a snapshot shows the snapshot in place of the live map.
   */
  const online = useOnline();
  const recheckConnectivity = useRecheckConnectivity();
  /**
   * The opened saved tour — single source of truth (persisted id + IndexedDB +
   * React Query). Everything tour-related (`tourCaches`, the snapshot flag, the
   * open error) is derived here, not scattered through App state/effects.
   */
  const {
    openTourId,
    detail: openedDetail,
    planResult: openedPlan,
    tourCaches,
    openedTour,
    error: tourError,
    closeTour,
    markPreviewCaptured,
    openTour,
  } = useTourSession();
  // A freshly planned cluster wins over an opened tour (matches the old
  // clear-on-plan behaviour — now a derivation, not a side-effect).
  const planResult = plannedResult ?? openedPlan;
  const viewingOpenedTour = plannedResult === null && openedPlan !== null;
  // The opened tour's imported walks (ADR-0044): its Walks section, the walked
  // track on the map and the visit line in cache popups.
  const tourWalks = useTourWalks(openTourId, viewingOpenedTour && online);
  const shownWalks = viewingOpenedTour ? tourWalks.walks : NO_WALKS;
  const [walkImportFor, setWalkImportFor] = useState<{
    id: string;
    name: string;
  } | null>(null);

  // The saved tour the current plan belongs to (FR-P2.4), so "Save changes" can
  // overwrite it. Set when a tour is opened; preserved across a re-plan *of that
  // tour* (captured in `setPlannedResult` before the session closes); cleared
  // when a plan is made with no tour open (a genuinely fresh tour). Survives only
  // within the planner session — leaving the route (App unmount) resets it.
  const [editingTour, setEditingTour] = useState<{
    id: string;
    name: string;
  } | null>(null);
  useEffect(() => {
    if (openedDetail)
      setEditingTour({ id: openedDetail.id, name: openedDetail.name });
  }, [openedDetail]);
  /** The drawn area (lasso, ADR-0048), kept on this device until cleared. */
  const [drawnArea, setDrawnArea] = useLocalStorageState<Ring | null>(
    "drawn-area",
    null,
  );
  const [drawingArea, setDrawingArea] = useState(false);
  const stopDrawing = useCallback(() => setDrawingArea(false), []);
  const finishDrawing = useCallback(
    (ring: Ring) => {
      setDrawnArea(ring);
      setDrawingArea(false);
    },
    [setDrawnArea],
  );
  /** Manual cluster selection (shift-click markers) — drives the Cluster Lab. */
  const [selectedCacheIds, setSelectedCacheIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  /** Toggleable debug overlay — the actual OSRM walking edges the planner sees. */
  const [showWalkingGraph, setShowWalkingGraph] = useState(false);
  const [walkingGraphStats, setWalkingGraphStats] = useState<
    WalkingGraphResponse["stats"] | null
  >(null);
  /** Last OSRM /route probe result, rendered as a bright-green polyline. */
  const [testRoute, setTestRoute] = useState<TestRouteResponse | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  // ── Current location (opt-in GPS) ────────────────────────────────────
  const location = useLocation();
  // Ad-hoc walk (FR-T18): the session lives in WalkSessionProvider; App only
  // owns the start form's open state and the map-picked return point.
  const walk = useWalk();
  const { goHereNext } = useGoHereNext();
  const [walkSetup, setWalkSetup] = useState(false);
  // Which walk point a map tap sets while the start form is open.
  const [walkPickTarget, setWalkPickTarget] = useState<PickTarget>(null);
  const [walkPicked, setWalkPicked] = useState<{
    start: [number, number] | null;
    end: [number, number] | null;
  }>({ start: null, end: null });
  // The panel can show the planner while a walk keeps running.
  const [showWalk, setShowWalk] = useState(true);
  const walkMode = walkSetup || (walk.session !== null && showWalk);
  const walkId = walk.session?.id ?? null;
  useEffect(() => {
    // A walk just started (or resumed): close the form, show the walk.
    if (walkId) {
      setWalkSetup(false);
      setWalkPickTarget(null);
      setWalkPicked({ start: null, end: null });
      setShowWalk(true);
    }
  }, [walkId]);
  const walkNext = (() => {
    const s = walk.session;
    if (!s) return null;
    const id = nextStopId(s);
    if (id === null) return null;
    return (
      s.plan?.order.find((o) => o.cacheId === id)?.location ??
      s.knownStops[id]?.location ??
      null
    );
  })();
  const walkDone = useMemo(
    () =>
      (walk.session?.log ?? []).flatMap((l) => {
        const at = walk.session?.knownStops[l.cacheId]?.location;
        if (!at) return [];
        const mark =
          l.outcome === "found" ? "✓" : l.outcome === "dnf" ? "✕" : "–";
        return [{ location: at, mark }];
      }),
    [walk.session],
  );
  // After enabling from "off", fly to the first fix once it lands.
  const recenterOnFixRef = useRef(false);
  useEffect(() => {
    if (location.position && recenterOnFixRef.current) {
      recenterOnFixRef.current = false;
      mapRef.current?.flyTo({
        center: location.position,
        zoom: Math.max(14, mapRef.current.getZoom()),
        essential: true,
      });
    }
  }, [location.position]);
  const onLocateClick = useCallback(() => {
    if (location.position) {
      mapRef.current?.flyTo({
        center: location.position,
        zoom: Math.max(15, mapRef.current.getZoom()),
        essential: true,
      });
    } else {
      recenterOnFixRef.current = true;
      location.enable();
    }
  }, [location]);

  // Bottom obstruction (px) from the mobile command sheet — reported by
  // CommandPanel. Map-fit adds it as bottom padding so framed clusters/tours
  // land in the visible area above the sheet instead of behind it. 0 on desktop.
  const [mapBottomInset, setMapBottomInset] = useState(0);

  // ── Manual plan-edit state (FR-E2..E6) ──────────────────────────────
  const [editMode, setEditMode] = useLocalStorageState<boolean>(
    "edit-mode",
    false,
  );
  // ── Journey step (map-first overhaul) ────────────────────────────────
  // The mandatory flow: Find caches → Pick a cluster → Plan & export.
  // Persisted so a reload doesn't bounce the user back to step 1 mid-edit.
  const [activeStep, setActiveStep] = useLocalStorageState<JourneyStep>(
    "ui:active-step",
    "caches",
  );
  // Drawing belongs to Pick a cluster: leaving the step ends it.
  const [drawingStep, setDrawingStep] = useState(activeStep);
  if (drawingStep !== activeStep) {
    setDrawingStep(activeStep);
    if (drawingArea) setDrawingArea(false);
  }
  const [toolsOpen, setToolsOpen] = useState(false);
  // Mobile header overflow → collapse the nav actions into a hamburger menu.
  const [menuOpen, setMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  // PWA install (FR-W1): surfaced as a menu/header item, not an intrusive toast.
  const { canInstall, promptInstall } = usePwaInstall();
  const [selectedLegIndex, setSelectedLegIndex] = useState<number | null>(null);
  // Map-picked start point ([lng, lat]) for startPreference="user-supplied-point".
  // Set by clicking the map; replaces the old "use search center" auto-fill.
  const [pickedStart, setPickedStart] = useState<[number, number] | null>(null);
  // "Pick a point on the map" is selected but the user hasn't clicked yet —
  // block planning (the API requires userSuppliedStart for this mode).
  const needsPickedStart =
    planSettings.startPreference === "user-supplied-point" && !pickedStart;
  const [previewAlternativeIndex, setPreviewAlternativeIndex] = useState<
    number | null
  >(null);
  const [viaDrag, setViaDrag] = useState<ViaDragState | null>(null);
  const currentPlanSignature = planResult ? planSignature(planResult) : null;
  const [legPicks, setLegPicks] = useLocalStorageState<LegPicks>(
    currentPlanSignature
      ? `plan-edits:${currentPlanSignature}`
      : "plan-edits:none",
    {},
  );
  useEffect(() => {
    if (currentPlanSignature) prunePlanEditKeys(currentPlanSignature);
  }, [currentPlanSignature]);

  const isAdmin = user?.isAdmin === true;

  // A fresh plan jumps the user into the Tour step so the result is in view.
  // Setting a planned result supersedes any opened tour (see `planResult`
  // derivation), so also drop the opened-tour session here.
  const setPlannedResult = useCallback(
    (next: PlanResult | null) => {
      setPlannedResultRaw(next);
      if (next) {
        setActiveStep("tour");
        // If a saved tour was open, this re-plan is an *edit of that tour* —
        // keep it as the "Save changes" target. A plan with no tour open is a
        // brand-new tour, so clear any stale editing target.
        setEditingTour(
          openedDetail
            ? { id: openedDetail.id, name: openedDetail.name }
            : null,
        );
        closeTour();
      }
      setSelectedLegIndex(null);
      setPreviewAlternativeIndex(null);
      setViaDrag(null);
    },
    [setActiveStep, closeTour, openedDetail],
  );

  const startViaDrag = useCallback(
    (legIndex: number, position: [number, number]) => {
      const leg = planResult?.legs[legIndex];
      if (!leg) return;
      setViaDrag({
        legIndex,
        fromCacheId: leg.fromCacheId,
        toCacheId: leg.toCacheId,
        position,
        live: null,
        status: "loading",
      });
    },
    [planResult],
  );
  const cancelViaDrag = useCallback(() => setViaDrag(null), []);

  // ── Plan-loop mutation ───────────────────────────────────────────────
  // Plans an arbitrary id set, so the same path serves a discovered cluster and
  // a hand-built / edited selection. Manual sets use the synthetic id "manual".
  const planMutation = useMutation({
    mutationFn: async ({
      clusterId,
      cacheIds,
    }: {
      clusterId: string;
      cacheIds: readonly number[];
    }) => {
      setChosenClusterId(clusterId);
      pendingPlanKeyRef.current = planLoopSettingsKey(
        planSettings,
        pickedStart,
      );
      return planLoop({
        cacheIds: [...cacheIds],
        distanceBudgetMeters: planSettings.distanceBudgetMeters,
        timePerCacheMinutes: planSettings.timePerCacheMinutes,
        alStageVisitMinutes: planSettings.alStageVisitMinutes,
        completeAdventuresOnly: planSettings.completeAdventuresOnly,
        adventureInterleave: planSettings.adventureInterleave,
        toolBonusMinutes: planSettings.toolBonusMinutes,
        startPreference: planSettings.startPreference,
        maxLinkMeters: planSettings.maxLinkMeters,
        fringeTrimMeters: planSettings.fringeTrimMeters,
        ...(planSettings.startPreference === "user-supplied-point" &&
        pickedStart
          ? { userSuppliedStart: pickedStart }
          : {}),
        osmParkingAccessFilter: [...planSettings.osmParkingAccessFilter],
        osmParkingFeeFilter: planSettings.osmParkingFeeFilter,
        visitMinutesByType: { ...planSettings.visitMinutesByType },
        walkingKmh: planSettings.avgWalkingKmh,
        timeBudgetMinutes: planTimeBudget(planSettings),
      });
    },
    onSuccess: (res) => {
      setPlannedKey(pendingPlanKeyRef.current);
      // `setPlannedResult` supersedes any opened tour (closeTour) and jumps to
      // the Tour step — see its definition.
      setPlannedResult(res);
    },
  });
  const planCluster = useCallback(
    (cluster: ClusterCandidate) => {
      if (!online) return;
      planMutation.mutate({
        clusterId: cluster.clusterId,
        cacheIds: cluster.cacheIds,
      });
    },
    [online, planMutation],
  );
  /** Plan the current hand-built / edited selection (FR — manual clusters). */
  const planSelection = useCallback(() => {
    if (!online || selectedCacheIds.size < 2) return;
    planMutation.mutate({
      clusterId: "manual",
      cacheIds: [...selectedCacheIds],
    });
  }, [online, planMutation, selectedCacheIds]);
  /** Seed the editable selection from a discovered cluster (leaves it untouched). */
  const editClusterSelection = useCallback(
    (cluster: ClusterCandidate) => {
      setSelectedCacheIds(new Set(cluster.cacheIds));
    },
    [setSelectedCacheIds],
  );

  // FR-I15: pull nearby Adventure Lab stages into the chosen cluster. The server
  // does a small Lab2Gpx fetch around the cluster + returns the expanded id set;
  // we splice it back into that candidate and refresh the caches query so the
  // new stages render on the map before the user plans.
  const augmentMutation = useMutation({
    mutationFn: async (cluster: ClusterCandidate) =>
      augmentClusterLabs({
        cacheIds: [...cluster.cacheIds],
        maxLinkMeters: planSettings.maxLinkMeters,
      }),
    onSuccess: (res, cluster) => {
      setClusters((prev) =>
        prev
          ? prev.map((c) =>
              c.clusterId === cluster.clusterId
                ? { ...c, cacheIds: res.cacheIds }
                : c,
            )
          : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["caches"] });
      // The cluster grew (pulled-in AL stages) → re-cover so the search circle
      // expands to include them once their coords load.
      coveredClusterRef.current = null;
    },
  });

  // ── Save tour (M6-γ FR-P1, M6 FR-P2.4) ───────────────────────────────
  // A single awaited sequence shared by create / overwrite / copy so the save
  // is deterministic: the tour is persisted, its preview captured + uploaded,
  // and the My Tours cache reconciled — all BEFORE we navigate. No fire-and-
  // forget preview race, and the list row + thumbnail are present on arrival.
  const [saving, setSaving] = useState<"saving" | "preview" | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!justSaved) return;
    const t = window.setTimeout(() => setJustSaved(false), 2500);
    return () => window.clearTimeout(t);
  }, [justSaved]);

  const summaryOf = (
    detail: SavedTourDetail,
    hasPreview: boolean,
  ): SavedTourSummary => ({
    id: detail.id,
    name: detail.name,
    totalMeters: detail.totalMeters,
    totalSeconds: detail.totalSeconds,
    cacheCount: detail.cacheCount,
    isShared: detail.isShared,
    hasPreview,
    startPoint: detail.startPoint,
    origin: detail.origin,
    walkCount: detail.walkCount,
    walkedDays: detail.walkedDays,
    lastWalkedAt: detail.lastWalkedAt,
    unavailableCaches: detail.unavailableCaches,
    foundCount: detail.foundCount,
    stillToFind: detail.stillToFind,
    createdAt: detail.createdAt,
  });

  const persistTour = useCallback(
    async (target: { id: string; name: string } | null, name: string) => {
      if (!planResult) return;
      // Bake the user's per-leg edits (alt/via picks) into what gets stored so a
      // reopened tour re-renders them (FR-P2.4 / FR-E2..E5).
      const plan = applyLegEdits(planResult, legPicks);
      setJustSaved(false);
      setSaving("saving");
      try {
        const detail = target
          ? await updateTour(target.id, { name, plan })
          : await saveTour({ name, plan });

        // Capture + upload the preview while the map is still mounted (FR-W4).
        // Best-effort: a failed/blocked capture must not fail the save.
        setSaving("preview");
        let hasPreview = detail.hasPreview;
        const map = mapRef.current;
        if (map) {
          const blob = await captureMapSnapshot(map).catch(() => null);
          if (blob) {
            try {
              await saveTourPreview(detail.id, blob);
              hasPreview = true;
            } catch {
              /* tour is saved; the preview is best-effort */
            }
          }
        }

        // Make My Tours deterministic: optimistically upsert the summary +
        // cache the detail, then await the reconcile so the list is correct the
        // instant the user lands on it (no missing-row flicker, no late thumb).
        const summary = summaryOf(detail, hasPreview);
        queryClient.setQueryData<SavedTourSummary[]>(["tours"], (old) => [
          summary,
          ...(old ?? []).filter((t) => t.id !== detail.id),
        ]);
        queryClient.setQueryData(["tour", detail.id], {
          ...detail,
          hasPreview,
        });
        await queryClient.invalidateQueries({ queryKey: ["tours"] });
        // Refresh the planner-map footprints layer with the new/edited loop.
        await queryClient.invalidateQueries({ queryKey: ["tour-footprints"] });
        if (target) {
          await queryClient.invalidateQueries({
            queryKey: ["tour", target.id],
          });
        }
        // The stored plan carries the baked edits, so the new signature's edit
        // keys are redundant — drop them so a reopen renders cleanly.
        prunePlanEditKeys(planSignature(plan));
      } finally {
        setSaving(null);
      }
    },
    [planResult, legPicks, queryClient],
  );

  // Save as a brand-new tour (POST) — first save, or an explicit copy.
  const onSaveNew = useCallback(async () => {
    if (!planResult || saving || !online) return;
    // Pre-fill an editable suggestion: "<name> (copy)" for a copy, else a
    // recognisable place·distance·caches default the user can accept or tweak.
    const suggested = editingTour
      ? `${editingTour.name} (copy)`
      : suggestTourName(planResult);
    const name = window.prompt("Name this tour", suggested)?.trim();
    if (!name) return;
    await persistTour(null, name);
    void navigate({ to: "/tours" });
  }, [planResult, saving, online, editingTour, persistTour, navigate]);

  // Overwrite the tour being edited (PUT), keeping its name. Stays on the tour
  // view with a transient "Saved ✓" — the user is mid-edit, not done browsing.
  const onSaveChanges = useCallback(async () => {
    if (!planResult || saving || !online || !editingTour) return;
    await persistTour(editingTour, editingTour.name);
    setJustSaved(true);
  }, [planResult, saving, online, editingTour, persistTour]);

  // ── Opened saved tour (M6-γ, FR-P2.2 / FR-W3) ────────────────────────
  // Opening, resuming, switching and the offline-durable data all live in
  // `TourSessionProvider`; `MyToursPage` calls `openTour(id)`. Here we only
  // react to a tour becoming the active view: drop ephemeral planning context
  // and surface it on the Tour step. Single trigger, no refs/mount-guards.
  useEffect(() => {
    if (!openedPlan) return;
    setPlannedResultRaw(null);
    setChosenClusterId(null);
    setActiveStep("tour");
  }, [openTourId, openedPlan, setActiveStep]);

  // Backfill a missing offline snapshot for a freshly opened tour (saved before
  // FR-W4 or whose capture failed). Online only — offline has no fresh tiles.
  // Once per tour id; updates the session's cached `hasPreview`.
  const backfilledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!openedDetail || openedDetail.hasPreview || !online) return;
    if (backfilledRef.current === openedDetail.id) return;
    const map = mapRef.current;
    if (!map) return;
    const id = openedDetail.id;
    backfilledRef.current = id;
    void captureMapSnapshot(map, { awaitNextIdle: true }).then((blob) => {
      if (!blob) return;
      void saveTourPreview(id, blob)
        .then(() => {
          markPreviewCaptured(id);
          return queryClient.invalidateQueries({ queryKey: ["tours"] });
        })
        .catch(() => {});
    });
  }, [openedDetail, online, markPreviewCaptured, queryClient]);

  // A fresh search (center/radius change) is a new exploration → leave the
  // opened tour. Compared by VALUE against the last search seen, starting from
  // the one restored on mount, so a resumed tour survives the initial render —
  // and a re-run with the same circle (StrictMode's double effect, a new
  // centre array with the same numbers) doesn't close a tour just opened from
  // My Tours. A *programmatic* circle change (coverSearchCircle — framing the
  // opened tour / focused cluster) is NOT a new exploration, so it's ignored
  // via the ref flag.
  const programmaticSearchRef = useRef(false);
  const lastSearchRef = useRef<string | null>(null);
  useEffect(() => {
    const key = `${params.center.join(",")}|${params.radiusM}`;
    const last = lastSearchRef.current;
    lastSearchRef.current = key;
    if (last === null || last === key) return;
    if (programmaticSearchRef.current) {
      programmaticSearchRef.current = false;
      return;
    }
    closeTour();
  }, [params.center, params.radiusM, closeTour]);

  // Picking a cluster makes it the Tour context (and clears a stale result
  // from a previously-picked cluster) WITHOUT switching steps — the user
  // advances by pressing "Plan", which jumps to the Tour step on success.
  const pickCluster = useCallback(
    (cluster: ClusterCandidate) => {
      if (cluster.clusterId !== chosenClusterId) {
        setPlannedResultRaw(null);
        setPlannedKey(null);
      }
      setChosenClusterId(cluster.clusterId);
    },
    [chosenClusterId],
  );

  // ── Discover-clusters mutation ───────────────────────────────────────
  const discoverMutation = useMutation({
    mutationFn: async () => {
      return discoverClusters({
        center: params.center,
        radiusM: params.radiusM,
        minClusterSize: planSettings.minClusterSize,
        maxLinkMeters: planSettings.maxLinkMeters,
        distanceBudgetMeters: planSettings.distanceBudgetMeters,
        hardFilters: {
          types: params.types.length > 0 ? params.types : undefined,
          solvedMysteriesOnly: params.solvedMysteriesOnly || undefined,
          multiSubtype:
            params.multiSubtype !== "all" ? params.multiSubtype : undefined,
          hideToolCaches: params.hideToolCaches || undefined,
          contexts: params.contexts.length > 0 ? params.contexts : undefined,
          difficulty: narrowRange(params.difficulty),
          terrain: narrowRange(params.terrain),
        },
        softPreferences: {
          clusterDensityWeight: 1,
          loopCompactnessWeight: 1,
          landuseWeight: planSettings.landuseWeight,
          centerProximityWeight: planSettings.centerProximityWeight,
          varietyWeight: planSettings.varietyWeight,
          preferredTypes: [...planSettings.preferredTypes],
          preferredTypeWeight: planSettings.preferredTypeWeight,
          ...(planSettings.landuseProfileId
            ? { landuseProfileId: planSettings.landuseProfileId }
            : {}),
        },
        startPreference: planSettings.startPreference,
        clusteringStrategy: planSettings.clusteringStrategy,
        includeAdventuresInClustering:
          planSettings.includeAdventuresInClustering,
        excludeSavedTourCaches: planSettings.excludeSavedTourCaches,
        topNClusters: planSettings.topNClusters,
        // Cluster discovery (Pass 1) doesn't use the start point — it's a
        // Pass-2 parking concern — so we no longer send it here. The map-picked
        // start rides only on planLoop.
        osmParkingAccessFilter: [...planSettings.osmParkingAccessFilter],
        osmParkingFeeFilter: planSettings.osmParkingFeeFilter,
      });
    },
    onSuccess: (res) => {
      setClusters(res.candidates);
      setDiagnostics(res.diagnostics);
      setPlannedKey(null);
      // Discovering a new pool abandons any planned result and opened tour.
      setPlannedResultRaw(null);
      closeTour();
      setDiscoveredInputKey(discoverInputKey(params, planSettings));
      // Pre-pick the top candidate so the "Pick a cluster" peek shows the
      // carousel + an active "Plan cluster #1" button by default (no camera
      // move — framing happens when the user taps/swipes a card).
      const first = res.candidates[0]?.clusterId ?? null;
      setChosenClusterId(first);
      setFocusedClusterId(first);
    },
  });
  const onDiscover = useCallback(() => {
    if (!online) return;
    setActiveStep("clusters");
    discoverMutation.mutate();
  }, [online, discoverMutation, setActiveStep]);

  // Cache IDs feeding the parking-preview layer.
  const parkingPreviewCacheIds = useMemo<readonly number[]>(() => {
    if (planResult) return planResult.orderedCacheIds;
    if (focusedClusterId && clusters) {
      const focused = clusters.find((c) => c.clusterId === focusedClusterId);
      if (focused) return focused.cacheIds;
    }
    return [];
  }, [planResult, focusedClusterId, clusters]);

  // Per-cache drop reasons for the current plan, keyed by id — threaded into
  // the cache popup so a dropped cache shows "why" alongside its details.
  const droppedById = useMemo(
    () =>
      new Map((planResult?.droppedCaches ?? []).map((d) => [d.id, d] as const)),
    [planResult],
  );

  // Cache ids OWNED by the active tour (routed stops + dropped candidates).
  // CachesLayer hides their markers so TourLayer is the single authority for how
  // a routed/dropped cache renders (ADR-0035 — no double-draw or S{n}-over-order).
  const tourOwnedIds = useMemo<ReadonlySet<number>>(() => {
    if (!planResult) return new Set();
    return new Set<number>([
      ...planResult.orderedCacheIds,
      ...planResult.droppedCaches.map((d) => d.id),
    ]);
  }, [planResult]);

  // Canonical caches-query input (server-relevant params only).
  const cacheQueryInput = useMemo<ListCachesParams>(
    () => ({
      center: params.center,
      radiusM: params.radiusM,
      types: params.types.length > 0 ? params.types : undefined,
      excludeFound: params.excludeFound || undefined,
      contexts: params.contexts.length > 0 ? params.contexts : undefined,
      includeDisabled: params.includeDisabled || undefined,
      solvedMysteriesOnly: params.solvedMysteriesOnly || undefined,
      multiSubtype:
        params.multiSubtype !== "all" ? params.multiSubtype : undefined,
      hideToolCaches: params.hideToolCaches || undefined,
      difficulty: narrowRange(params.difficulty),
      terrain: narrowRange(params.terrain),
    }),
    [
      params.center,
      params.radiusM,
      params.types,
      params.excludeFound,
      params.contexts,
      params.includeDisabled,
      params.solvedMysteriesOnly,
      params.multiSubtype,
      params.hideToolCaches,
      params.difficulty,
      params.terrain,
    ],
  );
  const debouncedCacheInput = useDebouncedValue(cacheQueryInput, 350);

  const cachesQuery = useQuery({
    queryKey: ["caches", debouncedCacheInput],
    queryFn: ({ signal }) => listCaches(debouncedCacheInput, signal),
    // Don't poll a dead network offline; keep the last-fetched caches on screen.
    enabled: online,
    placeholderData: (prev) => prev,
  });

  // Boundary-halo caches. Discovery (ADR-0026, PLANNER_CLUSTER_GROW) builds its
  // pool out to `radiusM + distanceBudgetMeters/2` — see clustering/context.ts —
  // so an edge-straddling cluster can include members beyond the search circle.
  // The main `cachesQuery` is radius-bounded, so those members would have no
  // marker (the count says 10, the map draws 1). Fetch the grown radius once
  // clusters exist and union it in so the visible set is a superset of the
  // clustered set. `excludeFound: true` mirrors the discovery pool (members are
  // never found-by-me caches); when grow is off server-side the extra caches are
  // simply never cluster members and the preview ignores them.
  const haloCacheInput = useMemo<ListCachesParams>(
    () => ({
      ...debouncedCacheInput,
      radiusM: haloRadiusMeters(
        debouncedCacheInput.radiusM,
        planSettings.distanceBudgetMeters,
      ),
      excludeFound: true,
    }),
    [debouncedCacheInput, planSettings.distanceBudgetMeters],
  );
  const haloCachesQuery = useQuery({
    queryKey: ["caches", haloCacheInput],
    queryFn: ({ signal }) => listCaches(haloCacheInput, signal),
    enabled: clusters !== null && online,
    placeholderData: (prev) => prev,
  });

  // The drawn area's caches (ADR-0048): the same filters as the map, over the
  // circle that covers the area — it may lie outside the search circle — and
  // without found caches, like discovery.
  const areaCacheInput = useMemo<ListCachesParams | null>(() => {
    if (!drawnArea) return null;
    const { center, radiusM } = ringSearchCircle(drawnArea);
    return { ...debouncedCacheInput, center, radiusM, excludeFound: true };
  }, [drawnArea, debouncedCacheInput]);
  const areaCachesQuery = useQuery({
    queryKey: ["caches", areaCacheInput],
    queryFn: ({ signal }) => listCaches(areaCacheInput!, signal),
    enabled: areaCacheInput !== null && online,
    placeholderData: (prev) => prev,
  });

  const handleParamsChange = useCallback(
    (next: SearchParams, opts?: { fly?: boolean }) => {
      editSearch(next);
      if (opts?.fly && mapRef.current) {
        mapRef.current.flyTo({
          center: next.center,
          zoom: zoomForRadius(next.radiusM),
          essential: true,
        });
      }
    },
    [editSearch],
  );

  // The radius handle on the map sets the same quick tweak as the radius chips.
  const { setQuickTweak } = plannerSettings;
  const handleRadiusChange = useCallback(
    (r: number) => setQuickTweak("radiusM", r),
    [setQuickTweak],
  );

  // Profile bar (quick tweaks) + profile panel (everything else) — ADR-0046.
  const [profilePanelOpen, setProfilePanelOpen] = useState(false);
  const profileBar = (step: PlannerStep) => (
    <ProfileBar
      step={step}
      profiles={plannerSettings.profiles}
      state={plannerSettings.state}
      tweaks={plannerSettings.tweaks}
      savedProfile={plannerSettings.savedProfile}
      onChoose={plannerSettings.chooseProfile}
      onTweak={plannerSettings.setQuickTweak}
      onReset={plannerSettings.resetQuickTweaks}
      onEditProfile={() => setProfilePanelOpen(true)}
    />
  );

  const handlePickCenter = useCallback(
    (lngLat: [number, number]) => {
      setCenter(lngLat);
      // The user just panned the reticle — they've learned the model.
      setReticleHintSeen(true);
    },
    [setCenter, setReticleHintSeen],
  );

  // ── Map auto-fit helper ──────────────────────────────────────────────
  const fitToCoordinates = useCallback(
    (coords: ReadonlyArray<readonly [number, number]>) => {
      if (!mapRef.current || coords.length === 0) return;
      let minLng = coords[0]![0];
      let minLat = coords[0]![1];
      let maxLng = minLng;
      let maxLat = minLat;
      for (const [lng, lat] of coords) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
      mapRef.current.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        {
          // Extra bottom padding keeps the framed content clear of the mobile
          // bottom sheet (0 on desktop).
          padding: {
            top: 60,
            left: 40,
            right: 40,
            bottom: 60 + mapBottomInset,
          },
          duration: 600,
          maxZoom: 16,
        },
      );
    },
    [mapBottomInset],
  );

  // Frame each walk once — when it starts (first plan) or resumes after a
  // reload: the walker, the return point and the planned stops.
  const framedWalkRef = useRef<string | null>(null);
  useEffect(() => {
    const s = walk.session;
    if (!s) {
      framedWalkRef.current = null;
      return;
    }
    if (framedWalkRef.current === s.id || !s.plan) return;
    framedWalkRef.current = s.id;
    // Before the start is reached, frame the walk itself — not the trip there.
    fitToCoordinates([
      ...(location.position && !s.pendingStart ? [location.position] : []),
      ...(s.pendingStart ? [s.startPoint] : []),
      s.returnPoint,
      ...s.plan.order.map((o) => o.location),
    ]);
  }, [walk.session, location.position, fitToCoordinates]);

  // Grow / recenter the search circle so it always covers the active context (a
  // focused cluster, added AL stages, or an opened saved tour). The circle bounds
  // the caches query + the visible RadiusLayer, so without this those caches
  // wouldn't load and the circle wouldn't enclose them ("weird behavior").
  // Marks the change programmatic (don't close the tour) and re-stamps the
  // discovered-input key (don't flag the existing clusters stale).
  const coverSearchCircle = useCallback(
    (
      coords: ReadonlyArray<readonly [number, number]>,
      opts: { recenter: boolean },
    ) => {
      const next = coverCircle(
        coords,
        { center: params.center, radiusM: params.radiusM },
        opts,
      );
      if (!next) return; // already covered → no state churn
      programmaticSearchRef.current = true;
      setCenterAndRadius(next.center, next.radiusM);
      // Keep already-discovered clusters valid: this is an auto-frame, not a new
      // search, so re-stamp the key the stale guard compares against.
      setDiscoveredInputKey((prev) =>
        prev === null
          ? prev
          : discoverInputKey(
              { ...params, center: next.center, radiusM: next.radiusM },
              planSettings,
            ),
      );
      fitToCoordinates(coords);
    },
    [params, planSettings, setCenterAndRadius, fitToCoordinates],
  );

  // Union the radius-bounded set with the boundary halo so every cluster member
  // resolves to a marker / coordinate (camera-fit, preview, carousel, export,
  // GPX). Halo is only present once clusters are discovered; before that this is
  // just the base set.
  // Saved tours on the map (ADR-0047): badges follow the map switch and its
  // walked filter (FR-M16); the skipped note in Pick a cluster explains
  // discovery, so it doesn't. The filter is remembered on this device.
  const savedTours = useSavedTourFootprints();
  const foundSource = useFoundSource();
  const [savedToursFilter, setSavedToursFilterState] =
    useState<SavedToursFilter>(readSavedToursFilter);
  const savedTourCacheIds = useMemo(
    () =>
      planSettings.showSavedTours
        ? new Set(
            filterFootprints(savedTours.footprints, savedToursFilter).flatMap(
              (f) => f.cacheIds,
            ),
          )
        : undefined,
    [planSettings.showSavedTours, savedTours.footprints, savedToursFilter],
  );
  const savedToursCounts = useMemo(
    () => ({
      all: savedTours.footprints.length,
      done: savedTours.footprints.filter(tourDone).length,
    }),
    [savedTours.footprints],
  );
  const skippedSaved = useMemo(
    () =>
      planSettings.excludeSavedTourCaches
        ? skippedBySavedTour(
            (cachesQuery.data?.caches ?? []).map((c) => c.id),
            savedTours.footprints,
          )
        : { total: 0, tours: [] },
    [
      planSettings.excludeSavedTourCaches,
      cachesQuery.data,
      savedTours.footprints,
    ],
  );

  const areaCand = useMemo(
    () =>
      drawnArea
        ? areaCandidate(drawnArea, areaCachesQuery.data?.caches ?? [], {
            skipIds: planSettings.excludeSavedTourCaches
              ? new Set(savedTours.byCacheId.keys())
              : undefined,
            max: MAX_LOOP_CACHES,
          })
        : null,
    [
      drawnArea,
      areaCachesQuery.data,
      planSettings.excludeSavedTourCaches,
      savedTours.byCacheId,
    ],
  );
  /** Plan the drawn area's candidate (ADR-0048). */
  const areaIds = areaCand?.ids;
  const planArea = useCallback(() => {
    if (!online || !areaIds || areaIds.length < 2) return;
    planMutation.mutate({ clusterId: "area", cacheIds: areaIds });
  }, [online, areaIds, planMutation]);
  // ── Your caches: import + update, and the freshness of the planned area
  // (FR-I22, ADR-0049). "The area" is the search circle; in Pick a cluster
  // the drawn area or the chosen cluster when there is one.
  const [yourCaches, setYourCaches] = useState<YourCachesSection | null>(null);
  // Data-age overlay (FR-I22): remembered on this device.
  // Hexagon map overlay (ADR-0050): one at a time, remembered on this device.
  const [mapOverlay, setMapOverlayState] = useState<MapOverlay>(readMapOverlay);
  const setMapOverlay = useCallback((v: MapOverlay) => {
    setMapOverlayState(v);
    writeMapOverlay(v);
  }, []);
  const showDataAge = mapOverlay === "data-age";
  const setShowDataAge = useCallback(
    (on: boolean) => setMapOverlay(on ? "data-age" : "none"),
    [setMapOverlay],
  );
  // Density overlay pool = discovery's (FR-M17): the map's filters minus
  // landuse (only loaded around the search area), plus the AL and saved-tour
  // discovery settings. Found caches are always left out server-side.
  const densityPool = useMemo<DensityPool>(
    () => ({
      hardFilters: {
        types: params.types.length > 0 ? params.types : undefined,
        solvedMysteriesOnly: params.solvedMysteriesOnly || undefined,
        multiSubtype:
          params.multiSubtype !== "all" ? params.multiSubtype : undefined,
        hideToolCaches: params.hideToolCaches || undefined,
        difficulty: narrowRange(params.difficulty),
        terrain: narrowRange(params.terrain),
      },
      includeAdventuresInClustering: planSettings.includeAdventuresInClustering,
      excludeSavedTourCaches: planSettings.excludeSavedTourCaches,
    }),
    [
      params.types,
      params.solvedMysteriesOnly,
      params.multiSubtype,
      params.hideToolCaches,
      params.difficulty,
      params.terrain,
      planSettings.includeAdventuresInClustering,
      planSettings.excludeSavedTourCaches,
    ],
  );
  const importBatch = useImportBatch();
  const alSync = useAlSync();
  const freshArea = useMemo(() => {
    const search = {
      circle: { center: params.center, radiusM: params.radiusM },
      caches: cachesQuery.data?.caches ?? [],
      label: "here",
      panelLabel: "this search area",
    };
    if (activeStep !== "clusters") return search;
    if (drawnArea && areaCand) {
      const ids = new Set(areaCand.ids);
      return {
        circle: ringSearchCircle(drawnArea),
        caches: (areaCachesQuery.data?.caches ?? []).filter((c) =>
          ids.has(c.id),
        ),
        label: "in your area",
        panelLabel: "your drawn area",
      };
    }
    const chosen = clusters?.find((c) => c.clusterId === chosenClusterId);
    if (chosen) {
      const ids = new Set(chosen.cacheIds);
      const members = (cachesQuery.data?.caches ?? []).filter((c) =>
        ids.has(c.id),
      );
      const circle = circleAround(members.map((c) => c.location.coordinates));
      if (circle)
        return {
          circle,
          caches: members,
          label: "in this cluster",
          panelLabel: "this cluster",
        };
    }
    return search;
  }, [
    activeStep,
    params.center,
    params.radiusM,
    cachesQuery.data,
    drawnArea,
    areaCand,
    areaCachesQuery.data,
    clusters,
    chosenClusterId,
  ]);
  const cachesFreshness = useMemo(
    () => cacheFreshness(freshArea.caches, new Date()),
    [freshArea.caches],
  );
  const labsWanted =
    params.types.length === 0 || params.types.includes("Adventure Lab");
  const coverageKey = [
    Number(freshArea.circle.center[0].toFixed(3)),
    Number(freshArea.circle.center[1].toFixed(3)),
    Math.max(100, Math.round(freshArea.circle.radiusM / 100) * 100),
  ] as const;
  const coverageQuery = useQuery({
    queryKey: ["al-coverage", ...coverageKey],
    queryFn: ({ signal }) =>
      fetchAdventureLabCoverage(
        [coverageKey[0], coverageKey[1]],
        coverageKey[2],
        signal,
      ),
    enabled: online && !!user,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });
  const labsCoverage = labsWanted ? coverageQuery.data : null;
  const cacheDataStale = cachesStale(cachesFreshness);
  const labDataStale = labsStale(labsCoverage);
  const dataStale = cacheDataStale || labDataStale;
  /** Which part is out of date, for the header dot's label. */
  const staleWhat = cacheDataStale
    ? labDataStale
      ? "cache data and Adventure Labs out of date"
      : "cache data out of date"
    : labDataStale
      ? "Adventure Labs out of date"
      : null;
  const cachesStillOld =
    cacheDataStale && cachesFreshness
      ? `Cache data ${freshArea.label} is still old (${cachesFreshness.stale} of ${cachesFreshness.total} not updated in ${CACHE_FRESH_DAYS} days) — that takes a new Pocket Query import.`
      : null;
  const freshCircle = freshArea.circle;
  const { start: startAlSync } = alSync;
  const updateLabs = useCallback(
    () => startAlSync(freshCircle),
    [startAlSync, freshCircle],
  );
  const freshnessNotice = (
    <FreshnessNotice
      caches={cachesFreshness}
      labs={labsCoverage}
      areaLabel={freshArea.label}
      labSyncRunning={alSync.running}
      onUpdateCaches={() => setYourCaches("caches")}
      onUpdateLabs={updateLabs}
      onShowDataAge={showDataAge ? undefined : () => setShowDataAge(true)}
    />
  );

  const searchedCaches = useMemo(
    () =>
      mergeCachesById(
        mergeCachesById(cachesQuery.data?.caches, haloCachesQuery.data?.caches),
        tourCaches ?? undefined,
      ),
    [cachesQuery.data, haloCachesQuery.data, tourCaches],
  );
  // Every cache of the plan is drawn, even one the search doesn't return (out
  // of the circle or filtered out): those load by id.
  const missingPlanIds = useMemo(
    () =>
      missingPlanCacheIds(
        planResult,
        new Set((searchedCaches ?? []).map((c) => c.id)),
      ),
    [planResult, searchedCaches],
  );
  const planCachesQuery = useQuery({
    queryKey: ["caches", "by-ids", missingPlanIds],
    queryFn: ({ signal }) => listCachesByIds(missingPlanIds, signal),
    enabled: missingPlanIds.length > 0 && online,
  });
  const planCaches =
    missingPlanIds.length > 0 ? planCachesQuery.data?.caches : undefined;

  const extraMapCaches = useMemo(
    () =>
      mergeCachesById(
        mergeCachesById(tourCaches ?? undefined, planCaches),
        drawnArea ? areaCachesQuery.data?.caches : undefined,
      ),
    [tourCaches, planCaches, drawnArea, areaCachesQuery.data],
  );

  const caches = useMemo(
    () => mergeCachesById(searchedCaches, planCaches),
    [searchedCaches, planCaches],
  );

  // ── Follow mode: guide the user through the open tour's stops in order ───
  const [following, setFollowing] = useState(false);
  const [followVisited, setFollowVisited] = useState<ReadonlySet<number>>(
    new Set(),
  );
  // Reset when the open tour (or the plan) changes — fresh walk, fresh progress.
  useEffect(() => {
    setFollowVisited(new Set());
    setFollowing(false);
  }, [openTourId, currentPlanSignature]);

  // The ordered stops with their coordinates, from the plan + cache snapshots.
  const followStops = useMemo(() => {
    if (!planResult) return [];
    const byId = new Map((caches ?? []).map((c) => [c.id, c]));
    return planResult.orderedCacheIds
      .map((id) => byId.get(id))
      .filter((c): c is NonNullable<typeof c> => !!c)
      .map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        coord: c.location.coordinates as [number, number],
      }));
  }, [planResult, caches]);

  const follow = useMemo(() => {
    if (!following || !location.position || followStops.length === 0) {
      return null;
    }
    return advanceFollow(
      followStops.map((s) => s.coord),
      location.position,
      followVisited,
    );
  }, [following, location.position, followStops, followVisited]);

  // Persist auto-advance (arrived stops marked visited). advanceFollow is
  // idempotent, so this settles after one pass and never loops.
  useEffect(() => {
    if (follow && follow.visited.size !== followVisited.size) {
      setFollowVisited(follow.visited);
    }
  }, [follow, followVisited]);

  const followTarget =
    follow && follow.targetIndex >= 0 ? followStops[follow.targetIndex] : null;
  const followDistanceM =
    followTarget && location.position
      ? haversineMeters(location.position, followTarget.coord)
      : null;

  // Cover the opened saved tour with the search circle (recenter): its caches
  // load and the circle frames it, instead of the circle staying at the old
  // search area (the "weird behavior" on open). Once per opened tour;
  // coverSearchCircle marks it programmatic so the tour isn't auto-closed.
  useEffect(() => {
    if (!openedPlan || !openTourId) {
      coveredTourRef.current = null;
      return;
    }
    if (coveredTourRef.current === openTourId) return;
    coveredTourRef.current = openTourId;
    coverSearchCircle(
      openedPlan.polyline.coordinates as ReadonlyArray<[number, number]>,
      { recenter: true },
    );
  }, [openTourId, openedPlan, coverSearchCircle]);

  // Grow the search circle to cover a new plan's route: the planner can route
  // caches beyond it (a replanned tour's skipped caches, Adventure Lab stages
  // added to complete an adventure). Grow-only, once per plan.
  const coveredPlanRef = useRef<PlanResult | null>(null);
  useEffect(() => {
    if (!plannedResult || coveredPlanRef.current === plannedResult) return;
    coveredPlanRef.current = plannedResult;
    coverSearchCircle(
      plannedResult.polyline.coordinates as ReadonlyArray<[number, number]>,
      { recenter: false },
    );
  }, [plannedResult, coverSearchCircle]);

  // Grow the search circle to cover the SELECTED cluster (incl. AL stages pulled
  // in via "Add Adventure Labs") so edge members beyond the original
  // radius load and the circle encloses them. Keyed on the chosen cluster — NOT
  // hover (focusedClusterId also changes on hover). Waits for the members'
  // coords (halo query) before acting.
  useEffect(() => {
    if (!chosenClusterId || !clusters || !caches) return;
    if (coveredClusterRef.current === chosenClusterId) return;
    const target = clusters.find((c) => c.clusterId === chosenClusterId);
    if (!target) return;
    const byId = new Map(caches.map((c) => [c.id, c]));
    const coords: [number, number][] = [];
    for (const id of target.cacheIds) {
      const c = byId.get(id);
      if (c) coords.push(c.location.coordinates as [number, number]);
    }
    if (coords.length === 0) return; // members not loaded yet — retry on update
    coveredClusterRef.current = chosenClusterId;
    coverSearchCircle(coords, { recenter: false });
  }, [chosenClusterId, clusters, caches, coverSearchCircle]);

  // Explicit "frame this cluster" — the ONLY place a cluster tap moves the
  // camera. Sets emphasis + picks it as the Tour context. Hover does NOT
  // call this (it only sets `focusedClusterId` for styling).
  const frameCluster = useCallback(
    (cluster: ClusterCandidate) => {
      setFocusedClusterId(cluster.clusterId);
      pickCluster(cluster);
      if (caches) {
        const byId = new Map(caches.map((c) => [c.id, c]));
        const coords: [number, number][] = [];
        for (const id of cluster.cacheIds) {
          const c = byId.get(id);
          if (c) coords.push(c.location.coordinates as [number, number]);
        }
        fitToCoordinates(coords);
      }
    },
    [caches, fitToCoordinates, pickCluster],
  );
  const frameClusterById = useCallback(
    (id: string) => {
      const c = clusters?.find((x) => x.clusterId === id);
      if (c) frameCluster(c);
    },
    [clusters, frameCluster],
  );

  // ── Derivations ──────────────────────────────────────────────────────
  const cacheCount = caches?.length ?? 0;
  const clustersStepEnabled = cacheCount > 0;
  const tourStepEnabled = planResult !== null || chosenClusterId !== null;
  const chosenCluster =
    clusters?.find((c) => c.clusterId === chosenClusterId) ?? null;
  const chosenClusterRank = chosenCluster
    ? (clusters?.findIndex((c) => c.clusterId === chosenClusterId) ?? -1) + 1
    : 0;
  const planStale =
    planResult !== null &&
    plannedKey !== null &&
    planLoopSettingsKey(planSettings, pickedStart) !== plannedKey;
  const clustersStale =
    clusters !== null &&
    clusters.length > 0 &&
    discoveredInputKey !== null &&
    discoverInputKey(params, planSettings) !== discoveredInputKey;
  // Replan the live cluster when there is one; otherwise (an opened saved tour,
  // or after a reload — discovered clusters are session-only) replan the
  // current plan's own candidate set, so Replan never depends on discovery.
  // An opened tour's archived / gone caches are left out (ADR-0056): replanning
  // it is how the user updates it ("Replan without them").
  const openedDeadIds = useMemo(
    () =>
      new Set(
        deadTourCaches(openedDetail?.unavailableCaches ?? []).map((u) => u.id),
      ),
    [openedDetail],
  );
  // The opened tour's found caches (ADR-0057): their stops are dimmed.
  const openedFoundIds = useMemo(
    () => new Set(openedDetail?.foundCacheIds ?? []),
    [openedDetail],
  );
  const openedUnavailable = useMemo(
    () =>
      viewingOpenedTour && openedDetail
        ? unavailableById(openedDetail.unavailableCaches)
        : undefined,
    [viewingOpenedTour, openedDetail],
  );
  const fallbackReplanIds = useMemo(
    () =>
      planResult
        ? replanCacheIds(planResult).filter((id) => !openedDeadIds.has(id))
        : [],
    [planResult, openedDeadIds],
  );
  // A plan of the drawn area replans the whole area, so caches a tweak now
  // lets in come back (ADR-0048).
  const replanArea = chosenClusterId === "area" && (areaIds?.length ?? 0) >= 2;
  const canReplan =
    replanArea || chosenCluster !== null || fallbackReplanIds.length >= 2;
  const replan = useCallback(() => {
    if (replanArea) planArea();
    else if (chosenCluster) planCluster(chosenCluster);
    else if (online && fallbackReplanIds.length >= 2)
      planMutation.mutate({ clusterId: "manual", cacheIds: fallbackReplanIds });
  }, [
    replanArea,
    planArea,
    chosenCluster,
    planCluster,
    online,
    fallbackReplanIds,
    planMutation,
  ]);

  // "Find clusters →" on the Find step: navigate straight to the carousel when
  // clusters already exist and are fresh (no recompute); otherwise discover.
  const goToClusters = useCallback(() => {
    if (clusters && clusters.length > 0 && !clustersStale) {
      setActiveStep("clusters");
    } else {
      onDiscover();
    }
  }, [clusters, clustersStale, setActiveStep, onDiscover]);

  // Quick GPX export straight from the Tour peek — edit-aware (respects leg
  // swaps / via-points) via the shared `buildEditedPolyline`.
  const saveGpx = useCallback(
    (mode: "track" | "route") => {
      if (!planResult) return;
      const edited = buildEditedPolyline(planResult, legPicks);
      const text =
        mode === "track"
          ? planToGpxTrack(
              planResult,
              caches,
              undefined,
              edited !== planResult.polyline ? edited : undefined,
            )
          : planToGpxRoute(planResult, caches);
      void downloadGpx({
        text,
        filename: tourFilename(planResult, mode, new Date()),
        mimeType: "application/gpx+xml",
      });
    },
    [planResult, caches, legPicks],
  );

  const selectStep = useCallback(
    (step: JourneyStep) => {
      if (step === "clusters" && cacheCount === 0) return;
      if (step === "tour" && !tourStepEnabled) return;
      setActiveStep(step);
    },
    [cacheCount, tourStepEnabled, setActiveStep],
  );

  // Frame the search circle: centre the map on the search centre and zoom so
  // the whole circle fits the visible map (above a phone's bottom sheet). Used
  // on entering the Find step, when the radius changes there, by ⊕ Frame, and
  // as the fallback of the other steps. It must land ON the centre — in the
  // Find step the circle is a reticle drawn at the map's centre — so the sheet
  // is kept clear with equal padding top and bottom.
  const frameCircle = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const [lng, lat] = params.center;
    const r = params.radiusM;
    const dLat = r / 111_320;
    const dLng = r / (111_320 * Math.cos((lat * Math.PI) / 180));
    const v = 60 + mapBottomInset;
    const camera = map.cameraForBounds(
      [
        [lng - dLng, lat - dLat],
        [lng + dLng, lat + dLat],
      ],
      { padding: { top: v, bottom: v, left: 40, right: 40 }, maxZoom: 16 },
    );
    map.easeTo({
      center: params.center,
      zoom: camera?.zoom ?? map.getZoom(),
      bearing: 0,
      duration: 600,
    });
  }, [params.center, params.radiusM, mapBottomInset]);

  // Frame the map context for a given phase — the consistent "where am I"
  // re-centre used on every phase change AND by the ⊕ Frame control:
  //   caches   → the whole search circle (center ± radius)
  //   clusters → the chosen/focused cluster (else all candidates, else circle)
  //   tour     → the routed tour polyline (else fall through)
  const frameStep = useCallback(
    (step: JourneyStep) => {
      const byId = caches ? new Map(caches.map((c) => [c.id, c])) : null;
      const coordsFor = (ids: Iterable<number>): [number, number][] => {
        const out: [number, number][] = [];
        if (!byId) return out;
        for (const id of ids) {
          const c = byId.get(id);
          if (c) out.push(c.location.coordinates as [number, number]);
        }
        return out;
      };

      if (step === "tour" && planResult) {
        fitToCoordinates(
          planResult.polyline.coordinates as ReadonlyArray<[number, number]>,
        );
        return;
      }
      if (step === "clusters" && clusters && clusters.length > 0) {
        const targetId = chosenClusterId ?? focusedClusterId;
        const target = targetId
          ? clusters.find((c) => c.clusterId === targetId)
          : null;
        const coords = target
          ? coordsFor(target.cacheIds)
          : coordsFor(new Set(clusters.flatMap((c) => c.cacheIds)));
        if (coords.length > 0) {
          fitToCoordinates(coords);
          return;
        }
      }
      // caches phase, or any fallback → show the search area.
      frameCircle();
    },
    [
      planResult,
      clusters,
      chosenClusterId,
      focusedClusterId,
      caches,
      frameCircle,
    ],
  );
  const frameContext = useCallback(
    () => frameStep(activeStep),
    [frameStep, activeStep],
  );

  // Re-frame the map on every explicit phase change (rail click, peek CTA, or
  // the auto-jump to Tour on plan-success). Reads the latest `frameStep` via a
  // ref so the dep list stays `[activeStep]` — Discover (which mutates
  // `clusters`) never triggers a re-frame, and the first mount is skipped so a
  // reload honors the persisted viewport.
  //
  // A phase change also folds the phone's bottom sheet back to its peek, and
  // the visible map's new size reaches `mapBottomInset` a moment later. Framing
  // with the old step's sheet height would zoom far out and back (a tall
  // cluster panel leaves almost no map), so on a phone the frame waits for the
  // sheet to settle; a later change of it, shortly after, frames again.
  const activeStepRef = useRef(activeStep);
  activeStepRef.current = activeStep;
  const frameStepRef = useRef(frameStep);
  frameStepRef.current = frameStep;
  const mapBottomInsetRef = useRef(mapBottomInset);
  mapBottomInsetRef.current = mapBottomInset;
  const didMountRef = useRef(false);
  const reframeUntilRef = useRef(0);
  const settleTimerRef = useRef<number | undefined>(undefined);
  const frameWhenSettled = useCallback(() => {
    window.clearTimeout(settleTimerRef.current);
    if (mapBottomInsetRef.current === 0) {
      // Desktop: no sheet to wait for.
      frameStepRef.current(activeStepRef.current);
      return;
    }
    settleTimerRef.current = window.setTimeout(
      () => frameStepRef.current(activeStepRef.current),
      SHEET_SETTLE_MS,
    );
  }, []);
  useEffect(() => () => window.clearTimeout(settleTimerRef.current), []);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    reframeUntilRef.current = performance.now() + 1000;
    frameWhenSettled();
  }, [activeStep, frameWhenSettled]);
  useEffect(() => {
    if (performance.now() < reframeUntilRef.current) frameWhenSettled();
  }, [mapBottomInset, frameWhenSettled]);

  // Fit the camera to the search circle when its radius changes in the Find
  // step, so growing/shrinking the circle zooms to keep it framed. Debounced so
  // dragging the radius slider doesn't fly on every tick; the first run is
  // skipped so it never fires on mount / reload. Reads `activeStep` + the framer
  // through refs so the dep list is `[debouncedRadiusM]` alone — otherwise a
  // pan (which changes `frameCircle`'s identity) would re-fit and fight the pan.
  const debouncedRadiusM = useDebouncedValue(params.radiusM, 250);
  const frameCircleRef = useRef(frameCircle);
  frameCircleRef.current = frameCircle;
  const didRadiusFitMountRef = useRef(false);
  useEffect(() => {
    if (!didRadiusFitMountRef.current) {
      didRadiusFitMountRef.current = true;
      return;
    }
    if (activeStepRef.current !== "caches") return;
    frameCircleRef.current();
  }, [debouncedRadiusM]);

  // Esc closes the admin tools drawer; lock body scroll while it's open.
  useEffect(() => {
    if (!toolsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setToolsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [toolsOpen]);

  // Refit the tour when a REPLAN changes its geometry while already on the Tour
  // step. (Entry-framing is handled by the phase-change effect above; mount is
  // skipped so a reload honors the persisted viewport.)
  const lastPlanRef = useRef(planResult);
  useEffect(() => {
    const changed = lastPlanRef.current !== planResult;
    lastPlanRef.current = planResult;
    if (!changed) return;
    if (activeStep === "tour" && planResult) {
      fitToCoordinates(
        planResult.polyline.coordinates as ReadonlyArray<[number, number]>,
      );
    }
  }, [planResult, activeStep, fitToCoordinates]);

  // ── Journey-rail state ───────────────────────────────────────────────
  // Find + cluster discovery hit the live API; offline they're locked. The tour
  // step stays reachable so an opened/planned tour can still export & show its
  // offline snapshot.
  const railEnabled: Record<JourneyStep, boolean> = {
    caches: online,
    clusters: clustersStepEnabled && online,
    tour: tourStepEnabled,
  };
  const railDone: Record<JourneyStep, boolean> = {
    caches: cacheCount > 0,
    clusters: chosenClusterId !== null,
    tour: planResult !== null,
  };
  const railLocked: Partial<Record<JourneyStep, string>> = {
    caches: online ? undefined : "Finding caches needs a connection.",
    clusters: online
      ? "Upload a GPX or widen the search to see caches first."
      : "Cluster discovery needs a connection.",
    tour: "Pick a cluster first.",
  };

  // ── Per-step command-panel content ───────────────────────────────────
  const peek = renderPeek();
  const body = renderBody();

  function renderPeek(): JSX.Element {
    if (activeStep === "caches") {
      return (
        <div className="step-peek">
          <span className="step-peek__stat">
            {cachesQuery.isFetching
              ? "Loading…"
              : `${cacheCount} cache${cacheCount === 1 ? "" : "s"} in radius`}
          </span>
          {cacheCount === 0 && !cachesQuery.isFetching ? (
            <button
              type="button"
              className="primary"
              onClick={() => setYourCaches("caches")}
            >
              Import caches
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={cacheCount === 0 || !online}
              onClick={goToClusters}
              title={
                !online
                  ? OFFLINE_REASON
                  : cacheCount === 0
                    ? "Load caches first (upload a GPX or widen the radius)."
                    : clustersStale
                      ? "Search/discovery settings changed — re-run discovery"
                      : clusters && clusters.length > 0
                        ? "Go to your discovered clusters"
                        : "Find walkable cluster loops from these caches"
              }
            >
              {clustersStale ? "Re-discover →" : "Find clusters →"}
            </button>
          )}
        </div>
      );
    }
    if (activeStep === "clusters") {
      const hasClusters = clusters !== null && clusters.length > 0;
      const selectedIds = [...selectedCacheIds];
      const drawnAreaCard = (
        <DrawnAreaCard
          drawing={drawingArea}
          candidate={areaCand}
          loading={areaCachesQuery.isFetching && !areaCachesQuery.data}
          max={MAX_LOOP_CACHES}
          planning={planMutation.isPending}
          planDisabledReason={
            !online
              ? OFFLINE_REASON
              : needsPickedStart
                ? "Pick a start point first"
                : null
          }
          onStartDrawing={() => setDrawingArea(true)}
          onCancelDrawing={stopDrawing}
          onPlan={planArea}
          onEditByHand={() => setSelectedCacheIds(new Set(areaIds ?? []))}
          onClear={() => setDrawnArea(null)}
        />
      );
      const discover = (
        <button
          type="button"
          className="primary"
          onClick={onDiscover}
          disabled={discoverMutation.isPending || !online}
          title={!online ? OFFLINE_REASON : undefined}
        >
          {discoverMutation.isPending ? "Searching…" : "Discover clusters"}
        </button>
      );
      // Before discovery the area button is just a button: it sits beside
      // Discover clusters instead of on a row of its own.
      const drawPairsWithDiscover =
        !hasClusters &&
        !clustersStale &&
        !drawingArea &&
        areaCand == null &&
        selectedCacheIds.size === 0;
      return (
        <div className="step-peek step-peek--stack">
          {drawPairsWithDiscover ? (
            <div className="button-row">
              {drawnAreaCard}
              {discover}
            </div>
          ) : (
            drawnAreaCard
          )}
          {selectedCacheIds.size > 0 && (
            <div className="selected-set">
              <div className="selected-set__head">
                <strong>Selected set</strong> · {selectedCacheIds.size} cache
                {selectedCacheIds.size === 1 ? "" : "s"}
              </div>
              <ul className="selected-set__list">
                {selectedIds.slice(0, 8).map((id) => {
                  const c = caches?.find((x) => x.id === id);
                  return (
                    <li key={id}>
                      <span>{c ? `${c.code} · ${c.name}` : `#${id}`}</span>
                      <button
                        type="button"
                        className="selected-set__remove"
                        title="Remove from selection"
                        onClick={() => {
                          const next = new Set(selectedCacheIds);
                          next.delete(id);
                          setSelectedCacheIds(next);
                        }}
                      >
                        ✕
                      </button>
                    </li>
                  );
                })}
                {selectedCacheIds.size > 8 && (
                  <li className="muted">+{selectedCacheIds.size - 8} more…</li>
                )}
              </ul>
              <div className="selected-set__actions">
                <button
                  type="button"
                  className="primary"
                  onClick={planSelection}
                  disabled={
                    selectedCacheIds.size < 2 ||
                    planMutation.isPending ||
                    needsPickedStart ||
                    !online
                  }
                  title={
                    !online
                      ? OFFLINE_REASON
                      : selectedCacheIds.size < 2
                        ? "Select at least 2 caches"
                        : undefined
                  }
                >
                  {planMutation.isPending
                    ? "Planning…"
                    : `Plan this set (${selectedCacheIds.size})`}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSelectedCacheIds(new Set())}
                >
                  Clear
                </button>
              </div>
              <span className="muted selected-set__hint">
                Shift-click caches on the map to add or remove.
              </span>
            </div>
          )}
          {clustersStale && (
            <div className="stale-banner">
              Search area changed — clusters may be out of date.
              <button
                type="button"
                className="primary"
                onClick={onDiscover}
                disabled={discoverMutation.isPending || !online}
                title={!online ? OFFLINE_REASON : undefined}
              >
                {discoverMutation.isPending ? "Searching…" : "Re-discover"}
              </button>
            </div>
          )}
          {!hasClusters && !clustersStale && !drawPairsWithDiscover && discover}
          {hasClusters && (
            <>
              <ClusterCarousel
                clusters={clusters}
                chosenClusterId={chosenClusterId}
                focusedClusterId={focusedClusterId}
                onPick={frameCluster}
                onFocus={setFocusedClusterId}
                avgWalkingKmh={planSettings.avgWalkingKmh}
                timePerCacheMinutes={planSettings.timePerCacheMinutes}
              />
              {chosenCluster ? (
                <>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => planCluster(chosenCluster)}
                    disabled={
                      planMutation.isPending || needsPickedStart || !online
                    }
                    title={!online ? OFFLINE_REASON : undefined}
                  >
                    {planMutation.isPending
                      ? "Planning…"
                      : needsPickedStart
                        ? "Pick your start on the map"
                        : `Plan cluster #${chosenClusterRank} (${chosenCluster.cacheIds.length} caches)`}
                  </button>
                  <div className="button-row">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => augmentMutation.mutate(chosenCluster)}
                      disabled={augmentMutation.isPending || !online}
                      title={
                        !online
                          ? OFFLINE_REASON
                          : "Fetch nearby Adventure Lab stages and add them to this cluster"
                      }
                    >
                      {augmentMutation.isPending
                        ? "Finding Adventure Labs…"
                        : "Add Adventure Labs"}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => editClusterSelection(chosenCluster)}
                      title="Copy this cluster into an editable selection — shift-click the map to add/remove, then plan it"
                    >
                      Edit by hand
                    </button>
                  </div>
                  {augmentMutation.data && !augmentMutation.isPending && (
                    <span className="muted">
                      {augmentMutation.data.added > 0
                        ? `Added ${augmentMutation.data.added} stage${augmentMutation.data.added === 1 ? "" : "s"}.`
                        : "No nearby labs added."}
                      {augmentMutation.data.skipped > 0 &&
                        ` ${augmentMutation.data.skipped} nearby adventure${augmentMutation.data.skipped === 1 ? "" : "s"} didn't connect to this cluster.`}
                    </span>
                  )}
                </>
              ) : (
                <span className="muted">
                  Swipe or tap a cluster to pick it.
                </span>
              )}
            </>
          )}
        </div>
      );
    }
    // tour — a planned (or opened-saved) tour shows its stats + a prominent
    // "Navigate to parking" link right in the always-visible peek.
    if (planResult) {
      // The same total as the plan summary: walking at your pace + visits.
      const totalMin =
        walkingMinutes(planResult.totals.meters, planSettings.avgWalkingKmh) +
        planResult.totals.visitMinutes;
      const parkingNav = parkingNavTarget(planResult.parking.point);
      return (
        <div className="step-peek step-peek--stack">
          <div className="tour-peek__row">
            <span className="tour-peek__stats">
              <strong>{(planResult.totals.meters / 1000).toFixed(1)} km</strong>
              <span className="tour-peek__sep">·</span>
              {formatMinutes(totalMin)}
              <span className="tour-peek__sep">·</span>
              {planResult.orderedCacheIds.length} caches
              {planStale && !planMutation.isPending && (
                <span className="badge badge--stale">settings changed</span>
              )}
            </span>
            {canReplan && (
              <button
                type="button"
                // Save is the step's one primary; Replan leads only once the
                // plan no longer matches the settings.
                className={planStale ? "primary" : "secondary"}
                onClick={replan}
                disabled={planMutation.isPending || needsPickedStart || !online}
                title={!online ? OFFLINE_REASON : undefined}
              >
                {planMutation.isPending
                  ? "Planning…"
                  : needsPickedStart
                    ? "Set start"
                    : "Replan"}
              </button>
            )}
          </div>
          <div className="button-row">
            <a
              className="tour-peek__navigate"
              href={parkingNav.href}
              {...(parkingNav.external
                ? { target: "_blank", rel: "noreferrer" }
                : {})}
              title="Navigate to the parking (opens your maps app; works offline)"
            >
              <Navigation size={16} aria-hidden="true" /> Navigate to parking
            </a>

            {followStops.length > 0 && (
              // Following, its guidance takes the whole row.
              <div className={following ? "follow follow--on" : "follow"}>
                {!following ? (
                  <button
                    type="button"
                    className="follow__start"
                    onClick={() => {
                      if (!location.position) location.enable();
                      setFollowing(true);
                    }}
                    disabled={location.status === "unavailable"}
                    title="Track your position and guide you stop-to-stop; walking directions open in your maps app."
                  >
                    <LocateFixed size={16} aria-hidden="true" /> Follow on foot
                  </button>
                ) : !location.position ? (
                  <div className="follow__status muted">
                    Waiting for your GPS position…
                    <button type="button" onClick={() => setFollowing(false)}>
                      Stop
                    </button>
                  </div>
                ) : followTarget ? (
                  <div className="follow__active">
                    <div className="follow__next">
                      <span className="follow__next-label">Next</span>
                      <strong>{followTarget.code}</strong>
                      <span className="follow__next-dist">
                        {followDistanceM! < 950
                          ? `${Math.round(followDistanceM! / 10) * 10} m`
                          : `${(followDistanceM! / 1000).toFixed(2)} km`}
                      </span>
                    </div>
                    <div className="follow__actions">
                      <a
                        className="follow__nav"
                        href={
                          parkingNavTarget({
                            coordinates: followTarget.coord,
                          }).href
                        }
                        {...(parkingNavTarget({
                          coordinates: followTarget.coord,
                        }).external
                          ? { target: "_blank", rel: "noreferrer" }
                          : {})}
                        title="Walking directions to this stop (opens your maps app)"
                      >
                        <Navigation size={14} aria-hidden="true" /> Navigate
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          follow &&
                          setFollowVisited((p) =>
                            new Set(p).add(follow.targetIndex),
                          )
                        }
                      >
                        Mark done
                      </button>
                      <button type="button" onClick={() => setFollowing(false)}>
                        Stop
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="follow__done">
                    <span>Tour complete 🎉</span>
                    <button
                      type="button"
                      onClick={() => setFollowVisited(new Set())}
                    >
                      Restart
                    </button>
                    <button type="button" onClick={() => setFollowing(false)}>
                      Stop
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="gpx-quick">
            {editingTour ? (
              <>
                <button
                  type="button"
                  className="primary"
                  onClick={onSaveChanges}
                  disabled={!!saving || !online}
                  title={
                    !online
                      ? OFFLINE_REASON
                      : `Overwrite “${editingTour.name}” with your edits.`
                  }
                >
                  {saving === "saving" ? (
                    "Saving…"
                  ) : saving === "preview" ? (
                    "Capturing preview…"
                  ) : justSaved ? (
                    "Saved ✓"
                  ) : (
                    <>
                      <Save size={16} aria-hidden="true" /> Save changes
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={onSaveNew}
                  disabled={!!saving || !online}
                  title="Save these edits as a separate new tour, keeping the original."
                >
                  Save as a copy
                </button>
              </>
            ) : (
              <button
                type="button"
                className="primary"
                onClick={onSaveNew}
                disabled={!!saving || !online}
                title={
                  !online
                    ? OFFLINE_REASON
                    : "Save this tour to My Tours so you can re-open it later."
                }
              >
                {saving === "saving" ? (
                  "Saving…"
                ) : saving === "preview" ? (
                  "Capturing preview…"
                ) : (
                  <>
                    <Save size={16} aria-hidden="true" /> Save tour
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => saveGpx("track")}
              title="Download a GPX track — your device follows the exact route on the map."
            >
              GPX track
            </button>
            <button
              type="button"
              onClick={() => saveGpx("route")}
              title="Download a GPX route — parking + each cache as waypoints; the device navigates between them."
            >
              GPX route
            </button>
          </div>
        </div>
      );
    }
    if (chosenCluster) {
      return (
        <div className="step-peek step-peek--stack">
          <div className="step-peek__row">
            <span className="step-peek__stat">
              Cluster #{chosenClusterRank} · {chosenCluster.cacheIds.length}{" "}
              caches
            </span>
            <button
              type="button"
              className="primary"
              onClick={replan}
              disabled={planMutation.isPending || needsPickedStart || !online}
              title={!online ? OFFLINE_REASON : undefined}
            >
              {planMutation.isPending
                ? "Planning…"
                : needsPickedStart
                  ? "Set start on map"
                  : "Plan"}
            </button>
          </div>
        </div>
      );
    }
    return <span className="muted">Pick a cluster first.</span>;
  }

  function renderBody(): JSX.Element {
    if (activeStep === "caches") {
      return (
        <>
          {profileBar("caches")}
          {freshnessNotice}
          {cacheCount === 0 && !cachesQuery.isFetching && (
            <div className="empty-hint import-hint">
              No caches here yet.{" "}
              <button
                type="button"
                className="primary"
                onClick={() => setYourCaches("caches")}
              >
                Import caches
              </button>
            </div>
          )}
          <FilterSidebar
            value={params}
            onChange={handleParamsChange}
            cacheCount={cacheCount}
            loading={cachesQuery.isFetching}
          />
        </>
      );
    }
    if (activeStep === "clusters") {
      return (
        <>
          {profileBar("clusters")}
          <SkippedSavedToursNote
            total={skippedSaved.total}
            tours={skippedSaved.tours}
            onOpen={openTour}
          />
          {freshnessNotice}
          <PlannerSidebar
            search={params}
            settings={planSettings}
            hideClusterLab
            hideDebugOverlays
            clusters={clusters}
            onClustersChange={setClusters}
            diagnostics={diagnostics}
            onDiagnosticsChange={setDiagnostics}
            chosenClusterId={chosenClusterId}
            onChosenClusterChange={setChosenClusterId}
            focusedClusterId={focusedClusterId}
            onFocusClusterChange={setFocusedClusterId}
            result={planResult}
            onResultChange={setPlannedResult}
            caches={caches}
            selectedCacheIds={selectedCacheIds}
            onSelectionChange={setSelectedCacheIds}
            showWalkingGraph={showWalkingGraph}
            onShowWalkingGraphChange={setShowWalkingGraph}
            walkingGraphStats={walkingGraphStats}
            testRoute={testRoute}
            onTestRouteChange={setTestRoute}
            editMode={editMode}
            onEditModeChange={setEditMode}
            selectedLegIndex={selectedLegIndex}
            onSelectedLegChange={setSelectedLegIndex}
            previewAlternativeIndex={previewAlternativeIndex}
            onPreviewAlternativeChange={setPreviewAlternativeIndex}
            legPicks={legPicks}
            onLegPicksChange={setLegPicks}
            viaDragLegIndex={viaDrag?.legIndex ?? null}
            onStartViaDrag={startViaDrag}
            onCancelViaDrag={cancelViaDrag}
            hideResultPanel
            onPlanCluster={frameCluster}
            planPending={planMutation.isPending}
            planPendingClusterId={
              planMutation.isPending ? chosenClusterId : null
            }
            planError={(planMutation.error as Error) ?? null}
            onDiscover={onDiscover}
            discoverPending={discoverMutation.isPending}
            discoverError={(discoverMutation.error as Error) ?? null}
            online={online}
          />
        </>
      );
    }
    // tour
    return (
      <>
        {profileBar("tour")}
        <TourSettingsPanel
          startPreference={planSettings.startPreference}
          pickedStart={pickedStart}
          onClearPickedStart={() => setPickedStart(null)}
        />
        {planMutation.error && (
          <p className="error">{(planMutation.error as Error).message}</p>
        )}
        {viewingOpenedTour && openedDetail && (
          <TourFindStatus tour={openedDetail} />
        )}
        {viewingOpenedTour && openedDetail && (
          <TourCacheNotice
            tour={openedDetail}
            online={online}
            canReplan={canReplan}
            replanPending={planMutation.isPending}
            onReplan={replan}
            onDeleted={closeTour}
          />
        )}
        {planResult ? (
          <PlanResultPanel
            result={planResult}
            avgWalkingKmh={planSettings.avgWalkingKmh}
            caches={caches}
            editMode={editMode}
            onEditModeChange={setEditMode}
            selectedLegIndex={selectedLegIndex}
            onSelectedLegChange={setSelectedLegIndex}
            previewAlternativeIndex={previewAlternativeIndex}
            onPreviewAlternativeChange={setPreviewAlternativeIndex}
            legPicks={legPicks}
            onLegPicksChange={setLegPicks}
            viaDragLegIndex={viaDrag?.legIndex ?? null}
            onStartViaDrag={startViaDrag}
            onCancelViaDrag={cancelViaDrag}
          />
        ) : planMutation.isPending ? (
          <p className="muted">Planning your loop…</p>
        ) : chosenCluster ? (
          <p className="muted">
            Press <strong>Plan</strong> above to route this cluster.
          </p>
        ) : (
          <p className="muted">Pick a cluster (step 2) to plan its loop.</p>
        )}
        {viewingOpenedTour && openedDetail && openedPlan && (
          <TourWalks
            tourId={openedDetail.id}
            plan={openedPlan}
            caches={openedDetail.plan.caches}
            walks={shownWalks}
            online={online}
            onImport={() =>
              setWalkImportFor({ id: openedDetail.id, name: openedDetail.name })
            }
          />
        )}
      </>
    );
  }

  return (
    <div className="app">
      {/* Header + offline banner + open-tour error share ONE grid row (`.app`
          is `grid-template-rows: auto 1fr auto` — header / body / footer). The
          banner must NOT be a direct grid child or, when it appears offline, it
          steals the map's 1fr track and the map collapses. */}
      <div className="app-top">
        <header className="app-header">
          <Logo size={34} />
          <div className="app-header__title">
            <h1>gc-tour-planner</h1>
            <p>
              Plan closed-loop geocaching tours from filtered cache clusters.
            </p>
          </div>
          <OfflineBadge />
          {/* Desktop: inline actions. Hidden on mobile (collapsed into the menu). */}
          <div className="app-header__actions">
            {canInstall && (
              <button
                type="button"
                className="app-header__tools"
                onClick={() => void promptInstall()}
                title="Install this app to your device"
              >
                <Download size={16} aria-hidden="true" />
                <span className="app-header__tools-label">Install</span>
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                className="app-header__tools"
                onClick={() => setToolsOpen((v) => !v)}
                aria-expanded={toolsOpen}
                aria-controls="tools-drawer"
                title="Admin tools (precompute, cluster lab, debug overlays)"
              >
                <Wrench size={16} aria-hidden="true" />
                <span className="app-header__tools-label">Admin</span>
              </button>
            )}
            {user && (
              <div className="app-header__user">
                <button
                  type="button"
                  className="app-header__tours app-header__your-caches"
                  onClick={() => setYourCaches("caches")}
                  title="Import and update your caches and Adventure Labs"
                >
                  Your caches
                  {staleWhat && (
                    <span
                      className="attention-dot"
                      aria-label={`(${staleWhat})`}
                      title={`Your ${staleWhat}`}
                    />
                  )}
                </button>
                <Link
                  to="/tours"
                  className="app-header__tours"
                  title="Your saved tours"
                >
                  My tours
                </Link>
                <Link
                  to="/account"
                  className="app-header__tours"
                  title="Account & password"
                >
                  Account
                </Link>
                <span className="app-header__user-name" title={user.email}>
                  {user.displayName}
                </span>
                <button
                  type="button"
                  className="app-header__logout"
                  onClick={() => void onLogout()}
                  title="Sign out"
                >
                  Sign out
                </button>
              </div>
            )}
          </div>

          {user && (
            <button
              type="button"
              className="app-header__tours-quick app-header__your-caches-quick"
              onClick={() => setYourCaches("caches")}
              aria-label={
                staleWhat ? `Your caches (${staleWhat})` : "Your caches"
              }
              title="Import and update your caches and Adventure Labs"
            >
              <Database size={20} aria-hidden="true" />
              {dataStale && (
                <span className="attention-dot" aria-hidden="true" />
              )}
            </button>
          )}

          {/* My Tours stays a first-class, always-visible action (icon on mobile,
            where the rest collapse into the hamburger). */}
          {user && (
            <Link
              to="/tours"
              className="app-header__tours-quick"
              aria-label="My tours"
              title="Your saved tours"
            >
              <Route size={20} aria-hidden="true" />
            </Link>
          )}

          {/* Mobile: a hamburger that opens the same actions as a dropdown. */}
          {user && (
            <div className="app-header__menu-wrap">
              <button
                type="button"
                className="app-header__hamburger"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                aria-controls="header-menu"
                aria-label="Menu"
              >
                <Menu size={20} aria-hidden="true" />
              </button>
              {menuOpen && (
                <>
                  <div
                    className="app-header__menu-backdrop"
                    onClick={() => setMenuOpen(false)}
                  />
                  <div
                    id="header-menu"
                    className="app-header__menu"
                    role="menu"
                  >
                    {canInstall && (
                      <button
                        type="button"
                        className="app-header__menu-item"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          void promptInstall();
                        }}
                      >
                        <Download size={16} aria-hidden="true" /> Install app
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        className="app-header__menu-item"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          setToolsOpen(true);
                        }}
                      >
                        <Wrench size={16} aria-hidden="true" /> Admin tools
                      </button>
                    )}
                    <Link
                      to="/account"
                      className="app-header__menu-item"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                    >
                      Account
                    </Link>
                    <button
                      type="button"
                      className="app-header__menu-item"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        setAboutOpen(true);
                      }}
                    >
                      About
                    </button>
                    <button
                      type="button"
                      className="app-header__menu-item"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        void onLogout();
                      }}
                    >
                      Sign out
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </header>

        <OfflineBanner />

        {tourError && (
          <div className="open-tour-error" role="alert">
            <span>{tourError}</span>
            <button
              type="button"
              className="open-tour-error__dismiss"
              onClick={() => closeTour()}
              aria-label="Dismiss"
            >
              ✕
            </button>
          </div>
        )}
      </div>

      <div className="app-body">
        <main className="app-main">
          <MapView
            initialCenter={viewport?.center ?? params.center}
            initialZoom={viewport?.zoom ?? zoomForRadius(params.radiusM)}
            // A background tap is used ONLY to drop the user-supplied tour
            // start point. Tap-to-set-*center* is gone: in the Find step the
            // search circle is a viewport-centred reticle and panning the map
            // repositions it (see RadiusLayer).
            onPickCenter={
              walkSetup && walkPickTarget
                ? (p) =>
                    setWalkPicked((prev) => ({ ...prev, [walkPickTarget]: p }))
                : location.simulated
                  ? location.setSimulatedPosition
                  : !walkMode &&
                      planSettings.startPreference === "user-supplied-point"
                    ? setPickedStart
                    : undefined
            }
            pickAnywhere={
              (walkSetup && walkPickTarget !== null) || location.simulated
            }
            onReady={(m) => {
              mapRef.current = m;
            }}
            onViewportChange={setViewport}
            onBasemapError={recheckConnectivity}
          >
            <LanduseLayer params={params} />
            <DataAgeLayer enabled={showDataAge && !walkMode} />
            <DensityLayer
              enabled={mapOverlay === "density" && !walkMode}
              pool={densityPool}
            />
            <DrawAreaLayer
              ring={
                activeStep === "clusters" ||
                (activeStep === "tour" && chosenClusterId === "area")
                  ? drawnArea
                  : null
              }
              drawing={drawingArea && activeStep === "clusters"}
              onDrawn={finishDrawing}
              onCancel={stopDrawing}
            />
            <SavedToursLayer
              enabled={planSettings.showSavedTours}
              filter={savedToursFilter}
              editingTourId={editingTour?.id ?? null}
            />
            <OsmParkingLayer
              access={planSettings.osmParkingAccessFilter}
              fee={planSettings.osmParkingFeeFilter}
            />
            <RadiusLayer
              params={params}
              interactive={activeStep === "caches" && !walkMode}
              onCenterChange={handlePickCenter}
              onRadiusChange={handleRadiusChange}
            />
            <StartPointPickLayer
              point={
                planSettings.startPreference === "user-supplied-point" &&
                !planResult
                  ? pickedStart
                  : null
              }
            />
            <CachesLayer
              queryInput={debouncedCacheInput}
              extraCaches={extraMapCaches}
              selectedCacheIds={selectedCacheIds}
              tourOwnedIds={tourOwnedIds}
              onSelectionChange={setSelectedCacheIds}
              onParkingSelect={setSelectedParking}
              online={online}
              droppedById={droppedById}
              onGoHereNext={
                walk.session ? (id) => void goHereNext(id) : undefined
              }
              popupsEnabled={
                !(walkSetup && walkPickTarget !== null) && !drawingArea
              }
              savedTourCacheIds={savedTourCacheIds}
              savedToursByCacheId={savedTours.byCacheId}
              unavailableById={openedUnavailable}
              foundSource={foundSource}
              onOpenSavedTour={openTour}
              walkVisitsByCacheId={
                viewingOpenedTour ? tourWalks.visitsByCache : undefined
              }
            />
            <ClustersPreviewLayer
              candidates={walkMode ? null : clusters}
              caches={caches}
              focusedClusterId={focusedClusterId}
              chosenClusterId={chosenClusterId}
              deEmphasized={planResult !== null}
              onCentroidClick={frameClusterById}
              onCentroidHover={setFocusedClusterId}
            />
            <TourLayer
              result={walkMode ? null : planResult}
              caches={caches}
              editMode={editMode}
              legPicks={legPicks}
              selectedLegIndex={selectedLegIndex}
              onLegSelect={setSelectedLegIndex}
              deadCacheIds={viewingOpenedTour ? openedDeadIds : undefined}
              foundCacheIds={viewingOpenedTour ? openedFoundIds : undefined}
            />
            <WalkedTrackLayer walks={walkMode ? NO_WALKS : shownWalks} />
            <LegAlternativePreviewLayer
              result={planResult}
              selectedLegIndex={selectedLegIndex}
              previewAlternativeIndex={previewAlternativeIndex}
            />
            <LegViaPointLayer
              state={viaDrag}
              onPositionChange={(pos) =>
                setViaDrag((v) => (v ? { ...v, position: pos } : v))
              }
              onLiveChange={(live) =>
                setViaDrag((v) => (v ? { ...v, live } : v))
              }
              onStatusChange={(status) =>
                setViaDrag((v) => (v ? { ...v, status } : v))
              }
              onCommit={(final, position) => {
                setViaDrag((v) => {
                  if (!v) return v;
                  setLegPicks((prev) => ({
                    ...prev,
                    [v.legIndex]: {
                      kind: "via",
                      via: position,
                      meters: final.meters,
                      seconds: final.seconds,
                      geometry: final.geometry,
                      offPath: final.offPath,
                    },
                  }));
                  return { ...v, position, live: final, status: "ok" };
                });
              }}
            />
            <ParkingPreviewLayer
              cacheIds={parkingPreviewCacheIds}
              maxWalkingMeters={planSettings.maxLinkMeters}
              onParkingSelect={setSelectedParking}
            />
            <ParkingOwnerLinkLayer
              selectedParking={selectedParking}
              caches={caches}
            />
            <WalkingGraphLayer
              enabled={showWalkingGraph}
              params={params}
              maxLinkMeters={planSettings.maxLinkMeters}
              distanceBudgetMeters={planSettings.distanceBudgetMeters}
              avgWalkingKmh={planSettings.avgWalkingKmh}
              onStatsChange={setWalkingGraphStats}
            />
            <TestRouteLayer result={testRoute} />
            <CurrentLocationLayer
              position={location.position}
              accuracyM={location.accuracyM}
            />
            <WalkLayer
              plan={walkMode ? (walk.session?.plan ?? null) : null}
              done={walkMode ? walkDone : []}
              returnPoint={
                !walkMode
                  ? null
                  : (walk.session?.returnPoint ??
                    walkPicked.end ??
                    walkPicked.start)
              }
              startPoint={
                !walkMode
                  ? null
                  : (walk.session?.startPoint ?? walkPicked.start)
              }
            />
            <FollowTargetLayer
              target={walkMode ? walkNext : (followTarget?.coord ?? null)}
            />
            <ZoomDebugBadge />
          </MapView>

          <button
            type="button"
            className={`map-locate-btn${location.status === "watching" ? " map-locate-btn--active" : ""}`}
            onClick={onLocateClick}
            disabled={
              location.status === "denied" || location.status === "unavailable"
            }
            aria-pressed={location.status === "watching"}
            aria-label={
              location.status === "denied"
                ? "Location permission denied"
                : location.status === "watching"
                  ? "Centre on my location"
                  : "Show my location"
            }
            title={
              location.status === "denied"
                ? "Location permission was denied — allow it in your browser settings."
                : location.status === "unavailable"
                  ? "Location isn’t available on this device."
                  : location.status === "locating"
                    ? "Locating…"
                    : location.status === "watching"
                      ? "Centre on my location"
                      : "Show my location on the map"
            }
          >
            <LocateFixed
              size={20}
              aria-hidden="true"
              className={
                location.status === "locating"
                  ? "map-locate-btn__spin"
                  : undefined
              }
            />
          </button>

          {location.simulated && (
            <div className="map-sim-banner" role="status">
              <span>
                Simulated location —{" "}
                {location.position
                  ? "tap the map to move"
                  : "tap the map to set it"}
              </span>
              <button
                type="button"
                className="link-button"
                onClick={() => location.setSimulated(false)}
              >
                Stop
              </button>
            </div>
          )}

          {!walkMode && !walk.session && (
            <button
              type="button"
              className="map-walk-btn"
              onClick={() => {
                setWalkSetup(true);
                if (!location.enabled) location.enable();
              }}
              aria-label="Start an ad-hoc walk"
              title="Plan as you go — always back in time"
            >
              <Footprints size={20} aria-hidden="true" />
            </button>
          )}
          {!walkMode && walk.session && (
            <button
              type="button"
              className="map-walk-btn map-walk-btn--resume"
              onClick={() => setShowWalk(true)}
              title="Your walk is still running"
            >
              <Footprints size={18} aria-hidden="true" /> Back to walk
            </button>
          )}

          {/* Offline fallback: when basemap tiles can't load, show the opened
              tour's stored snapshot (FR-W4) — it bakes in the basemap + route.
              Driven by real tile load failures, not navigator.onLine. The image
              is an OSM-derived "Produced Work", so it carries OSM attribution. */}
          {viewingOpenedTour && openedTour?.hasPreview && !online && (
            <div className="map-offline-snapshot">
              <img
                src={tourPreviewUrl(openedTour.id)}
                alt="Saved tour map (offline)"
              />
              <span className="map-offline-snapshot__badge">
                Offline preview
              </span>
              <span className="map-offline-snapshot__attribution">
                © OpenStreetMap contributors
              </span>
            </div>
          )}

          {!walkMode && (
            <JourneyRail
              current={activeStep}
              enabled={railEnabled}
              done={railDone}
              lockedReason={railLocked}
              attention={{ clusters: clustersStale }}
              onSelect={selectStep}
            />
          )}

          {activeStep === "caches" && !reticleHintSeen && (
            <p className="map-reticle-hint" aria-hidden="true">
              Pan to aim
            </p>
          )}

          {activeStep === "clusters" && (
            <button
              type="button"
              className={`map-draw-area-btn${drawingArea ? " map-draw-area-btn--on" : ""}`}
              onClick={() => setDrawingArea((d) => !d)}
              aria-pressed={drawingArea}
              aria-label="Draw an area"
              title={
                drawingArea
                  ? "Stop drawing"
                  : "Draw around caches to plan them as your own cluster"
              }
            >
              <Lasso size={20} aria-hidden="true" />
            </button>
          )}
          {!walkMode && (
            <MapOverlayMenu value={mapOverlay} onChange={setMapOverlay} />
          )}
          {mapOverlay === "density" && !walkMode && (
            <DensityLegend
              excludesSavedTours={planSettings.excludeSavedTourCaches}
              onClose={() => setMapOverlay("none")}
            />
          )}
          {showDataAge && !walkMode && (
            <DataAgeLegend
              onClose={() => setShowDataAge(false)}
              onImport={() => setYourCaches("caches")}
            />
          )}
          <SavedToursMenu
            value={planSettings.showSavedTours ? savedToursFilter : "off"}
            counts={savedToursCounts}
            onChange={(choice: SavedToursChoice) => {
              if (choice !== "off") {
                setSavedToursFilterState(choice);
                writeSavedToursFilter(choice);
              }
              const show = choice !== "off";
              if (show !== planSettings.showSavedTours)
                plannerSettings.editPlan({
                  ...planSettings,
                  showSavedTours: show,
                });
            }}
          />
          <button
            type="button"
            className="map-frame-btn"
            onClick={frameContext}
            aria-label="Frame current view"
            title="Re-center the map on the current step's content"
          >
            <Crosshair size={20} aria-hidden="true" />
          </button>
        </main>

        <CommandPanel
          title={walkMode ? "Walk" : JOURNEY_LABELS[activeStep]}
          stepKey={
            walkMode ? (walk.session ? "walk" : "walk-start") : activeStep
          }
          peek={
            walk.session && showWalk ? (
              <WalkPeek onShowPlanner={() => setShowWalk(false)} />
            ) : walkSetup ? null : (
              peek
            )
          }
          onInsetChange={setMapBottomInset}
        >
          {walk.session && showWalk ? (
            <WalkBody />
          ) : walkSetup ? (
            <WalkStartForm
              picked={walkPicked}
              pickTarget={walkPickTarget}
              onPickTargetChange={setWalkPickTarget}
              tourParking={
                planResult
                  ? {
                      point: planResult.parking.point.coordinates as [
                        number,
                        number,
                      ],
                      label: "The current tour's parking",
                    }
                  : null
              }
              onCancel={() => {
                setWalkSetup(false);
                setWalkPickTarget(null);
                setWalkPicked({ start: null, end: null });
              }}
            />
          ) : (
            body
          )}
        </CommandPanel>
      </div>
      {yourCaches !== null && (
        <YourCachesPanel
          focus={yourCaches}
          onClose={() => setYourCaches(null)}
          batch={importBatch}
          area={freshArea.circle}
          areaLabel={freshArea.panelLabel}
          coverage={coverageQuery.data}
          sync={alSync}
          online={online}
          cachesStillOld={cachesStillOld}
          dataAgeShown={showDataAge}
          onToggleDataAge={() => setShowDataAge(!showDataAge)}
        />
      )}
      {profilePanelOpen && (
        <ProfilePanel
          profile={plannerSettings.savedProfile ?? null}
          initial={plannerSettings.state.profile}
          currentTweaks={plannerSettings.tweaks.values}
          onClose={() => setProfilePanelOpen(false)}
          onSaved={plannerSettings.profileSaved}
          onUseUnsaved={plannerSettings.applyUnsaved}
        />
      )}

      {isAdmin && (
        <AdminToolsPanel
          open={toolsOpen}
          onClose={() => setToolsOpen(false)}
          search={params}
          settings={planSettings}
          showWalkingGraph={showWalkingGraph}
          onShowWalkingGraphChange={setShowWalkingGraph}
          walkingGraphStats={walkingGraphStats}
          selectedCacheIds={selectedCacheIds}
          onSelectionChange={setSelectedCacheIds}
          testRoute={testRoute}
          onTestRouteChange={setTestRoute}
        />
      )}

      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
      <SharedImportDialog />
      {walkImportFor && (
        <ImportWalkDialog
          tour={walkImportFor}
          onClose={() => setWalkImportFor(null)}
          onImported={(created) => {
            if (created.tourCreated) openTour(created.activity.tourId);
          }}
        />
      )}
      <PqReturnCard />

      <footer className="app-footer">
        Map data &copy;{" "}
        <a href="https://www.openstreetmap.org/copyright">
          OpenStreetMap contributors
        </a>
        {analyticsEnabled && (
          <>
            {" · "}
            Cookieless analytics via{" "}
            <a href="https://www.cloudflare.com/web-analytics/">Cloudflare</a>
          </>
        )}
      </footer>
    </div>
  );
}

const NO_WALKS: readonly ActivityDetail[] = [];

/** Human total duration (walking + visit) for the tour peek headline. */
function zoomForRadius(radiusM: number): number {
  if (radiusM <= 1_000) return 14;
  if (radiusM <= 2_500) return 13;
  if (radiusM <= 5_000) return 12;
  if (radiusM <= 10_000) return 11;
  if (radiusM <= 20_000) return 10;
  return 9;
}
