'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const sla = require('../src/sla');
const workflow = require('../src/workflow');
const { can, PERMISSIONS, assertCan, assertCanAssign } = require('../src/rbac');
const { hashPassword, verifyPassword } = require('../src/auth');

test('severity rules: data exposure on a critical service is SEV1', () => {
  assert.equal(
    sla.suggestSeverity({ impact: 'many_customers', dataRisk: 'confirmed_exposure', serviceTier: 'critical' }),
    'SEV1'
  );
});

test('severity rules: a single internal report with no data risk is SEV4', () => {
  assert.equal(
    sla.suggestSeverity({ impact: 'internal_only', dataRisk: 'no_data_risk', serviceTier: 'internal' }),
    'SEV4'
  );
});

test('severity rules: every answer combination lands on a known severity', () => {
  const impacts = Object.keys(sla.IMPACT_WEIGHT);
  const risks = Object.keys(sla.DATA_WEIGHT);
  const tiers = Object.keys(sla.TIER_WEIGHT);
  for (const impact of impacts) {
    for (const dataRisk of risks) {
      for (const serviceTier of tiers) {
        const severity = sla.suggestSeverity({ impact, dataRisk, serviceTier });
        assert.ok(sla.SEVERITY_KEYS.includes(severity), `${impact}/${dataRisk}/${serviceTier} -> ${severity}`);
      }
    }
  }
});

test('severity rules: more impact never lowers the severity', () => {
  const order = ['SEV4', 'SEV3', 'SEV2', 'SEV1'];
  const high = sla.suggestSeverity({ impact: 'all_customers', dataRisk: 'confirmed_exposure', serviceTier: 'critical' });
  const low = sla.suggestSeverity({ impact: 'internal_only', dataRisk: 'no_data_risk', serviceTier: 'internal' });
  assert.ok(order.indexOf(high) > order.indexOf(low));
});

test('deadlines are detected_at plus the target for the severity', () => {
  const detected = new Date('2026-12-01T10:00:00Z');
  const sev1 = sla.deadlines(detected, 'SEV1');
  assert.equal(sev1.slaAckMinutes, 15);
  assert.equal(sev1.ackDueAt.toISOString(), '2026-12-01T10:15:00.000Z');
  assert.equal(sev1.resolveDueAt.toISOString(), '2026-12-01T14:00:00.000Z');

  const sev4 = sla.deadlines(detected, 'SEV4');
  assert.equal(sev4.resolveDueAt.toISOString(), '2026-12-08T10:00:00.000Z');
});

test('sla state reports an unacknowledged incident as late once the target passes', () => {
  const incident = {
    detected_at: '2026-12-01T10:00:00Z',
    ack_due_at: '2026-12-01T10:15:00Z',
    resolve_due_at: '2026-12-01T14:00:00Z',
    acked_at: null,
    resolved_at: null,
    ack_breached_at: null,
    resolve_breached_at: null
  };
  const early = sla.slaState(incident, new Date('2026-12-01T10:10:00Z'));
  assert.equal(early.ackBreached, false);
  assert.equal(early.ackRemainingMinutes, 5);

  const late = sla.slaState(incident, new Date('2026-12-01T10:45:00Z'));
  assert.equal(late.ackBreached, true);
  assert.equal(late.ackOverdueMinutes, 30);
  assert.equal(late.resolveBreached, false);
});

test('sla state stops counting once the incident is acknowledged', () => {
  const incident = {
    ack_due_at: '2026-12-01T10:15:00Z',
    resolve_due_at: '2026-12-01T14:00:00Z',
    acked_at: '2026-12-01T10:05:00Z',
    resolved_at: null,
    ack_breached_at: null,
    resolve_breached_at: null
  };
  const state = sla.slaState(incident, new Date('2026-12-01T12:00:00Z'));
  assert.equal(state.ackBreached, false);
  assert.equal(state.ackRemainingMinutes, null);
});

