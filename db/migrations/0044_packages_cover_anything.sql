-- A package no longer says which kinds of class, which rides or which arenas it covers. It pays for any class or ride inside its level and time-of-day limits.
ALTER TABLE package_types DROP COLUMN class_formats, DROP COLUMN ride_type_ids, DROP COLUMN arena_ids;
