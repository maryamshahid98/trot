-- At the club's request, nobody needs a waiver or a medical form to book for now. This is the club's own booking rule, so
-- a manager can switch either one back on under Administration, Booking rules.
UPDATE branches SET policy = policy || '{"requireMedicalForm": false, "requireWaiver": false}'::jsonb;
