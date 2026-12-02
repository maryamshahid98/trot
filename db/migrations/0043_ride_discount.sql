-- A ride type has a discount in per cent, taken off its price when a ride is scheduled, in place of dated rates.
ALTER TABLE ride_types ADD COLUMN discount_percent int NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100);
DROP TABLE ride_rates;