test('triage order puts breached and severe incidents first', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const base = { acked_at: null, resolved_at: null, ack_breached_at: null, resolve_breached_at: null, ack_due_at: '2026-12-01T23:00:00Z', resolve_due_at: '2026-12-02T23:00:00Z' };
  const incidents = [
    { ...base, ref: 'A', severity: 'SEV4', detected_at: '2026-12-01T11:00:00Z' },
    { ...base, ref: 'B', severity: 'SEV2', detected_at: '2026-12-01T10:00:00Z' },
    { ...base, ref: 'C', severity: 'SEV3', ack_due_at: '2026-12-01T09:00:00Z', detected_at: '2026-12-01T08:00:00Z' }
  ];
  assert.deepEqual(sla.triageOrder(incidents, now).map((i) => i.ref), ['C', 'B', 'A']);
});

test('references are padded to four digits and carry the year', () => {
  assert.equal(sla.formatRef(2026, 7), 'INC-2026-0007');
  assert.equal(sla.formatRef(2026, 1234), 'INC-2026-1234');
});

test('status transitions follow the table', () => {
  assert.equal(workflow.canTransition('new', 'acknowledged'), true);
  assert.equal(workflow.canTransition('acknowledged', 'resolved'), true);
  assert.equal(workflow.canTransition('resolved', 'closed'), true);
  assert.equal(workflow.canTransition('new', 'closed'), false);
  assert.equal(workflow.canTransition('closed', 'acknowledged'), false);
  assert.equal(workflow.canTransition('mitigated', 'new'), false);
});

test('closing a SEV1 needs a published postmortem', () => {
  const incident = { postmortem_required: true };
  assert.equal(workflow.closeBlockedReason(incident, null), 'postmortem_required');
  assert.equal(workflow.closeBlockedReason(incident, { status: 'draft' }), 'postmortem_not_published');
  assert.equal(workflow.closeBlockedReason(incident, { status: 'published' }), null);
  assert.equal(workflow.closeBlockedReason({ postmortem_required: false }, null), null);
});

test('role matrix: viewers read but never write', () => {
  assert.equal(can('viewer', 'incident.read'), true);
  assert.equal(can('viewer', 'incident.create'), false);
  assert.equal(can('viewer', 'incident.ack'), false);
  assert.equal(can('viewer', 'audit.read'), false);
});

test('role matrix: only admins change severity, close, or manage users', () => {
  assert.equal(can('responder', 'incident.severity'), false);
  assert.equal(can('responder', 'incident.close'), false);
  assert.equal(can('responder', 'postmortem.publish'), false);
  assert.equal(can('responder', 'user.manage'), false);
  assert.equal(can('admin', 'incident.close'), true);
  assert.equal(can('admin', 'user.manage'), true);
});

test('every permission lists at least one role and only known roles', () => {
  for (const [action, roles] of Object.entries(PERMISSIONS)) {
    assert.ok(roles.length > 0, action);
    for (const role of roles) assert.ok(['admin', 'responder', 'viewer'].includes(role), `${action}: ${role}`);
  }
});

test('assertCan throws a 403 for a missing permission', () => {
  assert.throws(() => assertCan({ role: 'viewer' }, 'incident.create'), (error) => error.status === 403);
});

test('a responder cannot assign an incident to another team', () => {
  assert.throws(
    () => assertCanAssign({ role: 'responder' }, 'backend', 'payments'),
    (error) => error.code === 'forbidden_cross_team_assign'
  );
  assert.doesNotThrow(() => assertCanAssign({ role: 'responder' }, 'backend', 'backend'));
  assert.doesNotThrow(() => assertCanAssign({ role: 'admin' }, 'backend', 'payments'));
});

test('passwords hash with a salt and verify', () => {
  const hash = hashPassword('correct horse battery staple');
  assert.match(hash, /^scrypt\$16384\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(verifyPassword('correct horse battery staple', hash), true);
  assert.equal(verifyPassword('wrong password', hash), false);
  assert.notEqual(hash, hashPassword('correct horse battery staple'));
});

test('a corrupted hash never verifies', () => {
  assert.equal(verifyPassword('anything', 'not-a-hash'), false);
  assert.equal(verifyPassword('anything', 'scrypt$16384$zz$zz'), false);
});
