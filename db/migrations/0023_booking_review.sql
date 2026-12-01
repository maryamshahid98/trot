-- A rider whose papers are sent but not yet checked can hold a place "in review" until staff approve or reject it.
-- The booking stays pending, with hold_expires_at saying when the place is released.
ALTER TABLE bookings ADD COLUMN in_review boolean NOT NULL DEFAULT false;
CREATE INDEX bookings_in_review ON bookings (branch_id, created_at) WHERE in_review AND status = 'pending_office_payment';
