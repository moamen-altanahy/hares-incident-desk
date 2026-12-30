'use strict';

const express = require('express');
const db = require('../db');
const audit = require('../audit');
const repo = require('../repo');
const sla = require('../sla');
const workflow = require('../workflow');
const { asyncHandler, badRequest, notFound, conflict, forbidden, rateLimit, clientIp } = require('../http');
const { requireAuth, requirePermission } = require('../auth');
const { assertCan, assertCanAssign } = require('../rbac');
const v = require('../validate');

const router = express.Router();

const CATEGORIES = [
  'phishing',
  'credential_compromise',
  'data_exposure',
  'malware',
  'unauthorized_access',
  'denial_of_service',
  'misconfiguration',
  'lost_device',
  'insider_threat',
  'other'
];

const IMPACTS = ['all_customers', 'many_customers', 'some_customers', 'internal_only'];
const DATA_RISKS = ['confirmed_exposure', 'suspected_exposure', 'no_data_risk'];
const CHANNELS = ['web', 'email', 'slack', 'phone', 'monitoring', 'api'];

const intakeLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 6,
  message: 'Too many reports from this address. Try again later or email the security team.'
});

function nextRef() {
  return db
    .one(`SELECT nextval('incident_ref_seq') AS seq`)
    .then((row) => sla.formatRef(new Date().getFullYear(), Number(row.seq)));
}

async function loadIncidentOr404(executor, value) {
  const row = await repo.findByRefOrId(executor, value);
  if (!row) throw notFound('incident_not_found', 'No incident with that reference.');
  return row;
}

async function buildIncident(executor, payload, { actor, isPublic }) {
  const title = v.text(payload.title, 'title', { min: 6, max: 200 });
  const description = v.text(payload.description, 'description', { min: 10, max: 5000 });
  const serviceSlug = v.text(payload.service, 'service', { min: 2, max: 60 });
  const category = v.oneOf(payload.category, 'category', CATEGORIES);
  const reporterName = v.text(payload.reporter_name, 'reporter_name', { min: 2, max: 120 });
  const reporterEmail = v.email(payload.reporter_email, 'reporter_email', { optional: true });
  const impact = v.oneOf(payload.impact, 'impact', IMPACTS);
  const dataRisk = v.oneOf(payload.data_risk, 'data_risk', DATA_RISKS);
  const channel = v.oneOf(payload.channel || 'web', 'channel', CHANNELS, { optional: true }) || 'web';
  const detectedAt = payload.detected_at ? v.isoDate(payload.detected_at, 'detected_at') : new Date();

  const service = await db.one(`SELECT id, slug, name, tier, owner_team FROM services WHERE slug = $1`, [serviceSlug]);
  if (!service) throw badRequest('unknown_service', 'That service is not registered.');

  const suggested = sla.suggestSeverity({ impact, dataRisk, serviceTier: service.tier });
  let severity = suggested;
  let severitySource = 'rule';
  if (!isPublic && payload.severity) {
    const requested = v.oneOf(payload.severity, 'severity', sla.SEVERITY_KEYS);
    if (requested !== suggested) {
      if (!actor || actor.role !== 'admin') {
        throw forbidden('forbidden_severity_override', 'Only an admin can set a severity that differs from the rule.');
      }
      severity = requested;
      severitySource = 'manual';
    }
  }

  const due = sla.deadlines(detectedAt, severity);
  const ref = await nextRef();
  const postmortemRequired = severity === 'SEV1' || severity === 'SEV2';

  const { rows } = await executor.query(
    `INSERT INTO incidents
       (ref, title, description, service_id, reporter_name, reporter_email, channel, category, severity,
        severity_source, status, impact_summary, detected_at, sla_ack_minutes, sla_resolve_minutes,
        ack_due_at, resolve_due_at, postmortem_required)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'new',$11,$12,$13,$14,$15,$16,$17)
     RETURNING *`,
    [
      ref, title, description, service.id, reporterName, reporterEmail, channel, category, severity,
      severitySource, payload.impact_summary ? String(payload.impact_summary).slice(0, 1000) : null,
      detectedAt, due.slaAckMinutes, due.slaResolveMinutes, due.ackDueAt, due.resolveDueAt, postmortemRequired
    ]
  );
  const incident = rows[0];

  await repo.addEvent(executor, incident.id, {
    kind: 'report',
    actor: actor || { id: null, name: reporterName, role: isPublic ? 'reporter' : 'system' },
    body: description.slice(0, 600),
    meta: { channel, category, reporter_email: reporterEmail }
  });

  await repo.addEvent(executor, incident.id, {
    kind: 'triage',
    actor: { id: null, name: 'Triage rules', role: 'system' },
    body: `Impact ${impact}, data risk ${dataRisk}, ${service.tier} service -> ${severity} (${severitySource}).`,
    meta: { impact, data_risk: dataRisk, service_tier: service.tier, suggested, severity, severity_source: severitySource }
  });

  // A SEV1 or SEV2 pages the on-call engineer straight away; lower severities
  // wait in the queue.
  if (postmortemRequired) {
    const primary = await repo.primaryOnCall(executor, service.owner_team);
    if (primary) {
      await repo.createAlert(executor, {
        incidentId: incident.id,
        kind: 'page',
        severity,
        targetUserId: primary.id,
        targetTeam: service.owner_team,
        message: `${severity} ${ref} paged ${primary.name} (on-call, ${service.owner_team})`,
        payload: { ref, title }
      });
      await repo.addEvent(executor, incident.id, {
        kind: 'page',
        actor: { id: null, name: 'Pager', role: 'system' },
        body: `Paged ${primary.name}, primary on-call for ${service.owner_team}.`,
        meta: { user_id: primary.id, team: service.owner_team }
      });
    }
  }

  return { incident, service, severity, suggested };
}

