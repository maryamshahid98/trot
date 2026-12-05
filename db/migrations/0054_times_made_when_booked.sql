-- Slots are no longer made months ahead: free times are worked out when someone looks, and a slot is written only when a time is booked.

-- Nothing makes slots any more.
UPDATE arenas SET auto_months = NULL, slots_until = NULL;

-- Slots still to come that nobody is in are taken away. One with a booking that was not cancelled stays.
CREATE TEMP TABLE empty_slots ON COMMIT DROP AS
  SELECT s.id FROM slots s
   WHERE s.open AND lower(s.during) > now()
     AND NOT EXISTS (SELECT 1 FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id WHERE o.slot_id = s.id AND b.status <> 'cancelled');
DELETE FROM horse_assignments a USING occurrences o WHERE o.id = a.occurrence_id AND o.slot_id IN (SELECT id FROM empty_slots) AND o.status = 'published';
UPDATE occurrences SET status = 'cancelled' WHERE slot_id IN (SELECT id FROM empty_slots) AND status = 'published';
UPDATE slots SET open = false WHERE id IN (SELECT id FROM empty_slots);

-- Rides of different lengths may now run over each other in one place, sharing its capacity. A coach is still in one slot at a time.
ALTER TABLE slots DROP CONSTRAINT one_slot_per_arena;

-- A slot never holds more riders than it has places, its place never holds more than its capacity, and nobody rides without a horse.
CREATE OR REPLACE FUNCTION slot_booking_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_slot uuid; v_arena uuid; v_during tstzrange; places int; room int; taken int;
BEGIN
  SELECT slot_id INTO v_slot FROM occurrences WHERE id = NEW.occurrence_id;
  IF v_slot IS NULL OR NEW.status NOT IN ('pending_office_payment', 'confirmed') THEN RETURN NULL; END IF;
  SELECT capacity, arena_id, during INTO places, v_arena, v_during FROM slots WHERE id = v_slot FOR UPDATE;
  SELECT count(*) INTO taken FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
   WHERE o.slot_id = v_slot AND (b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()));
  IF taken > places THEN RAISE EXCEPTION 'SLOT_FULL' USING ERRCODE = 'TR001'; END IF;
  -- The place is locked so two overlapping times cannot both take its last room.
  SELECT max_capacity INTO room FROM arenas WHERE id = v_arena FOR UPDATE;
  SELECT count(*) INTO taken FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
   WHERE o.arena_id = v_arena AND o.status <> 'cancelled' AND o.during && v_during
     AND (b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()));
  IF taken > room THEN RAISE EXCEPTION 'SLOT_FULL' USING ERRCODE = 'TR001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM horse_assignments x WHERE x.occurrence_id = NEW.occurrence_id AND x.rider_id = NEW.rider_id) THEN
    RAISE EXCEPTION 'NO_HORSE_FREE' USING ERRCODE = 'TR002';
  END IF;
  RETURN NULL;
END $$;
