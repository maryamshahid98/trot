-- What makes a trial ride special is ticked on the ride type itself: it may run in any arena at that arena's level.
ALTER TABLE ride_types ADD COLUMN any_arena boolean NOT NULL DEFAULT false;
UPDATE ride_types SET any_arena = trial;
