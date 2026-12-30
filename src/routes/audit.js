'use strict';

const express = require('express');
const db = require('../db');
const { asyncHandler } = require('../http');
const { requireAuth, requirePermission } = require('../auth');
const v = require('../validate');

const router = express.Router();

router.get(
  '/api/audit',
  requireAuth,
  requirePermission('audit.read'),
  asyncHandler(async (req, res) => {
    const limit = req.query.limit ? v.integer(req.query.limit, 'limit', { min: 1, max: 200 }) : 50;
    const offset = req.query.offset ? v.integer(req.query.offset, 'offset', { min: 0, max: 100000 }) : 0;
    const action = req.query.action ? String(req.query.action).slice(0, 60) : null;
    const actor = req.query.actor ? String(req.query.actor).slice(0, 120) : null;
    const entity = req.query.entity_id ? String(req.query.entity_id).slice(0, 60) : null;

    const where = [];
    const params = [];
    if (action) {
      params.push(`${action}%`);
      where.push(`action LIKE $${params.length}`);
    }
    if (actor) {
      params.push(`%${actor}%`);
      where.push(`actor_email ILIKE $${params.length}`);
    }
    if (entity) {
      params.push(entity);
      where.push(`entity_id = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    params.push(limit, offset);
    const [rows, count] = await Promise.all([
      db.many(
        `SELECT id, at, actor_email, actor_role, action, entity_type, entity_id, ip, request_id, note
           FROM audit_log ${clause} ORDER BY at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      ),
      db.one(`SELECT count(*)::int AS total FROM audit_log ${clause}`, params.slice(0, params.length - 2))
    ]);

    res.json({ total: count.total, limit, offset, entries: rows });
  })
);

router.get(
  '/api/audit/actions',
  requireAuth,
  requirePermission('audit.read'),
  asyncHandler(async (req, res) => {
    const rows = await db.many(`SELECT action, count(*)::int AS count FROM audit_log GROUP BY action ORDER BY count DESC`);
    res.json({ actions: rows });
  })
);

module.exports = router;
