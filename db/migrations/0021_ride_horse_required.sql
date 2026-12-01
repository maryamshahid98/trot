-- Nobody rides without a horse, so every ride needs one assigned before it is published or booked (RIDE-003, RIDE-006).
UPDATE ride_types SET horse_required = true WHERE NOT horse_required;
ALTER TABLE ride_types
  ALTER COLUMN horse_required SET DEFAULT true,
  ADD CONSTRAINT ride_type_needs_horse CHECK (horse_required);

-- Rides still to be run take the rule too. Finished and cancelled rides keep what they were scheduled with.
UPDATE occurrences SET horse_required = true
 WHERE format = 'ride' AND status IN ('draft', 'published', 'in_progress') AND NOT horse_required;
