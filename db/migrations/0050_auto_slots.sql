-- Slots made from an arena's timings, kept a chosen number of months ahead. NULL months: the club opens that arena's slots itself.
ALTER TABLE arenas
  ADD COLUMN auto_months int CHECK (auto_months IN (1, 2, 3, 6, 12)),
  ADD COLUMN slot_minutes int NOT NULL DEFAULT 60 CHECK (slot_minutes BETWEEN 15 AND 600),
  ADD COLUMN slot_weekdays int[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
  -- The last day slots have been made for. Days up to here are not made again, so what staff removed stays removed.
  ADD COLUMN slots_until date,
  -- The day the present timings take effect. Slots before it follow the old ones.
  ADD COLUMN hours_from date;

-- A slot staff closed or cancelled themselves is not made again when the timings are saved.
ALTER TABLE slots ADD COLUMN closed_by_hand boolean NOT NULL DEFAULT false;
