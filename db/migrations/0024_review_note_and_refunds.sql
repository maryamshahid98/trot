-- Why a booking was not approved, so the family can read it online.
-- And a recorded decision that nothing is returned on a cancelled booking that had been paid, so it leaves the "refunds due" list.
ALTER TABLE bookings
  ADD COLUMN review_note text,
  ADD COLUMN no_refund_reason text;
