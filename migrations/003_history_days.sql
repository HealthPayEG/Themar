-- How long the daily record is kept: attendance, pickup requests, handovers,
-- day overrides and the event log. School decision (Dec 2026): two school
-- years. The nightly sweep deletes older days; 0 would mean keep forever.
INSERT INTO settings (key, value) VALUES ('history_days', '730')
ON CONFLICT (key) DO NOTHING;
