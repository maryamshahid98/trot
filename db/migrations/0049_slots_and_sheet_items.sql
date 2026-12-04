-- Open slots, and the remaining items of the club's sheet.
-- A slot is a time the club opens in an arena (or at an outdoor place) with a coach. The ride type is chosen when booking: the first booking of a
-- ride type in a slot makes that ride (an ordinary row in occurrences, tied to the slot), so payments, invoices, check-in and reports work as before.

-- Ride types: in an arena (any, or the ones listed) or outdoors, where a location and a number of riders may be given.
ALTER TABLE ride_types
  ADD COLUMN in_arena boolean NOT NULL DEFAULT true,
  ADD COLUMN location text,
  ADD COLUMN outdoor_capacity int CHECK (outdoor_capacity BETWEEN 1 AND 100);
CREATE TABLE ride_type_arenas (
  ride_type_id uuid NOT NULL REFERENCES ride_types(id) ON DELETE CASCADE,
  arena_id uuid NOT NULL REFERENCES arenas(id),
  PRIMARY KEY (ride_type_id, arena_id)
);
ALTER TABLE ride_type_arenas ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON ride_type_arenas USING (EXISTS (SELECT 1 FROM ride_types p WHERE p.id = ride_type_arenas.ride_type_id));
GRANT SELECT, INSERT, DELETE ON ride_type_arenas TO trot_app;
INSERT INTO ride_type_arenas (ride_type_id, arena_id) SELECT id, arena_id FROM ride_types WHERE arena_id IS NOT NULL AND NOT any_arena;

-- Arenas can be switched off. An outdoor place is kept as a row marked off_site, so a ride there has a place like any other.
ALTER TABLE arenas
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD COLUMN off_site boolean NOT NULL DEFAULT false;

CREATE TABLE slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  arena_id uuid NOT NULL REFERENCES arenas(id),
  coach_id uuid NOT NULL REFERENCES accounts(id),
  during tstzrange NOT NULL CHECK (NOT isempty(during) AND lower_inc(during) AND NOT upper_inc(during)),
  capacity int NOT NULL CHECK (capacity >= 1),
  open boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT one_slot_per_arena EXCLUDE USING gist (arena_id WITH =, during WITH &&) WHERE (open),
  CONSTRAINT one_slot_per_coach EXCLUDE USING gist (coach_id WITH =, during WITH &&) WHERE (open)
);
CREATE INDEX slots_by_branch_time ON slots USING gist (branch_id, during);
ALTER TABLE slots ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON slots USING (branch_id = ANY (app_branch_ids()));
GRANT SELECT, INSERT, UPDATE ON slots TO trot_app;
ALTER TABLE occurrences ADD COLUMN slot_id uuid REFERENCES slots(id);
CREATE INDEX occurrences_by_slot ON occurrences (slot_id) WHERE slot_id IS NOT NULL;

-- Whatever the code does: a slot never holds more riders than it has places, and nobody is booked into it without a horse.
-- The trigger's name sorts after bookings_horse, which gives the horse, so it sees the result.
CREATE FUNCTION slot_booking_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_slot uuid; places int; taken int;
BEGIN
  SELECT slot_id INTO v_slot FROM occurrences WHERE id = NEW.occurrence_id;
  IF v_slot IS NULL OR NEW.status NOT IN ('pending_office_payment', 'confirmed') THEN RETURN NULL; END IF;
  SELECT capacity INTO places FROM slots WHERE id = v_slot FOR UPDATE;
  SELECT count(*) INTO taken FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
   WHERE o.slot_id = v_slot AND (b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()));
  IF taken > places THEN RAISE EXCEPTION 'SLOT_FULL' USING ERRCODE = 'TR001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM horse_assignments x WHERE x.occurrence_id = NEW.occurrence_id AND x.rider_id = NEW.rider_id) THEN
    RAISE EXCEPTION 'NO_HORSE_FREE' USING ERRCODE = 'TR002';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER bookings_slot_guard AFTER INSERT OR UPDATE OF occurrence_id ON bookings FOR EACH ROW EXECUTE FUNCTION slot_booking_guard();

-- A cancelled booking frees its horse for the other rides of that time.
CREATE FUNCTION slot_horse_release() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM horse_assignments a USING occurrences o
   WHERE o.id = NEW.occurrence_id AND o.slot_id IS NOT NULL AND a.occurrence_id = o.id AND a.rider_id IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER bookings_slot_release AFTER UPDATE OF status ON bookings
  FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status <> 'cancelled') EXECUTE FUNCTION slot_horse_release();

-- Where the club is.
ALTER TABLE branches ADD COLUMN location text;

-- The club's own names for the three skill levels.
CREATE TABLE skill_level_names (
  branch_id uuid NOT NULL REFERENCES branches(id),
  level level NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  PRIMARY KEY (branch_id, level)
);
ALTER TABLE skill_level_names ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON skill_level_names USING (branch_id = ANY (app_branch_ids()));
GRANT SELECT, INSERT, UPDATE, DELETE ON skill_level_names TO trot_app;

-- Family members may share a mobile number. Staff numbers, and every email, stay one per account.
ALTER TABLE accounts DROP CONSTRAINT accounts_phone_key;
CREATE UNIQUE INDEX accounts_staff_phone_key ON accounts (phone) WHERE phone IS NOT NULL AND role <> 'customer';
CREATE INDEX accounts_by_phone ON accounts (phone) WHERE phone IS NOT NULL;
