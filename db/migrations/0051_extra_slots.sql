-- A slot added by hand (a one-off, or outdoors) is outside the arena's timings on purpose: saving the timings leaves it alone.
ALTER TABLE slots ADD COLUMN extra boolean NOT NULL DEFAULT false;
