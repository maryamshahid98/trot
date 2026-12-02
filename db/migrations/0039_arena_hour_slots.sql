-- An arena can be open in several parts of the day (for example 08:00 to 11:00, then 17:00 to 20:00). The same slots apply every day.
-- A session must fit inside one slot. An arena with no slots has no limit.
CREATE TABLE arena_hours (
  arena_id uuid NOT NULL REFERENCES arenas(id),
  opens_at time NOT NULL,
  closes_at time NOT NULL,
  PRIMARY KEY (arena_id, opens_at),
  CONSTRAINT arena_slot_order CHECK (opens_at < closes_at)
);
ALTER TABLE arena_hours ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON arena_hours USING (EXISTS (SELECT 1 FROM arenas p WHERE p.id = arena_hours.arena_id));
-- What was set before becomes the arena's one slot.
INSERT INTO arena_hours (arena_id, opens_at, closes_at) SELECT id, opens_at, closes_at FROM arenas WHERE opens_at IS NOT NULL AND closes_at IS NOT NULL;
ALTER TABLE arenas DROP COLUMN opens_at, DROP COLUMN closes_at;
