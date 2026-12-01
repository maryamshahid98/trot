-- Example rides and classes for the next four weeks, published and with horses, so there is something to book while
-- trying the app. Development only. Run after the seed: npm run db:sample. Safe to run again: existing dates are skipped.
WITH plan (key, weekdays, starts, minutes, title, format, level, arena, coach, places, price, ride_type, horses) AS (VALUES
  -- weekdays: 0 Sunday .. 6 Saturday
  ('trial-ride',  '{0,5,6}'::int[], '09:00'::time, 30, 'Trial Ride',     'ride',  'beginner',     'c2', 'a2', 2, 10000, 'e3'::text, '{d2,d7}'::text[]),
  ('beach-ride',  '{5,6}'::int[],   '16:00'::time, 60, 'Beach Ride',     'ride',  'beginner',     'c4', 'a2', 2, 30000, 'e1',       '{d1,d4}'::text[]),
  ('desert-ride', '{5,6}'::int[],   '16:00'::time, 90, 'Desert Ride',    'ride',  'intermediate', 'c5', 'a3', 2, 45000, 'e2',       '{d5,d8}'::text[]),
  ('group',       '{0,2,4}'::int[], '17:00'::time, 60, 'Beginner group', 'group', 'beginner',     'c1', 'a3', 6, 13000, NULL,       '{}'::text[])
), dated AS (
  SELECT p.*, md5('sample:' || p.key || ':' || day::date)::uuid AS id,
         (day::date + p.starts) AT TIME ZONE b.time_zone AS begins, b.id AS branch_id
    FROM plan p
    JOIN branches b ON b.id = '00000000-0000-0000-0000-0000000000b1'
    CROSS JOIN generate_series(current_date + 1, current_date + 28, interval '1 day') AS day
   WHERE extract(dow FROM day)::int = ANY (p.weekdays)
), made AS (
  INSERT INTO occurrences (id, branch_id, title, format, min_level, arena_id, coach_id, during, capacity, price_minor, status, ride_type_id, min_age_years, horse_required)
  SELECT d.id, d.branch_id, d.title, d.format::class_format, d.level::level,
         ('00000000-0000-0000-0000-0000000000' || d.arena)::uuid, ('00000000-0000-0000-0000-0000000000' || d.coach)::uuid,
         tstzrange(d.begins, d.begins + make_interval(mins => d.minutes)), d.places, d.price, 'published',
         t.id, t.min_age_years, d.ride_type IS NOT NULL
    FROM dated d
    LEFT JOIN ride_types t ON t.id = ('00000000-0000-0000-0000-0000000000' || d.ride_type)::uuid
  -- A date that clashes with something already on the calendar is left out.
  ON CONFLICT DO NOTHING
  RETURNING id, during
)
INSERT INTO horse_assignments (occurrence_id, horse_id, during)
SELECT m.id, ('00000000-0000-0000-0000-0000000000' || h)::uuid, m.during
  FROM made m JOIN dated d ON d.id = m.id CROSS JOIN unnest(d.horses) AS h
ON CONFLICT DO NOTHING;
