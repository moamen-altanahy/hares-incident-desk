'use strict';

const express = require('express');
const crypto = require('node:crypto');
const db = require('../db');
const repo = require('../repo');
const config = require('../config');
const audit = require('../audit');
const { asyncHandler, forbidden } = require('../http');
const { requireAuth, requirePermission } = require('../auth');

const router = express.Router();

function checkSweepToken(req) {
  const header = String(req.headers.authorization || '');
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  const provided = bearer || String(req.headers['x-sweep-token'] || '');
  const expected = config.sweepToken || '';
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

router.get(
  '/api/health',
  asyncHandler(async (req, res) => {
    let dbMs = null;
    let ok = true;
    try {
      dbMs = await db.ping();
      const { rows } = await db.query('SELECT count(*)::int AS n FROM incidents');
      ok = rows[0].n >= 0;
    } catch (error) {
      ok = false;
      res.status(503);
    }
    res.json({
      status: ok ? 'ok' : 'degraded',
      version: config.version,
      db_ms: dbMs,
      checked_at: new Date().toISOString(),
      uptime_seconds: Math.round(process.uptime())
    });
  })
);

router.get(
  '/api/status',
  asyncHandler(async (req, res) => {
    const [summary, checks, services, openBySeverity] = await Promise.all([
      db.one(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE ok)::int AS ok,
                max(checked_at) AS last_check
           FROM health_checks WHERE checked_at > now() - interval '24 hours'`
      ),
      db.many(
        `SELECT checked_at, ok, db_ms, source FROM health_checks ORDER BY checked_at DESC LIMIT 60`
      ),
      db.many(
        `SELECT s.slug, s.name, s.tier,
                count(i.id) FILTER (WHERE i.status NOT IN ('closed','resolved'))::int AS open,
                count(i.id) FILTER (WHERE i.status NOT IN ('closed','resolved') AND i.severity IN ('SEV1','SEV2'))::int AS severe
           FROM services s
           LEFT JOIN incidents i ON i.service_id = s.id
          GROUP BY s.id, s.slug, s.name, s.tier ORDER BY s.tier, s.name`
      ),
      db.many(
        `SELECT severity, count(*)::int AS count FROM incidents
          WHERE status NOT IN ('closed','resolved') GROUP BY severity`
      )
    ]);

    const uptime = summary.total ? Math.round((summary.ok / summary.total) * 10000) / 100 : 100;
    res.json({
      status: uptime >= 99 ? 'operational' : uptime >= 95 ? 'degraded' : 'major_outage',
      uptime_24h: uptime,
      checks_24h: summary.total,
      last_check_at: summary.last_check,
      recent_checks: checks,
      services: services.map((service) => ({
        ...service,
        status: service.severe > 0 ? 'degraded' : service.open > 0 ? 'watching' : 'operational'
      })),
      open_by_severity: Object.fromEntries(openBySeverity.map((row) => [row.severity, row.count])),
      generated_at: new Date().toISOString()
    });
  })
);

router.get(
  '/api/alerts',
  requireAuth,
  requirePermission('status.read'),
  asyncHandler(async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
    const rows = await db.many(
      `SELECT a.*, i.ref, u.name AS target_name
         FROM alerts a
         LEFT JOIN incidents i ON i.id = a.incident_id
         LEFT JOIN users u ON u.id = a.target_user_id
        ORDER BY a.created_at DESC LIMIT $1`,
      [limit]
    );
    res.json({ alerts: rows });
  })
);

async function deliverWebhook(alert) {
  if (!config.alertWebhookUrl) return 'skipped';
  try {
    const response = await fetch(config.alertWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        source: 'hares',
        kind: alert.kind,
        severity: alert.severity,
        message: alert.message,
        at: new Date().toISOString()
      })
    });
    return response.ok ? 'sent' : 'failed';
  } catch (_) {
    return 'failed';
  }
}

// Runs on a schedule from CI (every 15 minutes) with the sweep token. It records
// a health check, marks the SLAs that have passed, pages the on-call engineer
// when a SEV1 sits unacknowledged, and pushes queued alerts to the webhook.
router.post(
  '/api/internal/sweep',
  asyncHandler(async (req, res) => {
    if (!checkSweepToken(req)) throw forbidden('bad_sweep_token', 'A valid sweep token is required.');

    const started = Date.now();
    let dbMs = null;
    try {
      dbMs = await db.ping();
    } catch (error) {
      await db.query(`INSERT INTO health_checks (ok, db_ms, version, source, note) VALUES (false, NULL, $1, 'sweep', $2)`,
        [config.version, error.message.slice(0, 200)]).catch(() => {});
      return res.status(503).json({ ok: false, error: 'database_unreachable' });
    }

    await db.query(
      `INSERT INTO health_checks (ok, db_ms, version, source) VALUES (true, $1, $2, 'sweep')`,
      [dbMs, config.version]
    );

    const summary = { ok: true, db_ms: dbMs, ack_breaches: 0, resolve_breaches: 0, pages: 0, escalations: 0, webhook_sent: 0, webhook_failed: 0 };

    const ackBreaches = await db.many(
      `UPDATE incidents
          SET ack_breached_at = now(), version = version + 1, updated_at = now()
        WHERE acked_at IS NULL AND ack_breached_at IS NULL
          AND ack_due_at < now() AND status NOT IN ('resolved','closed')
        RETURNING id, ref, severity, service_id, title`
    );
    summary.ack_breaches = ackBreaches.length;

    const resolveBreaches = await db.many(
      `UPDATE incidents
          SET resolve_breached_at = now(), version = version + 1, updated_at = now()
        WHERE resolved_at IS NULL AND resolve_breached_at IS NULL
          AND resolve_due_at < now() AND status NOT IN ('resolved','closed')
        RETURNING id, ref, severity, service_id, title`
    );
    summary.resolve_breaches = resolveBreaches.length;

    for (const incident of ackBreaches.slice(0, 25)) {
      await repo.addEvent(db, incident.id, {
        kind: 'sla_breach',
        actor: { id: null, name: 'SLA monitor', role: 'system' },
        body: `Acknowledgement SLA breached for ${incident.ref} (${incident.severity}).`,
        meta: { breach: 'ack' }
      });
      await repo.createAlert(db, {
        incidentId: incident.id,
        kind: 'sla_ack_breach',
        severity: incident.severity,
        targetTeam: 'security',
        message: `${incident.ref} passed its acknowledgement target without a response.`,
        payload: { ref: incident.ref }
      });
    }

    for (const incident of resolveBreaches.slice(0, 25)) {
      await repo.addEvent(db, incident.id, {
        kind: 'sla_breach',
        actor: { id: null, name: 'SLA monitor', role: 'system' },
        body: `Resolution SLA breached for ${incident.ref} (${incident.severity}).`,
        meta: { breach: 'resolve' }
      });
      await repo.createAlert(db, {
        incidentId: incident.id,
        kind: 'sla_resolve_breach',
        severity: incident.severity,
        targetTeam: 'security',
        message: `${incident.ref} passed its resolution target and is still open.`,
        payload: { ref: incident.ref }
      });
    }

    // A SEV1 nobody acknowledged after 15 minutes goes to the secondary on-call
    // as well, so one sleeping phone does not hold the incident.
    const stuckSev1 = await db.many(
      `SELECT i.id, i.ref, i.severity, s.owner_team
         FROM incidents i JOIN services s ON s.id = i.service_id
        WHERE i.severity = 'SEV1' AND i.acked_at IS NULL AND i.status NOT IN ('resolved','closed')
          AND i.detected_at < now() - interval '15 minutes'
        LIMIT 10`
    );
    for (const incident of stuckSev1) {
      const already = await db.one(
        `SELECT 1 FROM alerts WHERE incident_id = $1 AND kind = 'escalation' AND created_at > now() - interval '30 minutes'`,
        [incident.id]
      );
      if (already) continue;
      const secondary = await db.one(
        `SELECT u.id, u.name FROM oncall_shifts o JOIN users u ON u.id = o.user_id
          WHERE o.team = $1 AND o.level = 'secondary' AND o.starts_at <= now() AND o.ends_at > now()
          ORDER BY o.starts_at DESC LIMIT 1`,
        [incident.owner_team]
      );
      if (!secondary) continue;
      await repo.createAlert(db, {
        incidentId: incident.id,
        kind: 'escalation',
        severity: 'SEV1',
        targetUserId: secondary.id,
        targetTeam: incident.owner_team,
        message: `${incident.ref} unacknowledged for 15 minutes, escalated to ${secondary.name}.`,
        payload: { ref: incident.ref }
      });
      await repo.addEvent(db, incident.id, {
        kind: 'escalation',
        actor: { id: null, name: 'SLA monitor', role: 'system' },
        body: `Auto-escalated to secondary on-call ${secondary.name}.`,
        meta: { user_id: secondary.id }
      });
      summary.escalations += 1;
    }

    // Postmortems that are still missing a day after resolution.
    const missingPostmortems = await db.many(
      `SELECT i.id, i.ref FROM incidents i
        WHERE i.postmortem_required AND i.status IN ('resolved','closed')
          AND i.resolved_at < now() - interval '24 hours'
          AND NOT EXISTS (SELECT 1 FROM postmortems p WHERE p.incident_id = i.id AND p.status = 'published')
          AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.incident_id = i.id AND a.kind = 'postmortem_due')
        LIMIT 10`
    );
    for (const incident of missingPostmortems) {
      await repo.createAlert(db, {
        incidentId: incident.id,
        kind: 'postmortem_due',
        severity: 'medium',
        targetTeam: 'security',
        message: `${incident.ref} is resolved but has no published postmortem.`,
        payload: { ref: incident.ref }
      });
    }

    const queued = await db.many(`SELECT * FROM alerts WHERE status = 'queued' ORDER BY created_at LIMIT 20`);
    for (const alert of queued) {
      const outcome = await deliverWebhook(alert);
      if (outcome === 'skipped') continue;
      await db.query(
        `UPDATE alerts SET status = $2, delivered_at = now() WHERE id = $1`,
        [alert.id, outcome === 'sent' ? 'sent' : 'failed']
      );
      if (outcome === 'sent') summary.webhook_sent += 1;
      else summary.webhook_failed += 1;
    }

    summary.duration_ms = Date.now() - started;
    res.json(summary);
  })
);

router.get(
  '/api/metrics',
  requireAuth,
  requirePermission('incident.read'),
  asyncHandler(async (req, res) => {
    const [byCategory, byTeam, responseTimes] = await Promise.all([
      db.many(
        `SELECT category, count(*)::int AS total,
                count(*) FILTER (WHERE ack_breached_at IS NOT NULL)::int AS ack_breaches
           FROM incidents WHERE detected_at > now() - interval '90 days'
          GROUP BY category ORDER BY total DESC`
      ),
      db.many(
        `SELECT s.owner_team AS team, count(*)::int AS total,
                count(*) FILTER (WHERE i.ack_breached_at IS NOT NULL)::int AS ack_breaches,
                ROUND(AVG(EXTRACT(EPOCH FROM (i.acked_at - i.detected_at)) / 60) FILTER (WHERE i.acked_at IS NOT NULL))::int AS avg_ack_minutes
           FROM incidents i JOIN services s ON s.id = i.service_id
          WHERE i.detected_at > now() - interval '90 days'
          GROUP BY s.owner_team ORDER BY total DESC`
      ),
      db.many(
        `SELECT severity, count(*)::int AS total,
                ROUND(AVG(EXTRACT(EPOCH FROM (acked_at - detected_at)) / 60) FILTER (WHERE acked_at IS NOT NULL))::int AS avg_ack_minutes,
                ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - detected_at)) / 60) FILTER (WHERE resolved_at IS NOT NULL))::int AS avg_resolve_minutes
           FROM incidents WHERE detected_at > now() - interval '90 days'
          GROUP BY severity ORDER BY severity`
      )
    ]);
    res.json({ by_category: byCategory, by_team: byTeam, by_severity: responseTimes });
  })
);

module.exports = router;
