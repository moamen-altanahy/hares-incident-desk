# Star export

Written by `scripts/export_star.mjs` out of the app's own Postgres database. No row is typed by hand; an empty table is written with its header and says 0 rows.

| file | table | rows | columns |
| --- | --- | --- | --- |
| `action_items.csv` | action_items | 64 | id, incident_id, postmortem_id, title, owner_id, due_at, status, created_at, closed_at |
| `alerts.csv` | alerts | 50 | id, incident_id, kind, severity, target_user_id, target_team, channel, message, status, payload, created_at, delivered_at |
| `audit_log.csv` | audit_log | 489 | id, at, actor_id, actor_email, actor_role, action, entity_type, entity_id, before, after, ip, request_id, note |
| `health_checks.csv` | health_checks | 961 | id, checked_at, ok, db_ms, version, source, note |
| `incident_events.csv` | incident_events | 1115 | id, incident_id, kind, actor_id, actor_name, actor_role, body, meta, created_at |
| `incidents.csv` | incidents | 132 | id, ref, title, description, service_id, reporter_name, reporter_email, channel, category, severity, severity_source, status, impact_summary, detected_at, acked_at, mitigated_at, resolved_at, closed_at, assignee_id, commander_id, sla_ack_minutes, sla_resolve_minutes, ack_due_at, resolve_due_at, ack_breached_at, resolve_breached_at, postmortem_required, version, created_at, updated_at |
| `oncall_shifts.csv` | oncall_shifts | 140 | id, team, user_id, level, starts_at, ends_at, created_at |
| `postmortems.csv` | postmortems | 33 | id, incident_id, status, summary, impact, root_cause, detection, response, prevention, author_id, created_at, updated_at, published_at |
| `services.csv` | services | 8 | id, slug, name, tier, owner_team, description |
| `users.csv` | users | 10 | id, email, name, password_hash, role, team, job_title, active, created_at |
