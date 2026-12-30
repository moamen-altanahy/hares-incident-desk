'use strict';

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const config = require('./config');
const { unauthorized, forbidden } = require('./http');
const { parseCookies } = require('./http');
const { assertCan } = require('./rbac');

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16384;

function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('password must be at least 8 characters');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_COST, r: 8, p: 1 }).toString('hex');
  return `scrypt$${SCRYPT_COST}$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false;
  const cost = Number(parts[1]);
  const salt = parts[2];
  const digest = parts[3];
  // Reject a malformed record before hashing: an empty or short digest would
  // otherwise compare equal to an empty derivation.
  if (!Number.isInteger(cost) || cost < 4096 || cost > 1_048_576) return false;
  if (!/^[0-9a-f]{16,64}$/i.test(salt)) return false;
  if (!/^[0-9a-f]{128}$/i.test(digest)) return false;
  const expected = Buffer.from(digest, 'hex');
  let actual;
  try {
    actual = crypto.scryptSync(password, salt, expected.length, { N: cost, r: 8, p: 1 });
  } catch (_) {
    return false;
  }
  if (actual.length !== expected.length || actual.length !== SCRYPT_KEYLEN) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function signSession(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: user.role, team: user.team },
    config.authSecret,
    { expiresIn: config.sessionTtlSeconds, issuer: 'hares' }
  );
}

function verifySession(token) {
  try {
    const payload = jwt.verify(token, config.authSecret, { issuer: 'hares' });
    if (!payload || !payload.sub) return null;
    return { id: payload.sub, email: payload.email, name: payload.name, role: payload.role, team: payload.team };
  } catch (_) {
    return null;
  }
}

function setSessionCookie(res, token) {
  const parts = [
    `${config.sessionCookie}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${config.sessionTtlSeconds}`
  ];
  if (config.isProduction) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  const parts = [`${config.sessionCookie}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (config.isProduction) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// Resolves the signed-in user on every request; a stale or forged cookie simply
// means "not signed in" rather than an error.
function attachUser(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[config.sessionCookie];
  req.user = token ? verifySession(token) : null;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return next(unauthorized());
  next();
}

function requirePermission(action) {
  return function guard(req, res, next) {
    try {
      if (!req.user) throw unauthorized();
      assertCan(req.user, action);
      next();
    } catch (error) {
      next(error);
    }
  };
}

function requireAdmin(req, res, next) {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'admin') return next(forbidden('forbidden_admin', 'Only an admin can do that.'));
  next();
}

module.exports = {
  hashPassword,
  verifyPassword,
  signSession,
  verifySession,
  setSessionCookie,
  clearSessionCookie,
  attachUser,
  requireAuth,
  requirePermission,
  requireAdmin
};