router.get(
  '/api/incidents',
  requireAuth,
  requirePermission('incident.read'),
  asyncHandler(async (req, res) => {
    const filters = {
      status: req.query.status ? v.oneOf(req.query.status, 'status', workflow.STATUSES) : null,
      severity: req.query.severity ? v.oneOf(req.query.severity, 'severity', sla.SEVERITY_KEYS) : null,
      service: req.query.service ? String(req.query.service).slice(0, 60) : null,
      assignee: req.query.assignee ? v.uuid(req.query.assignee, 'assignee', { optional: true }) : null,
      team: req.query.team ? String(req.query.team).slice(0, 60) : null,
      category: req.query.category ? String(req.query.category).slice(0, 40) : null,
      search: req.query.q ? String(req.query.q).slice(0, 120) : null,
      openOnly: req.query.open === '1' || req.query.open === 'true',
      overdue: req.query.overdue === '1' || req.query.overdue === 'true',
      limit: req.query.limit ? v.integer(req.query.limit, 'limit', { min: 1, max: 100 }) : 25,
      offset: req.query.offset ? v.integer(req.query.offset, 'offset', { min: 0, max: 100000 }) : 0
    };
    const result = await repo.listIncidents(db, filters);
    res.json(result);
  })
);

router.post(
  '/api/incidents',
  requireAuth,
  requirePermission('incident.create'),
  asyncHandler(async (req, res) => {
    const created = await db.transaction(async (tx) => {
      const { incident, service } = await buildIncident(tx, req.body || {}, { actor: req.user, isPublic: false });
      await audit.record(tx, {
        actor: req.user,
        action: 'incident.create',
        entityType: 'incident',
        entityId: incident.ref,
        after: { ref: incident.ref, severity: incident.severity, service: service.slug, title: incident.title },
        ip: clientIp(req),
        requestId: req.id
      });
      return incident;
    });
    const row = await repo.findByRefOrId(db, created.id);
    res.status(201).json({ incident: repo.serializeIncident(row) });
  })
);

