-- Demo data for local development only. Safe to run twice. Never run in production.
INSERT INTO organisations (id, name) VALUES ('00000000-0000-0000-0000-000000000001', '[Your club name]') ON CONFLICT DO NOTHING;
INSERT INTO branches (id, organisation_id, name) VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000001', 'Ajman') ON CONFLICT DO NOTHING;

INSERT INTO accounts (id, role, full_name, email, phone) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'owner',    'Dev Owner', 'owner@example.test',   '+971500000001'),
  ('00000000-0000-0000-0000-0000000000a2', 'coach',    'Faisal',    'faisal@example.test',  '+971500000002'),
  ('00000000-0000-0000-0000-0000000000a3', 'coach',    'Hana',      'hana@example.test',    '+971500000003'),
  ('00000000-0000-0000-0000-0000000000a4', 'customer', 'Reem',      'reem@example.test',    '+971500000004'),
  ('00000000-0000-0000-0000-0000000000a5', 'manager',  'Maha',      'maha@example.test',    '+971500000005'),
  ('00000000-0000-0000-0000-0000000000a6', 'reception','Sara',      'sara@example.test',    '+971500000006')
ON CONFLICT DO NOTHING;
INSERT INTO account_branches (account_id, branch_id)
  SELECT id, '00000000-0000-0000-0000-0000000000b1' FROM accounts ON CONFLICT DO NOTHING;

INSERT INTO arenas (id, branch_id, name, max_capacity) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', 'Arena 1', 8),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1', 'Arena 2', 4),
  ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000b1', 'Arena 3', 6)
ON CONFLICT DO NOTHING;

INSERT INTO horses (id, branch_id, name, levels, suitable_levels) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1', 'Noor',  '{beginner,intermediate}', '{beginner,intermediate}'),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000b1', 'Bella', '{beginner}', '{beginner}'),
  ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000b1', 'Atlas', '{advanced}', '{advanced}')
ON CONFLICT DO NOTHING;

-- Routes for rides. Rides pick their place from the branch's arena list.
INSERT INTO arenas (id, branch_id, name, max_capacity, kind) VALUES
  ('00000000-0000-0000-0000-0000000000c4', '00000000-0000-0000-0000-0000000000b1', 'Beach route',  6, 'route'),
  ('00000000-0000-0000-0000-0000000000c5', '00000000-0000-0000-0000-0000000000b1', 'Desert trail', 6, 'route')
ON CONFLICT DO NOTHING;

-- The BRD's example ride types (RIDE-001). Prices are in fils and are made up; the club sets the real ones.
INSERT INTO ride_types (id, branch_id, name, description, price_minor, duration_minutes, min_level, min_age_years, arena_id, horse_required) VALUES
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000b1', 'Beach Ride',       'A guided ride along the beach.',          30000,  60, 'beginner',     12,   '00000000-0000-0000-0000-0000000000c4', true),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000b1', 'Desert Ride',      'A guided ride on the desert trail.',      45000,  90, 'intermediate', 14,   '00000000-0000-0000-0000-0000000000c5', true),
  ('00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000b1', 'Trial Ride',       'A first short ride for new riders.',      10000,  30, 'beginner',      6,   '00000000-0000-0000-0000-0000000000c2', true),
  ('00000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000000b1', 'Practice Session', 'Supervised practice in the arena.',       15000,  45, 'beginner',   NULL,   '00000000-0000-0000-0000-0000000000c3', true)
ON CONFLICT DO NOTHING;

-- Sample wording only, so families can try the online steps. The club writes the real waiver under Admin > Waivers.
INSERT INTO waiver_versions (id, branch_id, version, body, published_by, requires_resign) VALUES
  ('00000000-0000-0000-0000-000000000091', '00000000-0000-0000-0000-0000000000b1', 'sample', 'SAMPLE WAIVER - replace with the club''s own wording. Horse riding carries a risk of injury. I accept this risk for the rider named.', '00000000-0000-0000-0000-0000000000a5', false)
ON CONFLICT DO NOTHING;

INSERT INTO package_types (id, branch_id, name, classes, price_minor, valid_days) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', '10 group classes',  10, 110000,  90),
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000b1', '20 group classes',  20, 190000, 180),
  ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000b1', '5 private lessons',  5, 125000,  90)
ON CONFLICT DO NOTHING;

-- ---------- More default data. Names, prices and limits are made up: the club replaces them with its own. ----------
UPDATE arenas SET kind = 'arena', surface = 'sand' WHERE branch_id = '00000000-0000-0000-0000-0000000000b1' AND name LIKE 'Arena %' AND kind IS NULL;

INSERT INTO horses (id, branch_id, name, levels, suitable_levels, max_rider_weight_kg, min_rider_age) VALUES
  ('00000000-0000-0000-0000-0000000000d4', '00000000-0000-0000-0000-0000000000b1', 'Sahra', '{beginner,intermediate}',           '{beginner,intermediate}',           85, 6),
  ('00000000-0000-0000-0000-0000000000d5', '00000000-0000-0000-0000-0000000000b1', 'Najm',  '{intermediate,advanced}',           '{intermediate,advanced}',           95, 12),
  ('00000000-0000-0000-0000-0000000000d6', '00000000-0000-0000-0000-0000000000b1', 'Rami',  '{beginner,intermediate,advanced}', '{beginner,intermediate,advanced}', 100, 8),
  ('00000000-0000-0000-0000-0000000000d7', '00000000-0000-0000-0000-0000000000b1', 'Luna',  '{beginner}',                        '{beginner}',                        60, 5),
  ('00000000-0000-0000-0000-0000000000d8', '00000000-0000-0000-0000-0000000000b1', 'Zain',  '{intermediate,advanced}',           '{intermediate,advanced}',           90, 14)
ON CONFLICT DO NOTHING;

-- Some horses are approved only for certain rides: Sahra does the beach and the desert, Najm only the desert. The others do any ride.
INSERT INTO horse_ride_types (horse_id, ride_type_id) VALUES
  ('00000000-0000-0000-0000-0000000000d4', '00000000-0000-0000-0000-0000000000e1'),
  ('00000000-0000-0000-0000-0000000000d4', '00000000-0000-0000-0000-0000000000e2'),
  ('00000000-0000-0000-0000-0000000000d5', '00000000-0000-0000-0000-0000000000e2')
ON CONFLICT DO NOTHING;

INSERT INTO package_types (id, branch_id, name, classes, price_minor, valid_days) VALUES
  ('00000000-0000-0000-0000-0000000000f4', '00000000-0000-0000-0000-0000000000b1', '5 beach rides', 5, 135000, 120)
ON CONFLICT DO NOTHING;
