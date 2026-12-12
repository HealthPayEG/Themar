-- A password an admin typed (a new account, a reset) is temporary: the
-- person must choose their own at first login before using the system.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;