// Public intake: no session, strict rate limit, severity always from the rules.
router.post(
  '/api/public/incidents',
  intakeLimiter,
  asyncHandler(async (req, res) => {
    const created = await db.transaction(async (tx) => {
      const { incident } = await buildIncident(tx, { ...(req.body || {}), channel: 'web' }, { actor: null, isPublic: true });
      await audit.record(tx, {
        actor: null,
        action: 'incident.report_public',
        entityType: 'incident',
        entityId: incident.ref,
        after: { ref: incident.ref, severity: incident.severity, reporter: incident.reporter_name },
        ip: clientIp(req),
        requestId: req.id
      });
      return incident;
    });
    res.status(201).json({
      incident: { ref: created.ref, severity: created.severity, status: created.status, ack_due_at: created.ack_due_at }
    });
  })
);

router.get(
  '/api/services',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = await db.many(
      `SELECT s.id, s.slug, s.name, s.tier, s.owner_team,
              (SELECT count(*)::int FROM incidents i WHERE i.service_id = s.id AND i.status <> 'closed') AS open_incidents
         FROM services s ORDER BY s.tier, s.name`
    );
    res.json({ services: rows });
  })
);

router.get(
  '/api/incidents/:ref',
  requireAuth,
  requirePermission('incident.read'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const [events, postmortem, actions, alerts] = await Promise.all([
      repo.timeline(db, row.id),
      db.one(`SELECT * FROM postmortems WHERE incident_id = $1`, [row.id]),
      db.many(
        `SELECT a.*, u.name AS owner_name FROM action_items a
           LEFT JOIN users u ON u.id = a.owner_id
          WHERE a.incident_id = $1 ORDER BY a.created_at`,
        [row.id]
      ),
      db.many(`SELECT * FROM alerts WHERE incident_id = $1 ORDER BY created_at DESC LIMIT 20`, [row.id])
    ]);
    res.json({
      incident: repo.serializeIncident(row),
      timeline: events,
      postmortem: postmortem || null,
      action_items: actions,
      alerts,
      allowed_next: workflow.allowedNext(row.status)
    });
  })
);

router.post(
  '/api/incidents/:ref/ack',
  requireAuth,
  requirePermission('incident.ack'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    if (row.acked_at) throw conflict('already_acknowledged', 'This incident is already acknowledged.');
    if (row.status === 'closed') throw conflict('incident_closed', 'A closed incident cannot be acknowledged.');

    const now = new Date();
    const breached = row.ack_due_at && now > new Date(row.ack_due_at);
    const updated = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE incidents
            SET status = CASE WHEN status = 'new' THEN 'acknowledged' ELSE status END,
                acked_at = $2,
                ack_breached_at = COALESCE(ack_breached_at, $3),
                version = version + 1,
                updated_at = now()
          WHERE id = $1 RETURNING *`,
        [row.id, now, breached ? now : null]
      );
      await repo.addEvent(tx, row.id, {
        kind: 'acknowledged',
        actor: req.user,
        body: req.body?.note ? String(req.body.note).slice(0, 1000) : `Acknowledged by ${req.user.name}.`,
        meta: { within_sla: !breached }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'incident.acknowledge',
        entityType: 'incident',
        entityId: row.ref,
        before: { status: row.status, acked_at: row.acked_at },
        after: { status: rows[0].status, acked_at: now, within_sla: !breached },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    const fresh = await repo.findByRefOrId(db, updated.id);
    res.json({ incident: repo.serializeIncident(fresh) });
  })
);

router.post(
  '/api/incidents/:ref/status',
  requireAuth,
  requirePermission('incident.status'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const target = v.oneOf(req.body?.status, 'status', workflow.STATUSES);
    const note = req.body?.note ? String(req.body.note).slice(0, 1000) : null;

    if (target === 'closed' && req.user.role !== 'admin') {
      throw forbidden('forbidden_incident_close', 'Only an admin can close an incident.');
    }
    if (!workflow.canTransition(row.status, target)) {
      throw conflict('invalid_transition', `An incident cannot move from ${row.status} to ${target}.`, {
        from: row.status,
        to: target,
        allowed: workflow.allowedNext(row.status)
      });
    }
    if (target === 'closed') {
      const postmortem = await db.one(`SELECT status FROM postmortems WHERE incident_id = $1`, [row.id]);
      const blocked = workflow.closeBlockedReason(row, postmortem);
      if (blocked) {
        throw conflict(blocked, 'A published postmortem is required before this incident can be closed.');
      }
    }

    const now = new Date();
    const stamps = {
      mitigated_at: target === 'mitigated' ? now : row.mitigated_at,
      resolved_at: target === 'resolved' ? now : row.resolved_at,
      closed_at: target === 'closed' ? now : row.closed_at,
      acked_at: row.acked_at || (target === 'mitigated' || target === 'resolved' ? now : null)
    };

    const updated = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE incidents
            SET status = $2, mitigated_at = $3, resolved_at = $4, closed_at = $5,
                acked_at = COALESCE(acked_at, $6), version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING *`,
        [row.id, target, stamps.mitigated_at, stamps.resolved_at, stamps.closed_at, stamps.acked_at]
      );
      await repo.addEvent(tx, row.id, {
        kind: target === 'resolved' ? 'resolve' : target === 'closed' ? 'close' : 'status_change',
        actor: req.user,
        body: note || `Status changed from ${row.status} to ${target}.`,
        meta: { from: row.status, to: target }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'incident.status_change',
        entityType: 'incident',
        entityId: row.ref,
        before: { status: row.status },
        after: { status: target },
        note,
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    const fresh = await repo.findByRefOrId(db, updated.id);
    res.json({ incident: repo.serializeIncident(fresh) });
  })
);

