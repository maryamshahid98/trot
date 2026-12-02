-- A horse can work at several levels (a beginner and intermediate horse), and can be limited to certain types of ride (beach, desert).

-- The horse's levels, in place of its one level. A horse keeps the levels it was recorded with. A horse whose one level has settings of
-- its own (Administration, Horse levels) takes just that level, because those settings fixed which riders it carries.
ALTER TABLE horses ADD COLUMN levels level[] NOT NULL DEFAULT '{}';
UPDATE horses h SET levels = ARRAY(
  SELECT x FROM unnest(
    CASE WHEN h.level IS NOT NULL AND (cardinality(h.suitable_levels) = 0 OR EXISTS (SELECT 1 FROM horse_levels l WHERE l.branch_id = h.branch_id AND l.level = h.level))
         THEN ARRAY[h.level] ELSE h.suitable_levels END) AS x
  ORDER BY x);
ALTER TABLE horses DROP COLUMN level;

-- The ride types a horse is approved for. A horse with none listed can do any ride, so horses and rides already in place keep working.
CREATE TABLE horse_ride_types (
  horse_id uuid NOT NULL REFERENCES horses(id) ON DELETE CASCADE,
  ride_type_id uuid NOT NULL REFERENCES ride_types(id),
  PRIMARY KEY (horse_id, ride_type_id)
);
CREATE INDEX horse_ride_types_by_type ON horse_ride_types (ride_type_id);
ALTER TABLE horse_ride_types ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON horse_ride_types USING (EXISTS (SELECT 1 FROM horses p WHERE p.id = horse_ride_types.horse_id));
