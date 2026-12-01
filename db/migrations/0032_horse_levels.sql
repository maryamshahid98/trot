-- A club sets its horse limits once for each level of horse; a horse then only needs its level. The limits are copied onto
-- the horse's own columns, which every rule already reads. A horse may still have a different limit of its own.
CREATE TABLE horse_levels (
  branch_id uuid NOT NULL REFERENCES branches(id),
  level level NOT NULL,
  rider_levels level[] NOT NULL CHECK (cardinality(rider_levels) >= 1),
  max_rider_weight_kg int CHECK (max_rider_weight_kg BETWEEN 10 AND 250),
  min_rider_age int CHECK (min_rider_age BETWEEN 0 AND 99),
  max_sessions_per_day int CHECK (max_sessions_per_day BETWEEN 1 AND 20),
  max_sessions_per_week int CHECK (max_sessions_per_week BETWEEN 1 AND 100),
  PRIMARY KEY (branch_id, level)
);
ALTER TABLE horse_levels ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON horse_levels USING (branch_id = ANY (app_branch_ids()));
GRANT SELECT, INSERT, UPDATE ON horse_levels TO trot_app;

ALTER TABLE horses
  ADD COLUMN level level,
  ADD COLUMN own_limits jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Horses already recorded take the highest level they were suited to. Their limits stay as they are until the club saves
-- the settings for that level.
UPDATE horses SET level = (SELECT max(l) FROM unnest(suitable_levels) AS l) WHERE cardinality(suitable_levels) > 0;
