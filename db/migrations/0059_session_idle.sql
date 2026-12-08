-- When a sign-in last did anything, so one left idle can be ended (IDLE_TIMEOUT_MINUTES).
-- Adding it with a default means the code that is live before this migration keeps working.

ALTER TABLE refresh_tokens ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
