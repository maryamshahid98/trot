-- An arena can have several coaches. A session in that arena is led by one of them. An arena with none can be led by any coach.
CREATE TABLE arena_coaches (
  arena_id uuid NOT NULL REFERENCES arenas(id) ON DELETE CASCADE,
  coach_id uuid NOT NULL REFERENCES accounts(id),
  PRIMARY KEY (arena_id, coach_id)
);
CREATE INDEX arena_coaches_by_coach ON arena_coaches (coach_id);
ALTER TABLE arena_coaches ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON arena_coaches USING (EXISTS (SELECT 1 FROM arenas p WHERE p.id = arena_coaches.arena_id));
-- The coach an arena had becomes its first coach.
INSERT INTO arena_coaches (arena_id, coach_id) SELECT id, coach_id FROM arenas WHERE coach_id IS NOT NULL;
ALTER TABLE arenas DROP COLUMN coach_id;
