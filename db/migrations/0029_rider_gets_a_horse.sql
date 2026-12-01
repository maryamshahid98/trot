-- Booking a session gives the rider one of its free horses, and cancelling frees it again. It is done here, where every
-- way of booking, cancelling or moving a booking passes.

-- The session's horses that nobody has yet and that this rider may ride (level, weight and age), in the order they are given.
CREATE FUNCTION free_horses(p_occurrence uuid, p_rider uuid)
RETURNS TABLE (assignment_id uuid, horse_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a.id, h.name
    FROM horse_assignments a
    JOIN horses h ON h.id = a.horse_id
    JOIN occurrences o ON o.id = a.occurrence_id
    JOIN riders r ON r.id = p_rider AND r.branch_id = o.branch_id
   WHERE a.occurrence_id = p_occurrence AND a.rider_id IS NULL AND h.status = 'available'
     AND r.level = ANY (h.suitable_levels)
     -- an unknown weight cannot be assumed to be safe
     AND (h.max_rider_weight_kg IS NULL OR r.weight_kg <= h.max_rider_weight_kg)
     AND (h.min_rider_age IS NULL OR extract(year FROM age(lower(o.during), r.date_of_birth)) >= h.min_rider_age)
   ORDER BY h.name, a.id
$$;

CREATE FUNCTION booking_horse() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.status = 'cancelled' OR NEW.occurrence_id <> OLD.occurrence_id OR NEW.rider_id <> OLD.rider_id) THEN
    UPDATE horse_assignments SET rider_id = NULL WHERE occurrence_id = OLD.occurrence_id AND rider_id = OLD.rider_id;
  END IF;
  IF NEW.status IN ('pending_office_payment', 'confirmed')
     AND NOT EXISTS (SELECT 1 FROM horse_assignments x WHERE x.occurrence_id = NEW.occurrence_id AND x.rider_id = NEW.rider_id) THEN
    UPDATE horse_assignments SET rider_id = NEW.rider_id
     WHERE id = (SELECT f.assignment_id FROM free_horses(NEW.occurrence_id, NEW.rider_id) f LIMIT 1);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER bookings_horse AFTER INSERT OR UPDATE OF status, occurrence_id, rider_id ON bookings
  FOR EACH ROW EXECUTE FUNCTION booking_horse();

-- Bookings already made for coming sessions get their horse too.
DO $$
DECLARE k record;
BEGIN
  FOR k IN SELECT b.occurrence_id, b.rider_id FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
            WHERE b.status IN ('pending_office_payment', 'confirmed') AND lower(o.during) > now() ORDER BY b.created_at LOOP
    IF NOT EXISTS (SELECT 1 FROM horse_assignments x WHERE x.occurrence_id = k.occurrence_id AND x.rider_id = k.rider_id) THEN
      UPDATE horse_assignments SET rider_id = k.rider_id WHERE id = (SELECT f.assignment_id FROM free_horses(k.occurrence_id, k.rider_id) f LIMIT 1);
    END IF;
  END LOOP;
END $$;
