-- A ride paid on its own at the office has no rider package behind it, so the booking carries its own RR- number,
-- from the same running count as every other purchase number. Payments are unchanged.
ALTER TABLE bookings ADD COLUMN ride_number text;

CREATE FUNCTION number_office_ride() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.rider_package_id IS NULL THEN
    NEW.ride_number := 'RR-' || nextval('rider_package_number_seq')::text;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bookings_office_ride_number BEFORE INSERT ON bookings FOR EACH ROW EXECUTE FUNCTION number_office_ride();

-- The ones already made, oldest first.
DO $$
DECLARE b record;
BEGIN
  FOR b IN SELECT id FROM bookings WHERE rider_package_id IS NULL ORDER BY created_at, id LOOP
    UPDATE bookings SET ride_number = 'RR-' || nextval('rider_package_number_seq')::text WHERE id = b.id;
  END LOOP;
END $$;
