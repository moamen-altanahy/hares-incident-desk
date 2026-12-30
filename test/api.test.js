'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The suite truncates tables, so it refuses to run against anything that is not
// a database named for tests.
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl || !/test/i.test(testUrl)) {
  throw new Error('TEST_DATABASE_URL must point at a database whose name contains "test"');
}
process.env.DATABASE_URL = testUrl;
process.env.AUTH_SECRET = 'test-secret-0123456789abcdef';
process.env.SWEEP_TOKEN = 'test-sweep-token';
process.env.NODE_ENV = 'test';

const db = require('../src/db');
const app = require('../src/app');
const { hashPassword } = require('../src/auth');

const PASSWORD = 'Test-password-1';
let server;
let base;
const cookies = {};

async function call(route, { method = 'GET', body, cookie, ip, raw } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (ip) headers['x-forwarded-for'] = ip;
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
  return { status: response.status, json, text, headers: response.headers };
}

async function login(email, ip = '10.0.0.1') {
  const result = await call('/api/auth/login', { method: 'POST', body: { email, password: PASSWORD }, ip });
  assert.equal(result.status, 200, `login ${email}: ${result.text}`);
  const setCookie = result.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  cookies[email] = cookie;
  return cookie;
}

test.before(async () => {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await db.query(schema);
  await db.query(`TRUNCATE audit_log, health_checks, alerts, oncall_shifts, action_items, postmortems,
                  incident_events, incidents, services, users RESTART IDENTITY CASCADE`);
  await db.query(`ALTER SEQUENCE incident_ref_seq RESTART WITH 1`);

  const hash = hashPassword(PASSWORD);
  const insertUser = async (email, name, role, team) => {
    const { rows } = await db.query(
      `INSERT INTO users (email, name, password_hash, role, team, job_title) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [email, name, hash, role, team, `${role} account`]
    );
    return rows[0].id;
  };
  const admin = await insertUser('admin@test.local', 'Ada Admin', 'admin', 'security');
  const responder = await insertUser('resp@test.local', 'Rami Responder', 'responder', 'backend');
  const responder2 = await insertUser('resp2@test.local', 'Rana Responder', 'responder', 'payments');
  const viewer = await insertUser('viewer@test.local', 'Vera Viewer', 'viewer', 'support');
  assert.ok(admin && responder && responder2 && viewer);

  const insertService = async (slug, name, tier, team) => {
    const { rows } = await db.query(
      `INSERT INTO services (slug, name, tier, owner_team) VALUES ($1,$2,$3,$4) RETURNING id`,
      [slug, name, tier, team]
    );
    return rows[0].id;
  };
  await insertService('api', 'Customer API', 'critical', 'backend');
  await insertService('pay', 'Payments', 'important', 'payments');
  await insertService('wiki', 'Wiki', 'internal', 'internal-tools');

  const now = Date.now();
  for (const team of ['security', 'backend', 'payments']) {
    for (const level of ['primary', 'secondary']) {
      const user = team === 'payments' ? responder2 : team === 'backend' ? responder : admin;
      await db.query(
        `INSERT INTO oncall_shifts (team, user_id, level, starts_at, ends_at)
         VALUES ($1,$2,$3,$4,$5)`,
        [team, user, level, new Date(now - 86_400_000), new Date(now + 6 * 86_400_000)]
      );
    }
  }

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.close();
});

test('health endpoint answers without a session', async () => {
  const result = await call('/api/health');
  assert.equal(result.status, 200);
  assert.equal(result.json.status, 'ok');
  assert.ok(result.headers.get('x-request-id'));
});

test('security headers are set on every response', async () => {
  const result = await call('/api/health');
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(result.headers.get('x-frame-options'), 'DENY');
  assert.match(result.headers.get('content-security-policy'), /default-src 'self'/);
  assert.ok(result.headers.get('referrer-policy'));
});

test('a request id sent by the caller is echoed back', async () => {
  const response = await fetch(`${base}/api/health`, { headers: { 'x-request-id': 'trace-abc-123' } });
  assert.equal(response.headers.get('x-request-id'), 'trace-abc-123');
});

test('an unknown API route answers 404 as JSON', async () => {
  const result = await call('/api/does-not-exist');
  assert.equal(result.status, 404);
  assert.equal(result.json.error.code, 'not_found');
});

test('the wrong password is rejected', async () => {
  const result = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@test.local', password: 'nope-nope-nope' },
    ip: '10.0.0.90'
  });
  assert.equal(result.status, 401);
  assert.equal(result.json.error.code, 'invalid_credentials');
});

test('an unknown account is rejected with the same code', async () => {
  const result = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'nobody@test.local', password: 'whatever-1' },
    ip: '10.0.0.91'
  });
  assert.equal(result.status, 401);
  assert.equal(result.json.error.code, 'invalid_credentials');
});

test('each role can sign in and read itself', async () => {
  for (const [email, role] of [['admin@test.local', 'admin'], ['resp@test.local', 'responder'], ['viewer@test.local', 'viewer']]) {
    const cookie = await login(email, `10.1.0.${email.length}`);
    const me = await call('/api/auth/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.role, role);
  }
});

test('a viewer cannot create an incident', async () => {
  const result = await call('/api/incidents', {
    method: 'POST',
    cookie: cookies['viewer@test.local'],
    body: {
      title: 'Viewer tries to file an incident',
      description: 'This should be refused by the role check.',
      service: 'api',
      category: 'phishing',
      reporter_name: 'Vera Viewer',
      impact: 'some_customers',
      data_risk: 'no_data_risk'
    }
  });
  assert.equal(result.status, 403);
  assert.equal(result.json.error.code, 'forbidden_incident_create');
});

let createdRef;
let createdId;

test('a responder files an incident and the rules set the severity', async () => {
  const result = await call('/api/incidents', {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: {
      title: 'Suspicious login on the customer API',
      description: 'Three sign-ins from an address range we do not use, all on the same account.',
      service: 'pay',
      category: 'unauthorized_access',
      reporter_name: 'Rami Responder',
      impact: 'some_customers',
      data_risk: 'no_data_risk'
    }
  });
  assert.equal(result.status, 201, result.text);
  assert.equal(result.json.incident.severity, 'SEV3');
  assert.equal(result.json.incident.status, 'new');
  assert.ok(result.json.incident.ref.startsWith('INC-'));
  createdRef = result.json.incident.ref;
  createdId = result.json.incident.id;
});

test('the public intake works without a session and ignores a requested severity', async () => {
  const result = await call('/api/public/incidents', {
    method: 'POST',
    ip: '10.2.0.1',
    body: {
      title: 'Customer data visible to another account',
      description: 'A customer reports seeing another company invoice in their portal after a refresh.',
      service: 'api',
      category: 'data_exposure',
      reporter_name: 'Outside Reporter',
      reporter_email: 'reporter@example.com',
      impact: 'all_customers',
      data_risk: 'confirmed_exposure',
      severity: 'SEV4'
    }
  });
  assert.equal(result.status, 201, result.text);
  assert.equal(result.json.incident.severity, 'SEV1');
});

test('the public intake validates its input', async () => {
  const result = await call('/api/public/incidents', {
    method: 'POST',
    ip: '10.2.0.2',
    body: { title: 'short', description: 'too short', service: 'api', category: 'phishing', reporter_name: 'X', impact: 'some_customers', data_risk: 'no_data_risk' }
  });
  assert.equal(result.status, 400);
  assert.match(result.json.error.code, /^invalid_/);
});

test('a responder cannot set a severity that differs from the rule', async () => {
  const result = await call(`/api/incidents/${createdRef}/severity`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { severity: 'SEV1', reason: 'It feels worse than the rule says' }
  });
  assert.equal(result.status, 403);
  assert.equal(result.json.error.code, 'forbidden_incident_severity');
});

test('an admin can override the severity and the deadlines follow', async () => {
  const result = await call(`/api/incidents/${createdRef}/severity`, {
    method: 'POST',
    cookie: cookies['admin@test.local'],
    body: { severity: 'SEV2', reason: 'Payments is in the path, raising it one level' }
  });
  assert.equal(result.status, 200, result.text);
  assert.equal(result.json.incident.severity, 'SEV2');
  assert.equal(result.json.incident.severity_source, 'manual');
  assert.equal(result.json.incident.sla.ack_minutes, 30);
  assert.equal(result.json.incident.postmortem_required, true);
});

test('acknowledging moves the incident and writes the timeline', async () => {
  const result = await call(`/api/incidents/${createdRef}/ack`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { note: 'Picked it up, checking the sign-in logs.' }
  });
  assert.equal(result.status, 200, result.text);
  assert.equal(result.json.incident.status, 'acknowledged');
  assert.ok(result.json.incident.acked_at);

  const detail = await call(`/api/incidents/${createdRef}`, { cookie: cookies['resp@test.local'] });
  const kinds = detail.json.timeline.map((event) => event.kind);
  assert.ok(kinds.includes('report'));
  assert.ok(kinds.includes('triage'));
  assert.ok(kinds.includes('acknowledged'));
});

test('acknowledging twice is refused', async () => {
  const result = await call(`/api/incidents/${createdRef}/ack`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: {}
  });
  assert.equal(result.status, 409);
  assert.equal(result.json.error.code, 'already_acknowledged');
});

test('a status jump the table does not allow is refused', async () => {
  const fresh = await call('/api/incidents', {
    method: 'POST',
    cookie: cookies['admin@test.local'],
    body: {
      title: 'Phishing message reported by two staff members',
      description: 'Both forwarded the same message with a lookalike sign-in link.',
      service: 'wiki',
      category: 'phishing',
      reporter_name: 'Ada Admin',
      impact: 'internal_only',
      data_risk: 'no_data_risk'
    }
  });
  assert.equal(fresh.status, 201);
  const result = await call(`/api/incidents/${fresh.json.incident.ref}/status`, {
    method: 'POST',
    cookie: cookies['admin@test.local'],
    body: { status: 'closed' }
  });
  assert.equal(result.status, 409);
  assert.equal(result.json.error.code, 'invalid_transition');
});

test('a responder cannot close, and closing needs a published postmortem', async () => {
  const resolved = await call(`/api/incidents/${createdRef}/status`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { status: 'resolved', note: 'Sessions revoked and the account reset.' }
  });
  assert.equal(resolved.status, 200, resolved.text);
  assert.equal(resolved.json.incident.status, 'resolved');

  const responderClose = await call(`/api/incidents/${createdRef}/status`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { status: 'closed' }
  });
  assert.equal(responderClose.status, 403);
  assert.equal(responderClose.json.error.code, 'forbidden_incident_close');

  const adminClose = await call(`/api/incidents/${createdRef}/status`, {
    method: 'POST',
    cookie: cookies['admin@test.local'],
    body: { status: 'closed' }
  });
  assert.equal(adminClose.status, 409);
  assert.equal(adminClose.json.error.code, 'postmortem_required');
});

test('the postmortem has to be written by a responder and published by an admin', async () => {
  const write = await call(`/api/incidents/${createdRef}/postmortem`, {
    method: 'PUT',
    cookie: cookies['resp@test.local'],
    body: {
      summary: 'Three sign-ins from an unfamiliar range on one customer account.',
      impact: 'No data changed; the account owner was notified.',
      root_cause: 'A password reused from an older breach matched the account.',
      detection: 'The impossible-travel alert fired.',
      response: 'Sessions revoked, password reset, range blocked.',
      prevention: 'Add breached-password checks at sign-in.'
    }
  });
  assert.equal(write.status, 200, write.text);
  assert.equal(write.json.postmortem.status, 'draft');

  const responderPublish = await call(`/api/incidents/${createdRef}/postmortem/publish`, {
    method: 'POST',
    cookie: cookies['resp@test.local']
  });
  assert.equal(responderPublish.status, 403);

  const adminPublish = await call(`/api/incidents/${createdRef}/postmortem/publish`, {
    method: 'POST',
    cookie: cookies['admin@test.local']
  });
  assert.equal(adminPublish.status, 200, adminPublish.text);
  assert.equal(adminPublish.json.postmortem.status, 'published');

  const close = await call(`/api/incidents/${createdRef}/status`, {
    method: 'POST',
    cookie: cookies['admin@test.local'],
    body: { status: 'closed' }
  });
  assert.equal(close.status, 200, close.text);
  assert.equal(close.json.incident.status, 'closed');
});

test('a comment lands on the timeline', async () => {
  const comment = await call(`/api/incidents/${createdRef}/comments`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { body: 'Added the range to the block list for good.' }
  });
  assert.equal(comment.status, 201);
  const detail = await call(`/api/incidents/${createdRef}`, { cookie: cookies['resp@test.local'] });
  assert.ok(detail.json.timeline.some((event) => event.body === 'Added the range to the block list for good.'));
});

test('a responder cannot assign across teams but can assign inside their own', async () => {
  const other = await call('/api/incidents', {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: {
      title: 'Debug endpoint answering on the production API',
      description: 'The debug route is reachable from the internet and prints the environment name.',
      service: 'api',
      category: 'misconfiguration',
      reporter_name: 'Rami Responder',
      impact: 'internal_only',
      data_risk: 'no_data_risk'
    }
  });
  assert.equal(other.status, 201);
  const ref = other.json.incident.ref;

  const users = await call('/api/users', { cookie: cookies['admin@test.local'] });
  const paymentsUser = users.json.users.find((user) => user.email === 'resp2@test.local');

  const crossTeam = await call(`/api/incidents/${ref}/assign`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { assignee_id: paymentsUser.id }
  });
  assert.equal(crossTeam.status, 403);
  assert.equal(crossTeam.json.error.code, 'forbidden_cross_team_assign');

  const self = await call('/api/users', { cookie: cookies['admin@test.local'] });
  const me = self.json.users.find((user) => user.email === 'resp@test.local');
  const ownTeam = await call(`/api/incidents/${ref}/assign`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { assignee_id: me.id }
  });
  assert.equal(ownTeam.status, 200, ownTeam.text);
  assert.equal(ownTeam.json.incident.assignee.email, 'resp@test.local');
});

test('escalation pages the on-call engineer and records who took command', async () => {
  const created = await call('/api/incidents', {
    method: 'POST',
    cookie: cookies['admin@test.local'],
    body: {
      title: 'Credential stuffing against the login endpoint',
      description: 'Thousands of attempts in a few minutes against a list of customer emails.',
      service: 'api',
      category: 'credential_compromise',
      reporter_name: 'Ada Admin',
      impact: 'many_customers',
      data_risk: 'suspected_exposure'
    }
  });
  assert.equal(created.status, 201);
  const ref = created.json.incident.ref;

  const escalated = await call(`/api/incidents/${ref}/escalate`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { reason: 'Need a second pair of hands on the log review' }
  });
  assert.equal(escalated.status, 200, escalated.text);
  assert.ok(escalated.json.escalated_to.length >= 1);

  const detail = await call(`/api/incidents/${ref}`, { cookie: cookies['admin@test.local'] });
  assert.ok(detail.json.incident.commander);
  assert.ok(detail.json.alerts.some((alert) => alert.kind === 'escalation'));
});

test('the incident list filters and paginates', async () => {
  const result = await call('/api/incidents?severity=SEV2&limit=5', { cookie: cookies['admin@test.local'] });
  assert.equal(result.status, 200);
  assert.ok(result.json.items.every((incident) => incident.severity === 'SEV2'));
  assert.ok(result.json.items.length <= 5);
  assert.ok(result.json.total >= 1);

  const search = await call('/api/incidents?q=credential', { cookie: cookies['admin@test.local'] });
  assert.ok(search.json.items.length >= 1);
});

test('the dashboard returns the counts the page shows', async () => {
  const result = await call('/api/dashboard', { cookie: cookies['viewer@test.local'] });
  assert.equal(result.status, 200);
  for (const key of ['open', 'by_status', 'by_severity', 'ack_overdue', 'resolve_overdue']) {
    assert.ok(key in result.json.totals, key);
  }
  assert.ok(Array.isArray(result.json.trend));
  assert.ok(result.json.oncall.length >= 1);
  assert.ok('ack_compliance' in result.json.metrics);
});

test('the audit log is readable by admins only', async () => {
  const denied = await call('/api/audit', { cookie: cookies['viewer@test.local'] });
  assert.equal(denied.status, 403);

  const allowed = await call('/api/audit', { cookie: cookies['admin@test.local'] });
  assert.equal(allowed.status, 200);
  assert.ok(allowed.json.entries.length > 0);
  const actions = allowed.json.entries.map((entry) => entry.action);
  assert.ok(actions.includes('incident.create'));
  assert.ok(actions.includes('incident.acknowledge'));
});

test('the audit table refuses an update', async () => {
  await assert.rejects(
    () => db.query(`UPDATE audit_log SET action = 'tampered' WHERE id = (SELECT min(id) FROM audit_log)`),
    (error) => /append-only/.test(error.message)
  );
});

test('the sweep refuses a wrong token', async () => {
  const result = await call('/api/internal/sweep', { method: 'POST', body: {} });
  assert.equal(result.status, 403);
  assert.equal(result.json.error.code, 'bad_sweep_token');
});

test('the sweep records a health check and marks a passed SLA', async () => {
  const old = new Date(Date.now() - 3 * 86_400_000);
  const created = await call('/api/incidents', {
    method: 'POST',
    cookie: cookies['admin@test.local'],
    body: {
      title: 'Old unacknowledged incident for the sweep',
      description: 'Created with a detection time three days ago so the sweep must flag it.',
      service: 'pay',
      category: 'malware',
      reporter_name: 'Ada Admin',
      impact: 'some_customers',
      data_risk: 'no_data_risk',
      detected_at: old.toISOString()
    }
  });
  assert.equal(created.status, 201, created.text);

  const sweep = await fetch(`${base}/api/internal/sweep`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-sweep-token' }
  });
  const body = await sweep.json();
  assert.equal(sweep.status, 200);
  assert.equal(body.ok, true);
  assert.ok(body.ack_breaches >= 1);

  const detail = await call(`/api/incidents/${created.json.incident.ref}`, { cookie: cookies['admin@test.local'] });
  assert.ok(detail.json.incident.sla.ack_breached_at);
  assert.ok(detail.json.timeline.some((event) => event.kind === 'sla_breach'));
});

test('the public status page answers', async () => {
  const result = await call('/api/status');
  assert.equal(result.status, 200);
  assert.ok(['operational', 'degraded', 'major_outage'].includes(result.json.status));
  assert.ok(Array.isArray(result.json.services));
  assert.ok(typeof result.json.uptime_24h === 'number');
});

test('action items are created and moved', async () => {
  const created = await call(`/api/incidents/${createdRef}/actions`, {
    method: 'POST',
    cookie: cookies['resp@test.local'],
    body: { title: 'Add breached-password checks at sign-in' }
  });
  assert.equal(created.status, 201, created.text);

  const updated = await call(`/api/actions/${created.json.action_item.id}`, {
    method: 'PATCH',
    cookie: cookies['resp@test.local'],
    body: { status: 'done' }
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.action_item.status, 'done');
});

test('an unknown incident answers 404', async () => {
  const result = await call('/api/incidents/INC-1999-9999', { cookie: cookies['admin@test.local'] });
  assert.equal(result.status, 404);
  assert.equal(result.json.error.code, 'incident_not_found');
});

test('malformed JSON is a 400, not a crash', async () => {
  const result = await call('/api/incidents', {
    method: 'POST',
    cookie: cookies['admin@test.local'],
    raw: '{"title": '
  });
  assert.equal(result.status, 400);
  assert.equal(result.json.error.code, 'invalid_json');
});

test('the on-call page lists who is on duty now', async () => {
  const result = await call('/api/oncall', { cookie: cookies['viewer@test.local'] });
  assert.equal(result.status, 200);
  assert.ok(result.json.now.length >= 1);
  assert.ok(result.json.now[0].primary);
});

test('the public intake is rate limited per address', async () => {
  let last;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    last = await call('/api/public/incidents', {
      method: 'POST',
      ip: '10.9.9.9',
      body: {
        title: `Flood report number ${attempt} from one address`,
        description: 'This body is long enough to pass validation so the limiter is what answers.',
        service: 'api',
        category: 'other',
        reporter_name: 'Flood',
        impact: 'internal_only',
        data_risk: 'no_data_risk'
      }
    });
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429);
  assert.equal(last.json.error.code, 'rate_limited');
  assert.ok(Number(last.headers.get('retry-after')) > 0);
});

test('the login endpoint is rate limited per address', async () => {
  let last;
  for (let attempt = 0; attempt < 14; attempt += 1) {
    last = await call('/api/auth/login', {
      method: 'POST',
      ip: '10.8.8.8',
      body: { email: 'admin@test.local', password: `wrong-${attempt}-password` }
    });
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429);
});
