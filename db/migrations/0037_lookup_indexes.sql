-- Indexes for the lookups the screens and the booking rules make all day. Found when a test with about 2,000 bookings showed the bookings table
-- being read in full thousands of times (every roster, headcount and rider history), and the receipts table once for every booking on the
-- "unpaid / refunds due" list. Cheap now, and they stop those from getting slower with every month of use.

-- Bookings: a class's roster and headcount, a rider's history, and the lists by status.
CREATE INDEX IF NOT EXISTS bookings_by_occurrence ON bookings (occurrence_id);
CREATE INDEX IF NOT EXISTS bookings_by_rider ON bookings (rider_id);
CREATE INDEX IF NOT EXISTS bookings_by_branch_status ON bookings (branch_id, status);

-- Money: what was paid for a booking or a package, and what was given back against a receipt.
CREATE INDEX IF NOT EXISTS receipts_by_booking ON receipts (for_booking_id) WHERE for_booking_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS receipts_by_package ON receipts (for_rider_package_id) WHERE for_rider_package_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS receipts_by_rider ON receipts (rider_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS adjustments_by_receipt ON financial_adjustments (receipt_id);
CREATE INDEX IF NOT EXISTS invoice_lines_by_invoice ON invoice_lines (invoice_id);
CREATE INDEX IF NOT EXISTS package_ledger_by_booking ON package_ledger (booking_id) WHERE booking_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS rider_packages_by_rider ON rider_packages (rider_id);

-- People and places.
CREATE INDEX IF NOT EXISTS waitlist_by_occurrence ON waitlist_entries (occurrence_id, status);
CREATE INDEX IF NOT EXISTS waitlist_by_rider ON waitlist_entries (rider_id);
CREATE INDEX IF NOT EXISTS guardian_riders_by_rider ON guardian_riders (rider_id);
CREATE INDEX IF NOT EXISTS account_branches_by_branch ON account_branches (branch_id);
CREATE INDEX IF NOT EXISTS horses_by_branch ON horses (branch_id);
CREATE INDEX IF NOT EXISTS horse_assignments_by_occurrence ON horse_assignments (occurrence_id);
CREATE INDEX IF NOT EXISTS riders_by_branch_name ON riders (branch_id, lower(full_name));

-- The audit log only ever grows. Its screens filter by what was changed, by branch and by time.
CREATE INDEX IF NOT EXISTS audit_by_entity ON audit_log (entity, entity_id, id DESC);
CREATE INDEX IF NOT EXISTS audit_by_branch ON audit_log (branch_id, id DESC);
