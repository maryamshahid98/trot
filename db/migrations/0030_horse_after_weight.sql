-- A rider whose weight was not known could not be given most horses. Once it (or the level, or birth date) is recorded,
-- their coming bookings that still have no horse get one.
CREATE FUNCTION rider_horses_after_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k record;
BEGIN
  FOR k IN SELECT b.occurrence_id FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
            WHERE b.rider_id = NEW.id AND b.status IN ('pending_office_payment', 'confirmed') AND lower(o.during) > now()
              AND NOT EXISTS (SELECT 1 FROM horse_assignments x WHERE x.occurrence_id = b.occurrence_id AND x.rider_id = NEW.id)
            ORDER BY lower(o.during) LOOP
    UPDATE horse_assignments SET rider_id = NEW.id WHERE id = (SELECT f.assignment_id FROM free_horses(k.occurrence_id, NEW.id) f LIMIT 1);
  END LOOP;
  RETURN NULL;
END $$;

CREATE TRIGGER riders_horses AFTER UPDATE OF weight_kg, level, date_of_birth ON riders
  FOR EACH ROW EXECUTE FUNCTION rider_horses_after_change();
