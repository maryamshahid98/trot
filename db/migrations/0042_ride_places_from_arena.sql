-- The places of a ride are the places of the arena it runs in (one for each horse it can take out at once), so a ride type no longer has a number of riders of its own.
ALTER TABLE ride_types DROP COLUMN capacity;
