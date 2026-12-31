'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const repo = require('../repo');
const { asyncHandler } = require('../http');
const { requireAuth, requirePermission } = require('../auth');

const router = express.Router();

// The dashboard built from the star export: one self-contained page, no CDN, no build step.
router.get('/dashboard', (req, res) => {
  const page = path.join(__dirname, '..', '..', 'dashboard', 'dashboard.html');
  res.type('html').set('Cache-Control', 'no-store').send(fs.readFileSync(page, 'utf8'));
});

router.get(
  '/api/dashboard',
  requireAuth,
  requirePermission('incident.read'),
  asyncHandler(async (req, res) => {
    const [statusCounts, severityCounts, breachCounts, metrics, trend, services, events, alerts, postmortemDebt, actions] =
      await Promise.all([
        db.many(`SELECT status, count(*)::int AS count FROM incidents GROUP BY status`),
        db.many(
          `SELECT severity, count(*)::int AS count FROM incidents
            WHERE status NOT IN ('closed','resolved') GROUP BY severity`
        ),
        db.one(
          `SELECT
             count(*) FILTER (WHERE acked_at IS NULL AND ack_due_at < now() AND status NOT IN ('resolved','closed'))::int AS ack_overdue,
             count(*) FILTER (WHERE resolved_at IS NULL AND resolve_due_at < now() AND status NOT IN ('resolved','closed'))::int AS resolve_overdue,
             count(*) FILTER (WHERE ack_breached_at IS NOT NULL)::int AS ack_breached_total,
             count(*) FILTER (WHERE resolve_breached_at IS NOT NULL)::int AS resolve_breached_total
           FROM incidents`
        ),
        db.one(
          `WITH recent AS (
             SELECT * FROM incidents WHERE detected_at > now() - interval '30 days'
           )
           SELECT
             count(*)::int AS total,
             count(*) FILTER (WHERE acked_at IS NOT NULL)::int AS acked,
             count(*) FILTER (WHERE resolved_at IS NOT NULL)::int AS resolved,
             ROUND(AVG(EXTRACT(EPOCH FROM (acked_at - detected_at)) / 60) FILTER (WHERE acked_at IS NOT NULL))::int AS mtta_minutes,
             ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - detected_at)) / 60) FILTER (WHERE resolved_at IS NOT NULL))::int AS mttr_minutes,
             ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (acked_at - detected_at)) / 60)
                   FILTER (WHERE acked_at IS NOT NULL))::int AS p50_ack_minutes,
             ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (resolved_at - detected_at)) / 60)
                   FILTER (WHERE resolved_at IS NOT NULL))::int AS p50_resolve_minutes,
             ROUND(PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (acked_at - detected_at)) / 60)
                   FILTER (WHERE acked_at IS NOT NULL))::int AS p90_ack_minutes,
             ROUND(100.0 * count(*) FILTER (WHERE acked_at IS NOT NULL AND (ack_breached_at IS NULL))
                   / NULLIF(count(*) FILTER (WHERE acked_at IS NOT NULL), 0), 1) AS ack_compliance,
             ROUND(100.0 * count(*) FILTER (WHERE resolved_at IS NOT NULL AND (resolve_breached_at IS NULL))
                   / NULLIF(count(*) FILTER (WHERE resolved_at IS NOT NULL), 0), 1) AS resolve_compliance
           FROM recent`
        ),
        db.many(
          `WITH days AS (
             SELECT generate_series((now() - interval '13 days')::date, now()::date, interval '1 day')::date AS day
           )
           SELECT d.day,
                  (SELECT count(*)::int FROM incidents i WHERE i.detected_at::date = d.day) AS opened,
                  (SELECT count(*)::int FROM incidents i WHERE i.resolved_at::date = d.day) AS resolved,
                  (SELECT count(*)::int FROM incidents i WHERE i.detected_at::date = d.day
                      AND (i.ack_breached_at IS NOT NULL OR i.resolve_breached_at IS NOT NULL)) AS breached
             FROM days d ORDER BY d.day`
        ),
        db.many(
          `SELECT s.slug, s.name, s.tier, count(i.id)::int AS open_incidents,
                  count(i.id) FILTER (WHERE i.severity IN ('SEV1','SEV2'))::int AS high_severity
             FROM services s
             LEFT JOIN incidents i ON i.service_id = s.id AND i.status NOT IN ('closed','resolved')
            GROUP BY s.id, s.slug, s.name, s.tier
            ORDER BY open_incidents DESC, high_severity DESC, s.name
            LIMIT 6`
        ),
        db.many(
          `SELECT e.id, e.kind, e.body, e.created_at, e.actor_name, i.ref, i.severity, i.title
             FROM incident_events e JOIN incidents i ON i.id = e.incident_id
            ORDER BY e.created_at DESC LIMIT 12`
        ),
        db.many(
          `SELECT a.id, a.kind, a.severity, a.message, a.status, a.created_at, a.channel
             FROM alerts a ORDER BY a.created_at DESC LIMIT 6`
        ),
        db.one(
          `SELECT count(*)::int AS due FROM incidents i
            WHERE i.postmortem_required AND i.status IN ('resolved','closed')
              AND NOT EXISTS (SELECT 1 FROM postmortems p WHERE p.incident_id = i.id AND p.status = 'published')`
        ),
        db.one(
          `SELECT count(*) FILTER (WHERE status <> 'done' AND status <> 'dropped')::int AS open,
                  count(*) FILTER (WHERE status <> 'done' AND status <> 'dropped' AND due_at < now())::int AS overdue
             FROM action_items`
        )
      ]);

    const byStatus = Object.fromEntries(statusCounts.map((row) => [row.status, row.count]));
    const bySeverity = Object.fromEntries(severityCounts.map((row) => [row.severity, row.count]));
    const openCount = (byStatus.new || 0) + (byStatus.acknowledged || 0) + (byStatus.mitigated || 0) + (byStatus.reopened || 0);

    res.json({
      generated_at: new Date().toISOString(),
      totals: {
        open: openCount,
        by_status: byStatus,
        by_severity: bySeverity,
        ack_overdue: breachCounts.ack_overdue,
        resolve_overdue: breachCounts.resolve_overdue,
        ack_breached_all_time: breachCounts.ack_breached_total,
        resolve_breached_all_time: breachCounts.resolve_breached_total,
        postmortems_due: postmortemDebt.due,
        action_items_open: actions.open,
        action_items_overdue: actions.overdue
      },
      metrics: metrics,
      trend: trend.map((row) => ({
        day: row.day,
        opened: row.opened,
        resolved: row.resolved,
        breached: row.breached
      })),
      services,
      oncall: await repo.oncallNow(db),
      recent_events: events.map((row) => ({
        id: row.id,
        kind: row.kind,
        body: row.body,
        at: row.created_at,
        actor: row.actor_name,
        incident: { ref: row.ref, severity: row.severity, title: row.title }
      })),
      alerts: alerts.map((row) => ({
        id: row.id,
        kind: row.kind,
        severity: row.severity,
        message: row.message,
        status: row.status,
        channel: row.channel,
        at: row.created_at
      }))
    });
  })
);

module.exports = router;
