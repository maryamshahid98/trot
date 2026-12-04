-- Installments: a package can be paid in parts, and its rides unlock as the money comes in. Also a discount on a package and on a sale.
ALTER TABLE package_types ADD COLUMN discount_minor int NOT NULL DEFAULT 0 CHECK (discount_minor >= 0);
ALTER TABLE package_types ADD CONSTRAINT discount_within_price CHECK (discount_minor <= price_minor);

-- What one sale charged: the price, the discount given, and what the family pays.
ALTER TABLE rider_packages
  ADD COLUMN price_minor int NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  ADD COLUMN discount_minor int NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  ADD COLUMN total_minor int NOT NULL DEFAULT 0 CHECK (total_minor >= 0);
-- Packages sold before this were paid in full when sold.
UPDATE rider_packages rp SET total_minor = s.n, price_minor = s.n
  FROM (SELECT for_rider_package_id AS id, sum(amount_minor)::int AS n FROM receipts WHERE for_rider_package_id IS NOT NULL GROUP BY for_rider_package_id) s
 WHERE rp.id = s.id;
