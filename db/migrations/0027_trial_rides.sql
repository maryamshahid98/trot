-- A trial ride lets someone try before choosing a package: it may run in any arena, takes that arena's level, and a rider
-- gets one. The club can tick or untick this on any ride type.
ALTER TABLE ride_types ADD COLUMN trial boolean NOT NULL DEFAULT false;
UPDATE ride_types SET trial = true WHERE lower(btrim(name)) = 'trial ride';
