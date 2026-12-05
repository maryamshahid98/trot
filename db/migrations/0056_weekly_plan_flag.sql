-- "Weekly" is said only of bookings made as a weekly arrangement (Weekly plan, or a class booked week after week),
-- not of any dates that happen to be booked together. series_id still groups those, for cancelling and paying them at once.
ALTER TABLE bookings ADD COLUMN weekly boolean NOT NULL DEFAULT false;
-- Bookings already made cannot be told apart, so they keep the label they have.
UPDATE bookings SET weekly = true WHERE series_id IS NOT NULL;
