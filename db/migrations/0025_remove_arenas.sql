-- A club can remove an arena it no longer uses. Past sessions and incidents still name it, so the row is kept and marked
-- instead of being deleted.
ALTER TABLE arenas ADD COLUMN removed_at timestamptz;
