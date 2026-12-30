-- Hares incident desk schema. Every table is created if missing so the migration
-- is safe to run against a fresh database or an existing one.

CREATE SEQUENCE IF NOT EXISTS incident_ref_seq START 1;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'responder', 'viewer')),
  team text NOT NULL,
  job_title text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  tier text NOT NULL CHECK (tier IN ('critical', 'important', 'internal')),
  owner_team text NOT NULL,
  description text
);

CREATE TABLE IF NOT EXISTS incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref text UNIQUE NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  service_id uuid NOT NULL REFERENCES services(id),
  reporter_name text NOT NULL,
  reporter_email text,
  channel text NOT NULL CHECK (channel IN ('web', 'email', 'slack', 'phone', 'monitoring', 'api')),
  category text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
  severity_source text NOT NULL DEFAULT 'rule' CHECK (severity_source IN ('rule', 'manual')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'acknowledged', 'mitigated', 'resolved', 'closed', 'reopened')),
  impact_summary text,
  detected_at timestamptz NOT NULL,
  acked_at timestamptz,
  mitigated_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  assignee_id uuid REFERENCES users(id),
  commander_id uuid REFERENCES users(id),
  sla_ack_minutes integer NOT NULL,
  sla_resolve_minutes integer NOT NULL,
  ack_due_at timestamptz NOT NULL,
  resolve_due_at timestamptz NOT NULL,
  ack_breached_at timestamptz,
  resolve_breached_at timestamptz,
  postmortem_required boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS incidents_status_idx ON incidents (status);
CREATE INDEX IF NOT EXISTS incidents_severity_idx ON incidents (severity);
CREATE INDEX IF NOT EXISTS incidents_detected_idx ON incidents (detected_at DESC);
CREATE INDEX IF NOT EXISTS incidents_resolve_due_idx ON incidents (resolve_due_at);
CREATE INDEX IF NOT EXISTS incidents_ack_due_idx ON incidents (ack_due_at);
CREATE INDEX IF NOT EXISTS incidents_assignee_idx ON incidents (assignee_id);
CREATE INDEX IF NOT EXISTS incidents_service_idx ON incidents (service_id);

CREATE TABLE IF NOT EXISTS incident_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('report', 'triage', 'acknowledged', 'status_change', 'severity_change',
    'assignment', 'comment', 'escalation', 'page', 'postmortem', 'action_item', 'sla_breach', 'resolve', 'close', 'reopen')),
  actor_id uuid REFERENCES users(id),
  actor_name text NOT NULL,
  actor_role text,
  body text,
  meta jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS incident_events_incident_idx ON incident_events (incident_id, created_at);
CREATE INDEX IF NOT EXISTS incident_events_recent_idx ON incident_events (created_at DESC);

CREATE TABLE IF NOT EXISTS postmortems (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid UNIQUE NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  summary text NOT NULL,
  impact text NOT NULL,
  root_cause text NOT NULL,
  detection text,
  response text,
  prevention text,
  author_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE TABLE IF NOT EXISTS action_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  postmortem_id uuid REFERENCES postmortems(id) ON DELETE CASCADE,
  title text NOT NULL,
  owner_id uuid REFERENCES users(id),
  due_at timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'dropped')),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

CREATE INDEX IF NOT EXISTS action_items_incident_idx ON action_items (incident_id);
CREATE INDEX IF NOT EXISTS action_items_owner_idx ON action_items (owner_id, status);

CREATE TABLE IF NOT EXISTS oncall_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  level text NOT NULL DEFAULT 'primary' CHECK (level IN ('primary', 'secondary')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS oncall_window_idx ON oncall_shifts (starts_at, ends_at);
CREATE INDEX IF NOT EXISTS oncall_team_idx ON oncall_shifts (team, starts_at);

CREATE TABLE IF NOT EXISTS alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid REFERENCES incidents(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('page', 'sla_ack_breach', 'sla_resolve_breach', 'escalation', 'health', 'postmortem_due')),
  severity text NOT NULL,
  target_user_id uuid REFERENCES users(id),
  target_team text,
  channel text NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'webhook', 'email')),
  message text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);

CREATE INDEX IF NOT EXISTS alerts_recent_idx ON alerts (created_at DESC);
CREATE INDEX IF NOT EXISTS alerts_incident_idx ON alerts (incident_id);

CREATE TABLE IF NOT EXISTS health_checks (
  id bigserial PRIMARY KEY,
  checked_at timestamptz NOT NULL DEFAULT now(),
  ok boolean NOT NULL,
  db_ms integer,
  version text,
  source text NOT NULL DEFAULT 'sweep',
  note text
);

CREATE INDEX IF NOT EXISTS health_checks_time_idx ON health_checks (checked_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid,
  actor_email text NOT NULL DEFAULT 'public',
  actor_role text NOT NULL DEFAULT 'public',
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  before jsonb,
  after jsonb,
  ip text,
  request_id text,
  note text
);

CREATE INDEX IF NOT EXISTS audit_log_time_idx ON audit_log (at DESC);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON audit_log (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS audit_log_actor_idx ON audit_log (actor_email);

-- The audit trail is append-only. This trigger makes an UPDATE or DELETE fail
-- for every role that owns the table, including a buggy migration.
CREATE OR REPLACE FUNCTION audit_log_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_immutable ON audit_log;
CREATE TRIGGER audit_log_immutable
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_mutation();
