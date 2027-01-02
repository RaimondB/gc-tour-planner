// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAccountState } from "../../lib/persistent-state.js";

const SHOWS = ["all", "done", "todo", "update", "map"] as const;
/** Which tours the list shows: "update" needs an update, "map" has an offline map. */
export type Show = (typeof SHOWS)[number];
export type Sort = "recent" | "nearest";

/**
 * A choice in the address of `/tours`, which wins from the remembered one when
 * the page opens. Old links have `walked` or `update`; saving a new tour asks for
 * `show=all`, so that it is in sight.
 */
export interface ToursSearch {
  walked?: "yes" | "no";
  update?: 1;
  show?: "all";
}

export const toursSearch = (
  search: Readonly<Record<string, unknown>>,
): ToursSearch => ({
  ...(search.walked === "yes" || search.walked === "no"
    ? { walked: search.walked }
    : {}),
  ...(search.update === 1 || search.update === "1" ? { update: 1 } : {}),
  ...(search.show === "all" ? { show: "all" } : {}),
});

function asked({ walked, update, show }: ToursSearch): Show | undefined {
  if (show) return show;
  if (update) return "update";
  if (walked) return walked === "yes" ? "done" : "todo";
  return undefined;
}

/**
 * Sort and Show of My Tours, as the account left them in this browser (FR-P2).
 * `counts`: how many tours each choice has, once known.
 */
export function useListChoice(
  counts: Readonly<Record<Show, number | undefined>> | undefined,
): {
  sort: Sort;
  show: Show;
  setSort: (sort: Sort) => void;
  setShow: (show: Show) => void;
} {
  const [stored, setStored] = useAccountState<{ sort: Sort; show: Show }>(
    "tours-list",
    { sort: "recent", show: "all" },
  );
  const setSort = useCallback(
    (sort: Sort) => setStored((was) => ({ ...was, sort })),
    [setStored],
  );
  const setShow = useCallback(
    (show: Show) => setStored((was) => ({ ...was, show })),
    [setStored],
  );
  // Another version of the app may have stored something else.
  const sort = stored.sort === "nearest" ? "nearest" : "recent";
  const show = SHOWS.includes(stored.show) ? stored.show : "all";

  const navigate = useNavigate();
  const address = asked(useSearch({ strict: false }) as ToursSearch);
  const [opening, setOpening] = useState(true);
  if (opening && address) {
    setOpening(false);
    setShow(address);
  } else if (opening && counts?.[show] !== undefined) {
    setOpening(false);
    // An empty page would look as if the tours are gone. Later, with the page
    // open, the user sees the last one go, and the choice stays.
    if (counts[show] === 0) setShow("all");
  }
  // From here the choice is remembered; an address would undo it at a reload.
  useEffect(() => {
    if (address) void navigate({ to: "/tours", search: {}, replace: true });
  }, [address, navigate]);

  // Until it is known whether the choice has tours.
  return { sort, show: opening ? "all" : show, setSort, setShow };
}
