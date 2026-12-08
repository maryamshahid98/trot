-- The passwords an account used before, so a person cannot go back to one of their last three.
-- Only hashes are kept, never a password. The current password is on accounts; this holds the ones it replaced.

CREATE TABLE password_history (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    uuid NOT NULL REFERENCES accounts(id),
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_history_account ON password_history (account_id, id DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON password_history TO trot_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO trot_app;
