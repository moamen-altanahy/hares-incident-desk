'use strict';

const express = require('express');
const db = require('../db');
const audit = require('../audit');
const { asyncHandler, unauthorized, badRequest, rateLimit, clientIp } = require('../http');
const { verifyPassword, signSession, setSessionCookie, clearSessionCookie } = require('../auth');
const v = require('../validate');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 5 * 60_000,
  max: 12,
  message: 'Too many sign-in attempts. Wait a few minutes.'
});

router.post(
  '/api/auth/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const email = v.email(req.body?.email, 'email');
    const password = v.text(req.body?.password, 'password', { min: 1, max: 200 });

    const user = await db.one(
      `SELECT id, email, name, role, team, job_title, password_hash, active FROM users WHERE email = $1`,
      [email]
    );

    // Same message and roughly the same work whether the email exists or not.
    const ok = user ? verifyPassword(password, user.password_hash) : verifyPassword(password, 'scrypt$16384$00$00');
    if (!user || !ok || !user.active) {
      await audit.record(db, {
        action: 'auth.login_failed',
        entityType: 'user',
        entityId: user?.id || null,
        ip: clientIp(req),
        requestId: req.id,
        note: email
      });
      throw unauthorized('invalid_credentials', 'Email or password is wrong.');
    }

    const token = signSession(user);
    setSessionCookie(res, token);
    await audit.record(db, {
      actor: user,
      action: 'auth.login',
      entityType: 'user',
      entityId: user.id,
      ip: clientIp(req),
      requestId: req.id
    });

    res.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, team: user.team, job_title: user.job_title }
    });
  })
);

router.post(
  '/api/auth/logout',
  asyncHandler(async (req, res) => {
    clearSessionCookie(res);
    if (req.user) {
      await audit.record(db, {
        actor: req.user,
        action: 'auth.logout',
        entityType: 'user',
        entityId: req.user.id,
        ip: clientIp(req),
        requestId: req.id
      });
    }
    res.json({ ok: true });
  })
);

router.get(
  '/api/auth/me',
  asyncHandler(async (req, res) => {
    if (!req.user) return res.json({ user: null });
    const user = await db.one(
      `SELECT id, email, name, role, team, job_title, active FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (!user || !user.active) {
      clearSessionCookie(res);
      return res.json({ user: null });
    }
    res.json({ user });
  })
);

// The demo logins are published on purpose: a visitor has to be able to try the
// role-based access without an invite.
router.get(
  '/api/auth/demo-accounts',
  asyncHandler(async (req, res) => {
    const rows = await db.many(
      `SELECT email, name, role, team, job_title FROM users
        WHERE active = true AND email LIKE '%@hares.app'
        ORDER BY CASE role WHEN 'admin' THEN 1 WHEN 'responder' THEN 2 ELSE 3 END, name`
    );
    res.json({ accounts: rows, password: process.env.DEMO_PASSWORD || 'Hares-demo-2026' });
  })
);

router.patch(
  '/api/auth/password',
  asyncHandler(async (req, res) => {
    if (!req.user) throw unauthorized();
    const current = v.text(req.body?.current_password, 'current_password', { min: 1, max: 200 });
    const next = v.text(req.body?.new_password, 'new_password', { min: 10, max: 200 });
    const row = await db.one(`SELECT password_hash FROM users WHERE id = $1`, [req.user.id]);
    if (!row || !verifyPassword(current, row.password_hash)) {
      throw badRequest('wrong_password', 'The current password is wrong.');
    }
    const { hashPassword } = require('../auth');
    await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [req.user.id, hashPassword(next)]);
    await audit.record(db, {
      actor: req.user,
      action: 'auth.password_changed',
      entityType: 'user',
      entityId: req.user.id,
      ip: clientIp(req),
      requestId: req.id
    });
    res.json({ ok: true });
  })
);

module.exports = router;
