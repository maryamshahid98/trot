-- Rider PackageID: RP- and one running number, for packages and single rides alike.
-- A ride not taken from a package gets its number when it is booked, paid or not. The money stays on the booking.
-- IF EXISTS / IF NOT EXISTS: a database that ran the earlier, unmerged numbering already has some of this.
DROP TRIGGER IF EXISTS bookings_office_ride_number ON bookings;
DROP FUNCTION IF EXISTS number_office_ride();
DROP TRIGGER IF EXISTS rider_packages_single_ride_number ON rider_packages;
DROP FUNCTION IF EXISTS number_single_ride();

ALTER TABLE rider_packages ALTER COLUMN number SET DEFAULT ('RP-' || nextval('rider_package_number_seq')::text);
UPDATE rider_packages SET number = regexp_replace(number, '^(RR-)?', 'RP-') WHERE number !~ '^RP-';

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS ride_number text;
UPDATE bookings SET ride_number = regexp_replace(ride_number, '^(RR-)?', 'RP-') WHERE ride_number !~ '^RP-';

CREATE FUNCTION number_booked_ride() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.rider_package_id IS NULL THEN
    NEW.ride_number := 'RP-' || nextval('rider_package_number_seq')::text;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bookings_ride_number BEFORE INSERT ON bookings FOR EACH ROW EXECUTE FUNCTION number_booked_ride();

-- The ones already made, oldest first.
DO $$
DECLARE b record;
BEGIN
  FOR b IN SELECT id FROM bookings WHERE rider_package_id IS NULL AND ride_number IS NULL ORDER BY created_at, id LOOP
    UPDATE bookings SET ride_number = 'RP-' || nextval('rider_package_number_seq')::text WHERE id = b.id;
  END LOOP;
END $$;