router.post(
  '/api/incidents/:ref/severity',
  requireAuth,
  requirePermission('incident.severity'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const severity = v.oneOf(req.body?.severity, 'severity', sla.SEVERITY_KEYS);
    const reason = v.text(req.body?.reason, 'reason', { min: 5, max: 500 });
    if (severity === row.severity) throw conflict('severity_unchanged', 'The incident already has that severity.');

    const due = sla.deadlines(row.detected_at, severity);
    const updated = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE incidents
            SET severity = $2, severity_source = 'manual', sla_ack_minutes = $3, sla_resolve_minutes = $4,
                ack_due_at = $5, resolve_due_at = $6,
                postmortem_required = $7, version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING *`,
        [row.id, severity, due.slaAckMinutes, due.slaResolveMinutes, due.ackDueAt, due.resolveDueAt,
          severity === 'SEV1' || severity === 'SEV2']
      );
      await repo.addEvent(tx, row.id, {
        kind: 'severity_change',
        actor: req.user,
        body: `${row.severity} -> ${severity}: ${reason}`,
        meta: { from: row.severity, to: severity, reason }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'incident.severity_change',
        entityType: 'incident',
        entityId: row.ref,
        before: { severity: row.severity },
        after: { severity, reason },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    const fresh = await repo.findByRefOrId(db, updated.id);
    res.json({ incident: repo.serializeIncident(fresh) });
  })
);

router.post(
  '/api/incidents/:ref/assign',
  requireAuth,
  requirePermission('incident.assign'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const assigneeId = v.uuid(req.body?.assignee_id, 'assignee_id', { optional: true });
    let assignee = null;
    if (assigneeId) {
      assignee = await db.one(`SELECT id, name, email, team, role FROM users WHERE id = $1 AND active = true`, [assigneeId]);
      if (!assignee) throw badRequest('unknown_assignee', 'That user does not exist or is inactive.');
      assertCanAssign(req.user, row.service_team, assignee.team);
    }

    const updated = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE incidents SET assignee_id = $2, version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
        [row.id, assigneeId]
      );
      await repo.addEvent(tx, row.id, {
        kind: 'assignment',
        actor: req.user,
        body: assignee ? `Assigned to ${assignee.name} (${assignee.team}).` : 'Assignee cleared.',
        meta: { assignee_id: assigneeId }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'incident.assign',
        entityType: 'incident',
        entityId: row.ref,
        before: { assignee_id: row.assignee_id },
        after: { assignee_id: assigneeId },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    const fresh = await repo.findByRefOrId(db, updated.id);
    res.json({ incident: repo.serializeIncident(fresh) });
  })
);

router.post(
  '/api/incidents/:ref/comments',
  requireAuth,
  requirePermission('incident.comment'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const body = v.text(req.body?.body, 'body', { min: 1, max: 2000 });
    const event = await db.transaction(async (tx) => {
      const created = await repo.addEvent(tx, row.id, { kind: 'comment', actor: req.user, body });
      await audit.record(tx, {
        actor: req.user,
        action: 'incident.comment',
        entityType: 'incident',
        entityId: row.ref,
        after: { body: body.slice(0, 200) },
        ip: clientIp(req),
        requestId: req.id
      });
      return created;
    });
    res.status(201).json({ event: { id: event.id, kind: event.kind, body: event.body, at: event.created_at } });
  })
);

router.post(
  '/api/incidents/:ref/escalate',
  requireAuth,
  requirePermission('incident.escalate'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const reason = v.text(req.body?.reason, 'reason', { min: 5, max: 500 });

    const result = await db.transaction(async (tx) => {
      const primary = await repo.primaryOnCall(tx, row.service_team);
      const secondary = await tx.query(
        `SELECT u.id, u.name FROM oncall_shifts o JOIN users u ON u.id = o.user_id
          WHERE o.team = $1 AND o.level = 'secondary' AND o.starts_at <= now() AND o.ends_at > now()
          ORDER BY o.starts_at DESC LIMIT 1`,
        [row.service_team]
      );
      const targets = [primary, secondary.rows[0]].filter(Boolean);
      if (!targets.length) throw conflict('no_oncall', 'Nobody is on call for this team right now.');

      for (const target of targets) {
        await repo.createAlert(tx, {
          incidentId: row.id,
          kind: 'escalation',
          severity: row.severity,
          targetUserId: target.id,
          targetTeam: row.service_team,
          message: `${row.ref} escalated to ${target.name}: ${reason}`,
          payload: { ref: row.ref, reason }
        });
      }

      const commanderId = row.commander_id || primary?.id || null;
      await tx.query(
        `UPDATE incidents SET commander_id = COALESCE(commander_id, $2), version = version + 1, updated_at = now() WHERE id = $1`,
        [row.id, commanderId]
      );
      await repo.addEvent(tx, row.id, {
        kind: 'escalation',
        actor: req.user,
        body: `Escalated to ${targets.map((t) => t.name).join(', ')}: ${reason}`,
        meta: { targets: targets.map((t) => t.id), reason }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'incident.escalate',
        entityType: 'incident',
        entityId: row.ref,
        after: { reason, targets: targets.map((t) => t.name) },
        ip: clientIp(req),
        requestId: req.id
      });
      return { targets: targets.map((t) => ({ id: t.id, name: t.name })) };
    });

    res.json({ escalated_to: result.targets });
  })
);

router.put(
  '/api/incidents/:ref/postmortem',
  requireAuth,
  requirePermission('postmortem.write'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const summary = v.text(req.body?.summary, 'summary', { min: 10, max: 2000 });
    const impact = v.text(req.body?.impact, 'impact', { min: 5, max: 2000 });
    const rootCause = v.text(req.body?.root_cause, 'root_cause', { min: 10, max: 4000 });
    const detection = v.text(req.body?.detection, 'detection', { min: 0, max: 2000, optional: true });
    const response = v.text(req.body?.response, 'response', { min: 0, max: 4000, optional: true });
    const prevention = v.text(req.body?.prevention, 'prevention', { min: 0, max: 4000, optional: true });

    const existing = await db.one(`SELECT * FROM postmortems WHERE incident_id = $1`, [row.id]);
    if (existing?.status === 'published') {
      throw conflict('postmortem_published', 'A published postmortem is final. Create a new incident note instead.');
    }

    const saved = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO postmortems (incident_id, summary, impact, root_cause, detection, response, prevention, author_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (incident_id) DO UPDATE
           SET summary = EXCLUDED.summary, impact = EXCLUDED.impact, root_cause = EXCLUDED.root_cause,
               detection = EXCLUDED.detection, response = EXCLUDED.response, prevention = EXCLUDED.prevention,
               updated_at = now()
         RETURNING *`,
        [row.id, summary, impact, rootCause, detection, response, prevention, req.user.id]
      );
      await repo.addEvent(tx, row.id, {
        kind: 'postmortem',
        actor: req.user,
        body: existing ? 'Postmortem draft updated.' : 'Postmortem draft started.',
        meta: { postmortem_id: rows[0].id }
      });
      await audit.record(tx, {
        actor: req.user,
        action: existing ? 'postmortem.update' : 'postmortem.create',
        entityType: 'incident',
        entityId: row.ref,
        before: existing ? { summary: existing.summary.slice(0, 120) } : null,
        after: { summary: summary.slice(0, 120) },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    res.json({ postmortem: saved });
  })
);

