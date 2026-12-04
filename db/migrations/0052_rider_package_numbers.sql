-- Rider PackageID: a short number staff can read out, like booking and receipt numbers. Packages already sold get one too.
CREATE SEQUENCE rider_package_number_seq START 1001;
GRANT USAGE, SELECT ON SEQUENCE rider_package_number_seq TO trot_app;
ALTER TABLE rider_packages ADD COLUMN number text NOT NULL DEFAULT ('RP-' || nextval('rider_package_number_seq')::text);
CREATE UNIQUE INDEX rider_packages_number ON rider_packages (number);
