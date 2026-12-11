-- 002 · indexes found in the December 2026 review

-- the parent app asks for "my open request" on every poll
CREATE INDEX IF NOT EXISTS pickup_open_by_guardian
  ON pickup_requests (guardian_id) WHERE closed_at IS NULL;

-- the nightly session sweep deletes by expiry
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);

-- token_hash is already UNIQUE, which is an index; this partial copy only
-- cost writes
DROP INDEX IF EXISTS sessions_live_idx;
