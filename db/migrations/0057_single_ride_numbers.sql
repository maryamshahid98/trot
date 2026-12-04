-- A single ride is numbered RR- and a package RP-, from the one running count, so each says what was bought.
CREATE FUNCTION number_single_ride() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM package_types pt WHERE pt.id = NEW.package_type_id AND pt.single_ride_type_id IS NOT NULL) THEN
    NEW.number := regexp_replace(NEW.number, '^RP-', 'RR-');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rider_packages_single_ride_number BEFORE INSERT ON rider_packages FOR EACH ROW EXECUTE FUNCTION number_single_ride();

UPDATE rider_packages rp SET number = regexp_replace(rp.number, '^RP-', 'RR-')
  FROM package_types pt WHERE pt.id = rp.package_type_id AND pt.single_ride_type_id IS NOT NULL;
