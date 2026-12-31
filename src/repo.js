'use strict';

const db = require('./db');
const { slaState } = require('./sla');

const INCIDENT_SELECT = `
  SELECT i.*,
         s.slug AS service_slug,
         s.name AS service_name,
         s.tier AS service_tier,
         s.owner_team AS service_team,
         a.name AS assignee_name,
         a.email AS assignee_email,
         a.team AS assignee_team,
         c.name AS commander_name,
         pm.id AS postmortem_id,
         pm.status AS postmortem_status
    FROM incidents i
    JOIN services s ON s.id = i.service_id
    LEFT JOIN users a ON a.id = i.assignee_id
    LEFT JOIN users c ON c.id = i.commander_id
    LEFT JOIN postmortems pm ON pm.incident_id = i.id
`;

function serializeIncident(row, now = new Date()) {
  if (!row) return null;
  const sla = slaState(row, now);
  return {
    id: row.id,
    ref: row.ref,
    title: row.title,
    description: row.description,
    status: row.status,
    severity: row.severity,
    severity_source: row.severity_source,
    category: row.category,
    channel: row.channel,
    impact_summary: row.impact_summary,
    service: { slug: row.service_slug, name: row.service_name, tier: row.service_tier, team: row.service_team },
    reporter: { name: row.reporter_name, email: row.reporter_email },
    assignee: row.assignee_id
      ? { id: row.assignee_id, name: row.assignee_name, email: row.assignee_email, team: row.assignee_team }
      : null,
    commander: row.commander_id ? { id: row.commander_id, name: row.commander_name } : null,
    detected_at: row.detected_at,
    acked_at: row.acked_at,
    mitigated_at: row.mitigated_at,
    resolved_at: row.resolved_at,
    closed_at: row.closed_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    sla: {
      ack_minutes: row.sla_ack_minutes,
      resolve_minutes: row.sla_resolve_minutes,
      ack_due_at: row.ack_due_at,
      resolve_due_at: row.resolve_due_at,
      ack_breached_at: row.ack_breached_at,
      resolve_breached_at: row.resolve_breached_at,
      ...sla
    },
    postmortem_required: row.postmortem_required,
    postmortem: row.postmortem_id ? { id: row.postmortem_id, status: row.postmortem_status } : null,
    version: row.version
  };
}

async function findByRefOrId(executor, value) {
  const looksLikeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value));
  const sql = looksLikeId ? `${INCIDENT_SELECT} WHERE i.id = $1` : `${INCIDENT_SELECT} WHERE i.ref = $1`;
  const { rows } = await executor.query(sql, [value]);
  return rows[0] || null;
}

async function listIncidents(executor, filters) {
  const where = [];
  const params = [];
  const add = (clause, value) => {
    params.push(value);
    where.push(clause.replace('?', `$${params.length}`));
  };

  if (filters.status) add('i.status = ?', filters.status);
  if (filters.severity) add('i.severity = ?', filters.severity);
  if (filters.service) add('s.slug = ?', filters.service);
  if (filters.assignee) add('i.assignee_id = ?', filters.assignee);
  if (filters.team) add('s.owner_team = ?', filters.team);
  if (filters.category) add('i.category = ?', filters.category);
  if (filters.search) {
    params.push(`%${filters.search}%`);
    where.push(`(i.title ILIKE $${params.length} OR i.description ILIKE $${params.length} OR i.ref ILIKE $${params.length})`);
  }
  if (filters.openOnly) where.push("i.status IN ('new','acknowledged','mitigated','reopened')");
  // "Overdue" means late and still open. A closed incident that breached on the
  // way is history, not work waiting for somebody.
  if (filters.overdue) {
    where.push(`(i.status NOT IN ('closed','resolved') AND (
      (i.acked_at IS NULL AND i.ack_due_at < now())
      OR (i.resolved_at IS NULL AND i.resolve_due_at < now())))`);
  }
  if (filters.from) add('i.detected_at >= ?', filters.from);

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100);
  const offset = Math.max(Number(filters.offset) || 0, 0);
  params.push(limit, offset);

  const sql = `${INCIDENT_SELECT} ${clause}
    ORDER BY (CASE i.severity WHEN 'SEV1' THEN 1 WHEN 'SEV2' THEN 2 WHEN 'SEV3' THEN 3 ELSE 4 END),
             i.detected_at DESC
    LIMIT $${params.length - 1} OFFSET $${params.length}`;

  const countSql = `SELECT count(*)::int AS total FROM incidents i JOIN services s ON s.id = i.service_id ${clause}`;
  const [list, count] = await Promise.all([
    executor.query(sql, params),
    executor.query(countSql, params.slice(0, params.length - 2))
  ]);

  return {
    total: count.rows[0].total,
    limit,
    offset,
    items: list.rows.map((row) => serializeIncident(row))
  };
}

