-- Package Adjust: how many rides of a package one ride of this type takes (a beach ride can take 2). A scheduled ride keeps its own copy.
-- A ride type can need its own package: only a package whose default ride type it is can pay for it, and that package pays for nothing else.
ALTER TABLE ride_types
  ADD COLUMN package_adjust int NOT NULL DEFAULT 1 CHECK (package_adjust BETWEEN 1 AND 20),
  ADD COLUMN own_package_only boolean NOT NULL DEFAULT false;
ALTER TABLE occurrences ADD COLUMN package_adjust int NOT NULL DEFAULT 1 CHECK (package_adjust BETWEEN 1 AND 20);

-- Packages: the ride type they are sold for, and expiry only where the club wants it (empty means the rides do not expire).
ALTER TABLE package_types
  ALTER COLUMN valid_days DROP NOT NULL,
  ADD COLUMN default_ride_type_id uuid REFERENCES ride_types(id);
ALTER TABLE rider_packages ALTER COLUMN valid_until DROP NOT NULL;
