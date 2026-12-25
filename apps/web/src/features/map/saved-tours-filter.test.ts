// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from "vitest";
import type { SavedTourFootprint } from "@gctp/shared/tours";
import { setCurrentAccount } from "../../lib/account-storage.js";
import {
  filterFootprints,
  readSavedToursFilter,
  writeSavedToursFilter,
} from "./saved-tours-filter.js";

const tour = (
  name: string,
  walkCount: number,
  finds: { foundCount: number; stillToFind: number } = {
    foundCount: 0,
    stillToFind: 3,
  },
): SavedTourFootprint => ({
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
  unavailableCaches: [],
  ...finds,
});

describe("saved-tours map filter", () => {
  beforeEach(() => {
    localStorage.clear();
    setCurrentAccount("anna");
  });

  const todo = tour("To do", 0);
  const once = tour("Walked once", 1);
  const twice = tour("Walked twice", 2);
  const allFound = tour("All found", 0, { foundCount: 3, stillToFind: 0 });
  const some = tour("Some found", 0, { foundCount: 2, stillToFind: 1 });
  const all = [todo, once, twice, allFound, some];

  it("keeps every tour, only the ones to do, or only the done ones (walked or all found)", () => {
    expect(filterFootprints(all, "all")).toBe(all);
    expect(filterFootprints(all, "todo")).toEqual([todo, some]);
    expect(filterFootprints(all, "done")).toEqual([once, twice, allFound]);
  });

  it("defaults to all and remembers the choice on this device", () => {
    expect(readSavedToursFilter()).toBe("all");
    writeSavedToursFilter("done");
    expect(readSavedToursFilter()).toBe("done");
    writeSavedToursFilter("all");
    expect(
      localStorage.getItem("gctp:account:anna:saved-tours-filter"),
    ).toBeNull();
  });

  it("ignores an unknown stored value", () => {
    localStorage.setItem("gctp:account:anna:saved-tours-filter", "bogus");
    expect(readSavedToursFilter()).toBe("all");
  });
});