router.post(
  '/api/incidents/:ref/postmortem/publish',
  requireAuth,
  requirePermission('postmortem.publish'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const existing = await db.one(`SELECT * FROM postmortems WHERE incident_id = $1`, [row.id]);
    if (!existing) throw conflict('postmortem_missing', 'Write the postmortem before publishing it.');
    if (existing.status === 'published') throw conflict('postmortem_published', 'This postmortem is already published.');
    if (row.status !== 'resolved' && row.status !== 'closed') {
      throw conflict('incident_not_resolved', 'A postmortem is published after the incident is resolved.');
    }

    const published = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE postmortems SET status = 'published', published_at = now(), updated_at = now()
          WHERE incident_id = $1 RETURNING *`,
        [row.id]
      );
      await repo.addEvent(tx, row.id, {
        kind: 'postmortem',
        actor: req.user,
        body: 'Postmortem published.',
        meta: { postmortem_id: existing.id }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'postmortem.publish',
        entityType: 'incident',
        entityId: row.ref,
        before: { status: existing.status },
        after: { status: 'published' },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    res.json({ postmortem: published });
  })
);

router.post(
  '/api/incidents/:ref/actions',
  requireAuth,
  requirePermission('action.write'),
  asyncHandler(async (req, res) => {
    const row = await loadIncidentOr404(db, req.params.ref);
    const title = v.text(req.body?.title, 'title', { min: 5, max: 300 });
    const ownerId = v.uuid(req.body?.owner_id, 'owner_id', { optional: true });
    const dueAt = req.body?.due_at ? v.isoDate(req.body.due_at, 'due_at') : null;
    const postmortem = await db.one(`SELECT id FROM postmortems WHERE incident_id = $1`, [row.id]);

    const created = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO action_items (incident_id, postmortem_id, title, owner_id, due_at)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [row.id, postmortem?.id || null, title, ownerId, dueAt]
      );
      await repo.addEvent(tx, row.id, {
        kind: 'action_item',
        actor: req.user,
        body: `Action item added: ${title}`,
        meta: { action_item_id: rows[0].id }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'action_item.create',
        entityType: 'incident',
        entityId: row.ref,
        after: { title, owner_id: ownerId, due_at: dueAt },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    res.status(201).json({ action_item: created });
  })
);

router.patch(
  '/api/actions/:id',
  requireAuth,
  requirePermission('action.write'),
  asyncHandler(async (req, res) => {
    const id = v.uuid(req.params.id, 'id');
    const status = v.oneOf(req.body?.status, 'status', ['open', 'in_progress', 'done', 'dropped']);
    const item = await db.one(
      `SELECT a.*, i.ref FROM action_items a JOIN incidents i ON i.id = a.incident_id WHERE a.id = $1`,
      [id]
    );
    if (!item) throw notFound('action_not_found', 'No action item with that id.');

    const updated = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE action_items SET status = $2, closed_at = CASE WHEN $2 IN ('done','dropped') THEN now() ELSE NULL END
          WHERE id = $1 RETURNING *`,
        [id, status]
      );
      await repo.addEvent(tx, item.incident_id, {
        kind: 'action_item',
        actor: req.user,
        body: `Action item "${item.title}" is now ${status}.`,
        meta: { action_item_id: id, status }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'action_item.update',
        entityType: 'incident',
        entityId: item.ref,
        before: { status: item.status },
        after: { status },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    res.json({ action_item: updated });
  })
);

module.exports = { router, CATEGORIES, IMPACTS, DATA_RISKS, CHANNELS };
