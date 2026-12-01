-- An arena may have its own coach: sessions there are for that coach, unless a manager says otherwise. Empty means any coach.
ALTER TABLE arenas ADD COLUMN coach_id uuid REFERENCES accounts(id);
