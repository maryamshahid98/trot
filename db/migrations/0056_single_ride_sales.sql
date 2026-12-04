-- A single ride is sold as a rider package of its own. Its price-list row is made by the sale, one for each ride type and
-- number of rides it takes (Package Adjust), and is never shown on the price list.
ALTER TABLE package_types ADD COLUMN single_ride_type_id uuid REFERENCES ride_types(id);
CREATE UNIQUE INDEX package_types_single_ride ON package_types (single_ride_type_id, classes) WHERE single_ride_type_id IS NOT NULL;
