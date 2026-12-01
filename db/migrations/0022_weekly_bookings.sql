-- Weekly bookings made together share a series id, so they can be cancelled, moved or paid for together.
ALTER TABLE bookings
  ADD COLUMN series_id uuid,
  -- When a family chooses to pay at each session, the place is held until that session ends instead of for the short office hold.
  ADD COLUMN pay_at_session boolean NOT NULL DEFAULT false;
CREATE INDEX bookings_series ON bookings (series_id) WHERE series_id IS NOT NULL;
ALTER TABLE waitlist_entries ADD COLUMN series_id uuid;
