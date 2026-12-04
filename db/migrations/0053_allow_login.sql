-- Allow Login Credentials: a family or rider may be on file without being able to sign in online.
ALTER TABLE accounts ADD COLUMN login_allowed boolean NOT NULL DEFAULT true;
