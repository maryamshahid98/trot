-- The rides a package pays for: none listed means any ride (except one that needs its own package), otherwise only those listed.
ALTER TABLE package_types ADD COLUMN covers_ride_type_ids uuid[] NOT NULL DEFAULT '{}';
-- A package that already names one ride keeps paying for that one. The old column is left as it is and no longer read.
UPDATE package_types SET covers_ride_type_ids = ARRAY[default_ride_type_id] WHERE default_ride_type_id IS NOT NULL;
