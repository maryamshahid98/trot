-- The rest a horse needs between sessions, set for a level of horse or for one horse. Empty uses the club rule.
ALTER TABLE horse_levels ADD COLUMN min_rest_minutes int CHECK (min_rest_minutes BETWEEN 0 AND 720);
ALTER TABLE horses ADD COLUMN min_rest_minutes int CHECK (min_rest_minutes BETWEEN 0 AND 720);
