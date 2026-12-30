'use strict';

const express = require('express');
const db = require('../db');
const audit = require('../audit');
const repo = require('../repo');
const { asyncHandler, badRequest, notFound, clientIp } = require('../http');
const { requireAuth, requirePermission } = require('../auth');
const v = require('../validate');

const router = express.Router();

router.get(
  '/api/oncall',
  requireAuth,
  requirePermission('oncall.read'),
  asyncHandler(async (req, res) => {
    const [now, upcoming] = await Promise.all([
      repo.oncallNow(db),
      db.many(
        `SELECT o.team, o.level, o.starts_at, o.ends_at, u.name, u.email, u.job_title
           FROM oncall_shifts o JOIN users u ON u.id = o.user_id
          WHERE o.ends_at > now()
          ORDER BY o.starts_at ASC, o.team ASC
          LIMIT 24`
      )
    ]);
    res.json({ now, upcoming });
  })
);

router.get(
  '/api/oncall/schedule',
  requireAuth,
  requirePermission('oncall.read'),
  asyncHandler(async (req, res) => {
    const rows = await db.many(
      `SELECT o.id, o.team, o.level, o.starts_at, o.ends_at, u.id AS user_id, u.name
         FROM oncall_shifts o JOIN users u ON u.id = o.user_id
        WHERE o.ends_at > now() - interval '14 days'
        ORDER BY o.starts_at ASC, o.team, o.level`
    );
    res.json({ shifts: rows });
  })
);

router.post(
  '/api/oncall/page',
  requireAuth,
  requirePermission('oncall.page'),
  asyncHandler(async (req, res) => {
    const incidentRef = v.text(req.body?.incident_ref, 'incident_ref', { min: 3, max: 40 });
    const message = v.text(req.body?.message, 'message', { min: 5, max: 400 });
    const row = await repo.findByRefOrId(db, incidentRef);
    if (!row) throw notFound('incident_not_found', 'No incident with that reference.');

    const primary = await repo.primaryOnCall(db, row.service_team);
    if (!primary) throw badRequest('no_oncall', 'Nobody is on call for this team right now.');

    const alert = await db.transaction(async (tx) => {
      const created = await repo.createAlert(tx, {
        incidentId: row.id,
        kind: 'page',
        severity: row.severity,
        targetUserId: primary.id,
        targetTeam: row.service_team,
        message: `${row.ref}: ${message}`,
        payload: { ref: row.ref, message, paged_by: req.user.email }
      });
      await repo.addEvent(tx, row.id, {
        kind: 'page',
        actor: req.user,
        body: `Paged ${primary.name} (${row.service_team} on-call): ${message}`,
        meta: { user_id: primary.id }
      });
      await audit.record(tx, {
        actor: req.user,
        action: 'oncall.page',
        entityType: 'incident',
        entityId: row.ref,
        after: { target: primary.email, message },
        ip: clientIp(req),
        requestId: req.id
      });
      return created;
    });

    res.status(201).json({ alert });
  })
);

router.post(
  '/api/oncall/shifts',
  requireAuth,
  requirePermission('oncall.manage'),
  asyncHandler(async (req, res) => {
    const team = v.text(req.body?.team, 'team', { min: 2, max: 60 });
    const userId = v.uuid(req.body?.user_id, 'user_id');
    const level = v.oneOf(req.body?.level || 'primary', 'level', ['primary', 'secondary']);
    const startsAt = v.isoDate(req.body?.starts_at, 'starts_at');
    const endsAt = v.isoDate(req.body?.ends_at, 'ends_at');
    if (endsAt <= startsAt) throw badRequest('invalid_window', 'The shift has to end after it starts.');

    const user = await db.one(`SELECT id, name, team FROM users WHERE id = $1 AND active = true`, [userId]);
    if (!user) throw badRequest('unknown_user', 'That user does not exist or is inactive.');

    const created = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO oncall_shifts (team, user_id, level, starts_at, ends_at)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [team, userId, level, startsAt, endsAt]
      );
      await audit.record(tx, {
        actor: req.user,
        action: 'oncall.shift_create',
        entityType: 'oncall',
        entityId: rows[0].id,
        after: { team, level, user: user.name, starts_at: startsAt, ends_at: endsAt },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    res.status(201).json({ shift: created });
  })
);

module.exports = router;
