-- A package belongs to the rider it was sold to (it is no longer shared by a family), and it has no time-of-day window.
ALTER TABLE package_types DROP COLUMN family, DROP COLUMN from_time, DROP COLUMN to_time;
