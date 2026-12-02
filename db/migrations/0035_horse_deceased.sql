-- A horse that has died is a final status, like retired, but it says what happened.
-- The new value is only added here: nothing in this file uses it (a new enum value cannot be used in the same transaction).
ALTER TYPE horse_status ADD VALUE IF NOT EXISTS 'deceased';