async function timeline(executor, incidentId, { limit = 200 } = {}) {
  const { rows } = await executor.query(
    `SELECT e.id, e.kind, e.actor_name, e.actor_role, e.body, e.meta, e.created_at, e.actor_id
       FROM incident_events e
      WHERE e.incident_id = $1
      ORDER BY e.created_at ASC, e.id ASC
      LIMIT $2`,
    [incidentId, Math.min(Math.max(Number(limit) || 200, 1), 500)]
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    actor: { id: row.actor_id, name: row.actor_name, role: row.actor_role },
    body: row.body,
    meta: row.meta,
    at: row.created_at
  }));
}

async function addEvent(executor, incidentId, event) {
  const { rows } = await executor.query(
    `INSERT INTO incident_events (incident_id, kind, actor_id, actor_name, actor_role, body, meta)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      incidentId,
      event.kind,
      event.actor?.id || null,
      event.actor?.name || 'System',
      event.actor?.role || 'system',
      event.body || null,
      event.meta ? JSON.stringify(event.meta) : null
    ]
  );
  return rows[0];
}

async function oncallNow(executor, at = new Date()) {
  const { rows } = await executor.query(
    `SELECT o.team, o.level, o.starts_at, o.ends_at, u.id AS user_id, u.name, u.email, u.job_title
       FROM oncall_shifts o
       JOIN users u ON u.id = o.user_id
      WHERE o.starts_at <= $1 AND o.ends_at > $1
      ORDER BY o.team, o.level`,
    [at]
  );
  const byTeam = {};
  for (const row of rows) {
    byTeam[row.team] = byTeam[row.team] || { team: row.team, primary: null, secondary: null };
    byTeam[row.team][row.level] = {
      id: row.user_id,
      name: row.name,
      email: row.email,
      job_title: row.job_title,
      until: row.ends_at
    };
  }
  return Object.values(byTeam);
}

async function primaryOnCall(executor, team, at = new Date()) {
  const { rows } = await executor.query(
    `SELECT u.id, u.name, u.email, o.ends_at
       FROM oncall_shifts o
       JOIN users u ON u.id = o.user_id
      WHERE o.team = $1 AND o.level = 'primary' AND o.starts_at <= $2 AND o.ends_at > $2
      ORDER BY o.starts_at DESC LIMIT 1`,
    [team, at]
  );
  return rows[0] || null;
}

async function createAlert(executor, alert) {
  const { rows } = await executor.query(
    `INSERT INTO alerts (incident_id, kind, severity, target_user_id, target_team, channel, message, status, payload, delivered_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [
      alert.incidentId || null,
      alert.kind,
      alert.severity || 'info',
      alert.targetUserId || null,
      alert.targetTeam || null,
      alert.channel || 'in_app',
      alert.message,
      alert.status || 'sent',
      alert.payload ? JSON.stringify(alert.payload) : null,
      alert.status === 'queued' ? null : new Date()
    ]
  );
  return rows[0];
}

module.exports = {
  INCIDENT_SELECT,
  serializeIncident,
  findByRefOrId,
  listIncidents,
  timeline,
  addEvent,
  oncallNow,
  primaryOnCall,
  createAlert,
  db
};
