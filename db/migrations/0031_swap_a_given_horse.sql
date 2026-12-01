-- Remembers which horses a booking gave by itself, so staff can give the rider another one in a single step.
ALTER TABLE horse_assignments ADD COLUMN auto_given boolean NOT NULL DEFAULT false;

UPDATE horse_assignments h SET auto_given = true
 WHERE h.rider_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM audit_log l WHERE l.entity_id = h.id::text AND l.action = 'horse.assign' AND l.detail->>'riderId' IS NULL);

CREATE OR REPLACE FUNCTION booking_horse() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.status = 'cancelled' OR NEW.occurrence_id <> OLD.occurrence_id OR NEW.rider_id <> OLD.rider_id) THEN
    UPDATE horse_assignments SET rider_id = NULL, auto_given = false WHERE occurrence_id = OLD.occurrence_id AND rider_id = OLD.rider_id;
  END IF;
  IF NEW.status IN ('pending_office_payment', 'confirmed')
     AND NOT EXISTS (SELECT 1 FROM horse_assignments x WHERE x.occurrence_id = NEW.occurrence_id AND x.rider_id = NEW.rider_id) THEN
    UPDATE horse_assignments SET rider_id = NEW.rider_id, auto_given = true
     WHERE id = (SELECT f.assignment_id FROM free_horses(NEW.occurrence_id, NEW.rider_id) f LIMIT 1);
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION rider_horses_after_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k record;
BEGIN
  FOR k IN SELECT b.occurrence_id FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
            WHERE b.rider_id = NEW.id AND b.status IN ('pending_office_payment', 'confirmed') AND lower(o.during) > now()
              AND NOT EXISTS (SELECT 1 FROM horse_assignments x WHERE x.occurrence_id = b.occurrence_id AND x.rider_id = NEW.id)
            ORDER BY lower(o.during) LOOP
    UPDATE horse_assignments SET rider_id = NEW.id, auto_given = true
     WHERE id = (SELECT f.assignment_id FROM free_horses(k.occurrence_id, NEW.id) f LIMIT 1);
  END LOOP;
  RETURN NULL;
END $$;
