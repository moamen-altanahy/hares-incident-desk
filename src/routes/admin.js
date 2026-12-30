'use strict';

const express = require('express');
const db = require('../db');
const audit = require('../audit');
const { asyncHandler, badRequest, notFound, clientIp } = require('../http');
const { requireAuth, requirePermission } = require('../auth');
const { ROLES } = require('../rbac');
const v = require('../validate');

const router = express.Router();

router.get(
  '/api/users',
  requireAuth,
  requirePermission('user.read'),
  asyncHandler(async (req, res) => {
    const rows = await db.many(
      `SELECT u.id, u.email, u.name, u.role, u.team, u.job_title, u.active,
              (SELECT count(*)::int FROM incidents i WHERE i.assignee_id = u.id AND i.status NOT IN ('closed','resolved')) AS open_incidents
         FROM users u ORDER BY u.role, u.name`
    );
    res.json({ users: rows });
  })
);

router.patch(
  '/api/users/:id',
  requireAuth,
  requirePermission('user.manage'),
  asyncHandler(async (req, res) => {
    const id = v.uuid(req.params.id, 'id');
    const existing = await db.one(`SELECT id, email, name, role, active FROM users WHERE id = $1`, [id]);
    if (!existing) throw notFound('user_not_found', 'No user with that id.');
    if (existing.id === req.user.id && req.body.role && req.body.role !== 'admin') {
      throw badRequest('cannot_demote_self', 'You cannot remove your own admin role.');
    }

    const role = req.body.role ? v.oneOf(req.body.role, 'role', ROLES) : existing.role;
    const active = req.body.active === undefined ? existing.active : v.boolean(req.body.active, 'active');

    const updated = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE users SET role = $2, active = $3 WHERE id = $1 RETURNING id, email, name, role, active`,
        [id, role, active]
      );
      await audit.record(tx, {
        actor: req.user,
        action: 'user.update',
        entityType: 'user',
        entityId: existing.email,
        before: { role: existing.role, active: existing.active },
        after: { role, active },
        ip: clientIp(req),
        requestId: req.id
      });
      return rows[0];
    });

    res.json({ user: updated });
  })
);

module.exports = router;
