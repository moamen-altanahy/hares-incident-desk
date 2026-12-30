'use strict';

const { forbidden } = require('./http');

const ROLES = ['admin', 'responder', 'viewer'];

// Every permission the API checks. Handlers call can(role, action) before acting,
// so a missing entry here means nobody can do it.
const PERMISSIONS = {
  'incident.read': ['admin', 'responder', 'viewer'],
  'incident.create': ['admin', 'responder'],
  'incident.ack': ['admin', 'responder'],
  'incident.assign': ['admin', 'responder'],
  'incident.severity': ['admin'],
  'incident.status': ['admin', 'responder'],
  'incident.close': ['admin'],
  'incident.reopen': ['admin'],
  'incident.comment': ['admin', 'responder'],
  'incident.escalate': ['admin', 'responder'],
  'postmortem.write': ['admin', 'responder'],
  'postmortem.publish': ['admin'],
  'action.write': ['admin', 'responder'],
  'oncall.read': ['admin', 'responder', 'viewer'],
  'oncall.page': ['admin', 'responder'],
  'oncall.manage': ['admin'],
  'audit.read': ['admin'],
  'user.read': ['admin', 'responder'],
  'user.manage': ['admin'],
  'status.read': ['admin', 'responder', 'viewer']
};

function can(role, action) {
  const allowed = PERMISSIONS[action];
  if (!allowed) return false;
  return allowed.includes(role);
}

function assertCan(user, action) {
  if (!user) throw forbidden('unauthorized', 'Sign in to continue.');
  if (!can(user.role, action)) {
    throw forbidden('forbidden_' + action.replace(/\./g, '_'), `The ${user.role} role cannot perform ${action}.`);
  }
}

// A responder may assign an incident to themselves or a teammate, but only an
// admin can hand it to someone outside the incident's team.
function assertCanAssign(user, incidentTeam, targetTeam) {
  assertCan(user, 'incident.assign');
  if (user.role === 'admin') return;
  if (targetTeam && targetTeam !== incidentTeam) {
    throw forbidden('forbidden_cross_team_assign', 'A responder can only assign incidents inside their own team.');
  }
}

module.exports = { ROLES, PERMISSIONS, can, assertCan, assertCanAssign };
