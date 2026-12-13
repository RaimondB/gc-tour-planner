// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, type JSX } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AdventureLabCoverage } from "@gctp/shared/adventure-labs";
import { fetchLatestImport } from "../../lib/api.js";
import { SlideInPanel } from "../shell/SlideInPanel.js";
import { UploadDropzone } from "../upload/UploadDropzone.js";
import type { ImportBatch } from "../upload/use-import-batch.js";
import { AdventureLabsSection } from "./AdventureLabsSection.js";
import { ageDays } from "./freshness.js";
import type { AlSync, AreaCircle } from "./use-al-sync.js";

export type YourCachesSection = "caches" | "labs";

const dateFmt = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});

/**
 * "Your caches" (FR-I22, ADR-0049): importing and updating, apart from the
 * planning journey. Caches: Pocket Query / GPX upload and the latest import.
 * Adventure Labs: update the area being planned.
 */
export function YourCachesPanel({
  focus,
  onClose,
  batch,
  area,
  areaLabel,
  coverage,
  sync,
  online,
  cachesStillOld,
  dataAgeShown,
  onToggleDataAge,
}: {
  /** The section to scroll to on open. */
  focus: YourCachesSection;
  onClose: () => void;
  batch: ImportBatch;
  area: AreaCircle;
  areaLabel: string;
  coverage: AdventureLabCoverage | undefined;
  sync: AlSync;
  online: boolean;
  /** See {@link AdventureLabsSection}. */
  cachesStillOld: string | null;
  /** Whether the data-age map overlay is on. */
  dataAgeShown: boolean;
  onToggleDataAge: () => void;
}): JSX.Element {
  const latest = useQuery({
    queryKey: ["latest-import"],
    queryFn: fetchLatestImport,
    enabled: online,
  });
  const labsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus === "labs") labsRef.current?.scrollIntoView({ block: "start" });
  }, [focus]);

  const l = latest.data;
  const now = new Date();
  return (
    <SlideInPanel title="Your caches" onRequestClose={onClose}>
      <section className="your-caches__section" aria-label="Caches">
        <h3>Caches</h3>
        {l ? (
          <p className="your-caches__status">
            Last import: <strong>{l.filename}</strong>,{" "}
            {ageDays(l.uploadedAt, now) === 0
              ? "today"
              : `${ageDays(l.uploadedAt, now)} days ago`}
            {l.exportedAt
              ? ` (Pocket Query of ${dateFmt.format(new Date(l.exportedAt))})`
              : ""}{" "}
            · {l.cacheCount} caches
          </p>
        ) : latest.isSuccess ? (
          <p className="your-caches__status">
            No caches yet. Download a Pocket Query from geocaching.com and
            import it here.
          </p>
        ) : null}
        <button
          type="button"
          className="link-button your-caches__data-age"
          onClick={onToggleDataAge}
          aria-pressed={dataAgeShown}
        >
          {dataAgeShown
            ? "Hide data age on the map"
            : "Show where cache data is old on the map"}
        </button>
        <UploadDropzone batch={batch} />
      </section>
      <div ref={labsRef}>
        <AdventureLabsSection
          area={area}
          areaLabel={areaLabel}
          coverage={coverage}
          sync={sync}
          online={online}
          cachesStillOld={cachesStillOld}
        />
      </div>
    </SlideInPanel>
  );
}
