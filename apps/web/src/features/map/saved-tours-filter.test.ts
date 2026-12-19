// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from "vitest";
import type { SavedTourFootprint } from "@gctp/shared/tours";
import {
  filterFootprints,
  readSavedToursFilter,
  writeSavedToursFilter,
} from "./saved-tours-filter.js";

const tour = (name: string, walkCount: number): SavedTourFootprint => ({
  id: "00000000-0000-4000-8000-000000000001",
  name,
  geometry: {
    type: "LineString",
    coordinates: [
      [5.6, 52.0],
      [5.61, 52.01],
    ],
  },
  cacheIds: [],
  walkCount,
});

describe("saved-tours map filter", () => {
  beforeEach(() => localStorage.clear());

  const todo = tour("To do", 0);
  const once = tour("Walked once", 1);
  const twice = tour("Walked twice", 2);
  const all = [todo, once, twice];

  it("keeps every tour, only the unwalked, or only the walked ones", () => {
    expect(filterFootprints(all, "all")).toBe(all);
    expect(filterFootprints(all, "not-walked")).toEqual([todo]);
    expect(filterFootprints(all, "walked")).toEqual([once, twice]);
  });

  it("defaults to all and remembers the choice on this device", () => {
    expect(readSavedToursFilter()).toBe("all");
    writeSavedToursFilter("walked");
    expect(readSavedToursFilter()).toBe("walked");
    writeSavedToursFilter("all");
    expect(localStorage.getItem("gctp:saved-tours-filter")).toBeNull();
  });

  it("ignores an unknown stored value", () => {
    localStorage.setItem("gctp:saved-tours-filter", "bogus");
    expect(readSavedToursFilter()).toBe("all");
  });
});
