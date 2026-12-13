-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- Walked activities (FR-A2, ADR-0044): every imported walk belongs to a saved
-- tour. A walk that matches none of the user's tours creates one from the walk
-- itself — an "ad hoc" tour. `origin` tells the two apart, so the list can mark
-- them and withdrawing the walks consent can delete the ad hoc ones with the
-- walks (they are made of walk data).
--
-- No index: the column is only read per row, and filtered inside the owner's
-- rows that tours_owner_idx already narrows to.

-- Up Migration

ALTER TABLE tours
  ADD COLUMN origin TEXT NOT NULL DEFAULT 'planned'
    CHECK (origin IN ('planned', 'adhoc'));

-- Down Migration

ALTER TABLE tours DROP COLUMN IF EXISTS origin;
