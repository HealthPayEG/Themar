-- 001 · baseline
-- The schema as it stood when migrations were introduced (December 2026).
-- On a database that already has these tables, the runner records this file
-- as applied without running it, so seed rows (points, settings) are never
-- put back after someone has deleted or renamed them.

-- أكاديمية ثمار — نظام الحضور والانصراف
-- PostgreSQL 16 · timezone Africa/Cairo


-- ---------- enums ----------

DO $$ BEGIN CREATE TYPE pickup_status AS ENUM ('waiting','called','handed','cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE attendance_status AS ENUM ('present','late','absent','excused');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE departure_kind AS ENUM ('guardian','bus','other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE reg_status AS ENUM ('pending','approved','rejected');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE point_kind AS ENUM ('parent','bus','other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE link_status AS ENUM ('active','revoked');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE link_role AS ENUM ('primary','authorized');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------- helper: today in Cairo ----------

CREATE OR REPLACE FUNCTION cairo_today() RETURNS date
  LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Africa/Cairo')::date $$;

-- ---------- waiting points ----------
-- Students do not wait in classrooms at dismissal; they gather at points.

CREATE TABLE IF NOT EXISTS pickup_points (
  id      serial PRIMARY KEY,
  name    text NOT NULL UNIQUE,
  kind    point_kind NOT NULL DEFAULT 'parent',
  note    text,
  active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- classes ----------

CREATE TABLE IF NOT EXISTS classes (
  id      serial PRIMARY KEY,
  code    text NOT NULL UNIQUE,
  grade   text NOT NULL DEFAULT '',
  floor   smallint NOT NULL DEFAULT 1,
  active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- students ----------

CREATE TABLE IF NOT EXISTS students (
  id        serial PRIMARY KEY,
  full_name text NOT NULL,
  class_id  int NOT NULL REFERENCES classes(id) ON DELETE RESTRICT,
  point_id  int REFERENCES pickup_points(id) ON DELETE SET NULL,
  note      text,
  active    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS students_class_idx ON students (class_id) WHERE active;
CREATE INDEX IF NOT EXISTS students_point_idx ON students (point_id) WHERE active;
CREATE INDEX IF NOT EXISTS students_name_idx  ON students (full_name);

-- ---------- staff ----------
-- role: admin | floor (waiting-point supervisor) | gate
-- points[] scopes a supervisor to the waiting points they cover.

CREATE TABLE IF NOT EXISTS staff (
  id            serial PRIMARY KEY,
  username      text NOT NULL UNIQUE,
  full_name     text NOT NULL,
  role          text NOT NULL CHECK (role IN ('admin','floor','gate')),
  password_hash text NOT NULL,
  floors        smallint[] NOT NULL DEFAULT '{}',
  points        int[]      NOT NULL DEFAULT '{}',
  active        boolean NOT NULL DEFAULT true,
  deleted_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- guardians ----------

CREATE TABLE IF NOT EXISTS guardians (
  id            serial PRIMARY KEY,
  full_name     text NOT NULL,
  phone         text NOT NULL UNIQUE,
  pin_hash      text,
  photo         text,
  note          text,
  self_registered boolean NOT NULL DEFAULT false,
  failed_pins   int NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  registered_at timestamptz,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- guardian ↔ student ----------
-- The academy asserts this link. Nothing else may create it.

CREATE TABLE IF NOT EXISTS guardian_students (
  guardian_id  int NOT NULL REFERENCES guardians(id) ON DELETE CASCADE,
  student_id   int NOT NULL REFERENCES students(id)  ON DELETE CASCADE,
  relationship text NOT NULL,
  role         link_role  NOT NULL DEFAULT 'primary',
  status       link_status NOT NULL DEFAULT 'active',
  expires_on   date,
  approved_by  int REFERENCES staff(id),
  approved_at  timestamptz,
  revoked_at   timestamptz,
  PRIMARY KEY (guardian_id, student_id)
);
CREATE INDEX IF NOT EXISTS gs_student_idx  ON guardian_students (student_id)  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS gs_guardian_idx ON guardian_students (guardian_id) WHERE status = 'active';

-- ---------- one-time registration links ----------

CREATE TABLE IF NOT EXISTS registration_tokens (
  id          serial PRIMARY KEY,
  guardian_id int NOT NULL REFERENCES guardians(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  created_by  int REFERENCES staff(id),
  used_at     timestamptz,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------- self-registration requests ----------
-- A parent may create an account, but it is linked to no child
-- until an admin approves. The form is a claim, not an authorisation.

CREATE TABLE IF NOT EXISTS registration_requests (
  id            serial PRIMARY KEY,
  guardian_id   int NOT NULL REFERENCES guardians(id) ON DELETE CASCADE,
  status        reg_status NOT NULL DEFAULT 'pending',
  children      jsonb NOT NULL DEFAULT '[]',
  reject_reason text,
  reviewed_by   int REFERENCES staff(id),
  reviewed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reg_req_status_idx ON registration_requests (status);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_request
  ON registration_requests (guardian_id) WHERE status = 'pending';

-- ---------- sessions ----------

CREATE TABLE IF NOT EXISTS sessions (
  id          serial PRIMARY KEY,
  staff_id    int REFERENCES staff(id)     ON DELETE CASCADE,
  guardian_id int REFERENCES guardians(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  user_agent  text,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (staff_id IS NOT NULL OR guardian_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS sessions_live_idx ON sessions (token_hash) WHERE revoked_at IS NULL;

-- ---------- pickup requests ----------

CREATE TABLE IF NOT EXISTS pickup_requests (
  id                serial PRIMARY KEY,
  number            int NOT NULL,
  day               date NOT NULL DEFAULT cairo_today(),
  guardian_id       int NOT NULL REFERENCES guardians(id) ON DELETE RESTRICT,
  location_verified boolean NOT NULL DEFAULT false,
  distance_m        int,
  closed_at         timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pickup_number_per_day ON pickup_requests (day, number);
CREATE INDEX IF NOT EXISTS pickup_open_idx ON pickup_requests (day) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS pickup_students (
  request_id  int NOT NULL REFERENCES pickup_requests(id) ON DELETE CASCADE,
  student_id  int NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  status      pickup_status NOT NULL DEFAULT 'waiting',
  called_at   timestamptz,
  called_by   int REFERENCES staff(id),
  handed_at   timestamptz,
  handed_by   int REFERENCES staff(id),
  PRIMARY KEY (request_id, student_id)
);
-- A student can be in only one open request at a time.
CREATE UNIQUE INDEX IF NOT EXISTS one_open_request_per_student
  ON pickup_students (student_id) WHERE status IN ('waiting','called');
CREATE INDEX IF NOT EXISTS ps_status_idx ON pickup_students (status);

-- ---------- attendance ----------

CREATE TABLE IF NOT EXISTS attendance (
  student_id int NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  day        date NOT NULL DEFAULT cairo_today(),
  status     attendance_status NOT NULL,
  minutes_late int,
  note       text,
  marked_by  int REFERENCES staff(id),
  marked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, day)
);
CREATE INDEX IF NOT EXISTS attendance_day_idx ON attendance (day);

-- ---------- departures ----------
-- How each student actually left, every day.

CREATE TABLE IF NOT EXISTS departures (
  student_id  int NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  day         date NOT NULL DEFAULT cairo_today(),
  kind        departure_kind NOT NULL,
  guardian_id int REFERENCES guardians(id),
  request_id  int REFERENCES pickup_requests(id) ON DELETE SET NULL,
  note        text,
  recorded_by int REFERENCES staff(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, day)
);
CREATE INDEX IF NOT EXISTS departures_day_idx ON departures (day);

-- ---------- day-level point override ----------

CREATE TABLE IF NOT EXISTS point_overrides (
  student_id int NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  day        date NOT NULL DEFAULT cairo_today(),
  point_id   int NOT NULL REFERENCES pickup_points(id) ON DELETE CASCADE,
  reason     text,
  set_by     int REFERENCES staff(id),
  set_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, day)
);

-- ---------- append-only event log ----------

CREATE TABLE IF NOT EXISTS events (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  day        date NOT NULL DEFAULT cairo_today(),
  request_id int,
  student_id int,
  actor_type text,
  actor_id   int,
  event      text NOT NULL,
  detail     jsonb
);
CREATE INDEX IF NOT EXISTS events_day_idx     ON events (day);
CREATE INDEX IF NOT EXISTS events_student_idx ON events (student_id);
CREATE INDEX IF NOT EXISTS events_request_idx ON events (request_id);

-- ---------- settings ----------

CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);

INSERT INTO settings (key, value) VALUES
  ('school_name',      'أكاديمية ثمار'),
  ('school_lat',       '0'),
  ('school_lng',       '0'),
  ('geofence_m',       '250'),
  ('day_start',        '07:45'),
  ('late_after',       '08:15'),
  ('dismissal_start',  '14:30'),
  ('dismissal_end',    '15:30'),
  ('pickup_deadline',  '15:30'),
  ('stale_minutes',    '8'),
  ('token_hours',      '48'),
  ('enforce_window',   '0'),
  ('allow_self_signup','1')
ON CONFLICT (key) DO NOTHING;

-- ---------- starter waiting points ----------

INSERT INTO pickup_points (name, kind, note) VALUES
  ('الجاردن — الباصات', 'bus',    'تجمع طلاب الباصات'),
  ('شقة ١',             'parent', 'تجمع طلاب انصراف أولياء الأمور'),
  ('شقة ٢',             'parent', 'تجمع طلاب انصراف أولياء الأمور')
ON CONFLICT (name) DO NOTHING;
