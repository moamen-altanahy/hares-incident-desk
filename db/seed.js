'use strict';

const crypto = require('node:crypto');
const db = require('../src/db');
const sla = require('../src/sla');
const { hashPassword } = require('../src/auth');

// Deterministic generator: the same seed produces the same history, so the
// numbers on the dashboard can be checked against the seed that made them.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261230);
const pick = (list) => list[Math.floor(rand() * list.length)];
const chance = (probability) => rand() < probability;
const between = (min, max) => min + rand() * (max - min);
const minutes = (n) => n * 60_000;
const uid = () => crypto.randomUUID();

const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Hares-demo-2026';
const NOW = Date.now();
const DAY = 86_400_000;

const USERS = [
  { email: 'layla@hares.app', name: 'Layla Hassan', role: 'admin', team: 'security', title: 'Security Lead' },
  { email: 'omar@hares.app', name: 'Omar Nabil', role: 'responder', team: 'backend', title: 'Backend Engineer' },
  { email: 'salma@hares.app', name: 'Salma Fouad', role: 'responder', team: 'payments', title: 'Payments Engineer' },
  { email: 'youssef@hares.app', name: 'Youssef Kamal', role: 'responder', team: 'platform', title: 'Platform Engineer' },
  { email: 'nour@hares.app', name: 'Nour Adel', role: 'responder', team: 'frontend', title: 'Frontend Engineer' },
  { email: 'hassan@hares.app', name: 'Hassan Ibrahim', role: 'responder', team: 'internal-tools', title: 'IT Systems Engineer' },
  { email: 'mariam@hares.app', name: 'Mariam Saad', role: 'responder', team: 'data', title: 'Data Engineer' },
  { email: 'karim@hares.app', name: 'Karim Mostafa', role: 'viewer', team: 'support', title: 'Support Lead' },
  { email: 'dina@hares.app', name: 'Dina Farouk', role: 'viewer', team: 'finance', title: 'Finance Manager' },
  { email: 'tarek@hares.app', name: 'Tarek Amin', role: 'viewer', team: 'compliance', title: 'Compliance Auditor' }
];

const SERVICES = [
  { slug: 'customer-api', name: 'Customer API', tier: 'critical', team: 'backend', description: 'Public REST API for customers: accounts, orders and documents.' },
  { slug: 'payments-gateway', name: 'Payments Gateway', tier: 'critical', team: 'payments', description: 'Card and wallet payments, refunds and settlement files.' },
  { slug: 'web-app', name: 'Web App', tier: 'critical', team: 'frontend', description: 'The customer-facing web application.' },
  { slug: 'auth-service', name: 'Auth Service', tier: 'critical', team: 'platform', description: 'Sign-in, sessions, tokens and single sign-on.' },
  { slug: 'data-warehouse', name: 'Data Warehouse', tier: 'important', team: 'data', description: 'Nightly loads, reporting tables and dashboards.' },
  { slug: 'notifications', name: 'Notifications', tier: 'important', team: 'platform', description: 'Transactional email, SMS and push delivery.' },
  { slug: 'admin-console', name: 'Admin Console', tier: 'important', team: 'internal-tools', description: 'Internal console for staff: customers, refunds, permissions.' },
  { slug: 'internal-wiki', name: 'Internal Wiki', tier: 'internal', team: 'internal-tools', description: 'Runbooks, policies and team documentation.' }
];

const CATEGORY_WEIGHTS = [
  ['phishing', 22],
  ['credential_compromise', 16],
  ['misconfiguration', 14],
  ['unauthorized_access', 12],
  ['data_exposure', 10],
  ['malware', 9],
  ['denial_of_service', 7],
  ['lost_device', 5],
  ['insider_threat', 3],
  ['other', 2]
];

const TITLES = {
  phishing: [
    'Phishing email impersonating the payroll portal reached 14 staff',
    'Fake invoice attachment reported by the finance team',
    'Credential-harvesting page copied our sign-in screen'
  ],
  credential_compromise: [
    'Credential stuffing run against the customer login endpoint',
    'Password spray from a single address range against staff accounts',
    'Leaked API key found in a public repository'
  ],
  misconfiguration: [
    'Storage bucket allowed public listing for 40 minutes',
    'Security group opened to the internet on the staging database',
    'Debug endpoint left enabled on the production API'
  ],
  unauthorized_access: [
    'Admin console sign-in from a country we do not operate in',
    'Service account used from an unexpected host',
    'Former contractor session still valid after offboarding'
  ],
  data_exposure: [
    'Customer export file shared outside the company by link',
    'Report endpoint returned another tenant rows',
    'Backup archive stored without encryption'
  ],
  malware: [
    'Endpoint agent quarantined a trojan on a finance workstation',
    'Browser extension injecting scripts into the admin console',
    'Macro-enabled document from an unknown sender opened'
  ],
  denial_of_service: [
    'Traffic spike exhausted the API connection pool',
    'Repeated failed logins locked the support queue',
    'Upstream provider throttled our notification sending'
  ],
  lost_device: [
    'Laptop with an active session stolen from a staff car',
    'Phone with mail access lost on a train',
    'Company tablet left in a taxi with the console signed in'
  ],
  insider_threat: [
    'Bulk customer record reads by a departing support agent',
    'Unexplained permission grant on the production project',
    'Export of the full customer list before a resignation'
  ],
  other: [
    'Unexpected permission change in the cloud project',
    'Certificate expiry took the internal wiki offline',
    'Suspicious login alert that turned out to be a travel notice'
  ]
};

const DESCRIPTIONS = {
  phishing: 'Three staff forwarded the same message to the security mailbox. The link pointed at a copy of our sign-in page on a lookalike domain, and the sender address spoofed the payroll system. One recipient typed a password before noticing the address.',
  credential_compromise: 'The login endpoint saw 4,800 attempts in twelve minutes from a rotating set of addresses, all against a list of customer emails. Two accounts matched a password from an old breach. Sessions were revoked and both accounts were forced to reset.',
  misconfiguration: 'A change in the infrastructure pipeline removed the bucket policy. Listing was possible from the internet until the next configuration drift check reported it. Object contents were not indexed by any crawler we could find.',
  unauthorized_access: 'The account signed in from an address range we have never seen, at 03:20 local time, and opened the customer detail page twice before the session ended. The user says they were asleep and had no travel planned.',
  data_exposure: 'The reporting endpoint lost the tenant filter after a refactor. For 25 minutes a signed-in user from one tenant could read another tenant rows by changing the account id in the query string. Access logs show three such requests.',
  malware: 'The endpoint agent quarantined a trojan in a downloaded archive. The file came from an email attachment that the user opened before the scan completed. The workstation was isolated and reimaged.',
  denial_of_service: 'Request volume tripled in ten minutes and the API began answering 503 to real customers. The pattern matched a scraper rotating through proxies rather than a botnet, and the rate limiter was tightened at the edge.',
  lost_device: 'The device was signed in to mail and the admin console with a long-lived session. Remote wipe was issued from the device management console, and the session was revoked before the wipe completed.',
  insider_threat: 'The account read 1,240 customer records in one hour, far above the team baseline, two days after handing in notice. The reads came from the office network during working hours. The employee was suspended pending the review.',
  other: 'A change nobody had scheduled appeared in the cloud project audit trail. The change came from a service account used by the deployment pipeline, and the pipeline log shows a manual run at the same minute.'
};

const IMPACT_SUMMARIES = [
  'Customers saw errors on the checkout page for 18 minutes.',
  'Internal staff could not sign in to the admin console.',
  'No customer data left the network; the exposed object was a test fixture.',
  'Two customer accounts were accessed without authorisation.',
  'Support handled 31 tickets about the same symptom.',
  'Payments continued through the fallback provider.'
];

const SEVERITY_WEIGHTS = [
  ['SEV1', 8],
  ['SEV2', 20],
  ['SEV3', 42],
  ['SEV4', 30]
];

const ROOT_CAUSES = [
  'A configuration change went out without the drift check that normally catches it.',
  'The endpoint trusted a query parameter that the client controls.',
  'A password reused from an old breach matched the account.',
  'The deployment pipeline ran a manual commit that skipped review.',
  'An offboarding step was missed, so the session stayed valid.',
  'The rate limit was applied per address instead of per account.'
];

const PREVENTIONS = [
  'Add a policy test to the pipeline that fails on public listing.',
  'Require a second reviewer for changes to tenant filters.',
  'Add breached-password checks at sign-in and on reset.',
  'Lock production deploys to commits merged through review.',
  'Make session revocation part of the offboarding checklist, verified by a test account.',
  'Move rate limiting to the account level as well as the address.'
];

const ACTIONS = [
  'Add a pipeline check that fails on this configuration',
  'Write the runbook step that was missing',
  'Add an alert for the symptom we saw too late',
  'Rotate the credentials used in this incident',
  'Add a test that reproduces the bug'
];

function weighted(list) {
  const total = list.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = rand() * total;
  for (const [value, weight] of list) {
    roll -= weight;
    if (roll <= 0) return value;
  }
  return list[list.length - 1][0];
}

function commentFor(category, severity) {
  const options = {
    phishing: ['Mail gateway rule added to block the lookalike domain.', 'Asked the three reporters to reset their passwords and checked their sessions.'],
    credential_compromise: ['Revoked all sessions for the two matched accounts.', 'Blocked the address range at the edge for 24 hours.'],
    misconfiguration: ['Bucket policy restored from the infrastructure repo.', 'Added a drift check that fails the pipeline on public listing.'],
    unauthorized_access: ['Session terminated and the user confirmed they were asleep.', 'Enabled sign-in alerts for any new country.'],
    data_exposure: ['Tenant filter restored and the endpoint redeployed.', 'Reviewed access logs: three requests, all from the tenant that reported it.'],
    malware: ['Workstation isolated, then reimaged from the standard image.', 'Mail rule added to quarantine that attachment hash.'],
    denial_of_service: ['Edge rate limit lowered and the scraper range blocked.', 'Connection pool raised while the fix was verified.'],
    lost_device: ['Remote wipe issued and the session revoked.', 'Device marked lost in the asset register.'],
    insider_threat: ['Access suspended pending the review.', 'Pulled the read audit for the account for the last 90 days.'],
    other: ['Change reverted and the pipeline run locked to reviewed commits.', 'Certificate renewed with 30 days of headroom.']
  };
  const pool = options[category] || options.other;
  const base = pick(pool);
  if (severity === 'SEV1') return `${base} Incident commander joined and the customer status page was updated.`;
  return base;
}

async function bulkInsert(table, columns, rows, types = {}) {
  if (!rows.length) return 0;
  const chunkSize = Math.max(1, Math.floor(4000 / columns.length));
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const params = [];
    const tuples = chunk.map((row) => {
      const holders = columns.map((column) => {
        params.push(row[column] === undefined ? null : row[column]);
        return `$${params.length}${types[column] ? `::${types[column]}` : ''}`;
      });
      return `(${holders.join(',')})`;
    });
    await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${tuples.join(',')}`, params);
  }
  return rows.length;
}

async function main() {
  const started = Date.now();
  console.log('seeding hares incident desk...');

  await db.query(`TRUNCATE audit_log, health_checks, alerts, oncall_shifts, action_items, postmortems,
                  incident_events, incidents, services, users RESTART IDENTITY CASCADE`);
  await db.query(`ALTER SEQUENCE incident_ref_seq RESTART WITH 1`);

  const passwordHash = hashPassword(DEMO_PASSWORD);
  const userIds = {};
  for (const user of USERS) {
    const row = await db.one(
      `INSERT INTO users (email, name, password_hash, role, team, job_title)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [user.email, user.name, passwordHash, user.role, user.team, user.title]
    );
    userIds[user.email] = row.id;
  }

  const serviceIds = {};
  for (const service of SERVICES) {
    const row = await db.one(
      `INSERT INTO services (slug, name, tier, owner_team, description)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [service.slug, service.name, service.tier, service.team, service.description]
    );
    serviceIds[service.slug] = row.id;
  }
  console.log(`  ${USERS.length} users, ${SERVICES.length} services`);

  const teamMembers = {};
  for (const user of USERS.filter((u) => u.role !== 'viewer')) {
    teamMembers[user.team] = teamMembers[user.team] || [];
    teamMembers[user.team].push(user);
  }
  teamMembers.security = teamMembers.security || [USERS[0]];

  // On-call: weekly rotations per team, eight weeks back and two ahead.
  const teams = ['security', 'backend', 'payments', 'platform', 'frontend', 'internal-tools', 'data'];
  const weekStart = new Date(NOW - 8 * 7 * DAY);
  weekStart.setUTCHours(9, 0, 0, 0);
  const shifts = [];
  for (const team of teams) {
    const members = (teamMembers[team] || [USERS[0]]).filter((user) => user.role !== 'viewer');
    for (let week = 0; week < 10; week += 1) {
      const startsAt = new Date(weekStart.getTime() + week * 7 * DAY);
      const endsAt = new Date(startsAt.getTime() + 7 * DAY);
      const primary = members[week % members.length] || USERS[0];
      const secondary = members[(week + 1) % members.length] || USERS[0];
      shifts.push({ id: uid(), team, user_id: userIds[primary.email], level: 'primary', starts_at: startsAt, ends_at: endsAt });
      shifts.push({ id: uid(), team, user_id: userIds[secondary.email], level: 'secondary', starts_at: startsAt, ends_at: endsAt });
    }
  }
  await bulkInsert('oncall_shifts', ['id', 'team', 'user_id', 'level', 'starts_at', 'ends_at'], shifts, { id: 'uuid', user_id: 'uuid' });
  console.log(`  ${shifts.length} on-call shifts`);

  const primaryAt = (team, when) => {
    const found = shifts.find(
      (shift) => shift.team === team && shift.level === 'primary' && shift.starts_at <= when && shift.ends_at > when
    );
    return found ? USERS.find((user) => userIds[user.email] === found.user_id) : null;
  };

  const incidents = [];
  const events = [];
  const postmortems = [];
  const actionItems = [];
  const alerts = [];
  const audits = [];
  const responders = USERS.filter((user) => user.role === 'responder');

  let refCounter = 0;
  const TOTAL = 132;
  for (let index = 0; index < TOTAL; index += 1) {
    const category = weighted(CATEGORY_WEIGHTS);
    const severity = weighted(SEVERITY_WEIGHTS);
    // Two populations: a long tail of history and a denser recent window, which
    // is how a real queue looks.
    const ageDays = chance(0.55) ? rand() * 92 : rand() * 6;
    const detectedAt = new Date(NOW - ageDays * DAY - between(0, 20) * 60_000);
    const service = pick(SERVICES);
    const teamPool = (teamMembers[service.team] || responders).filter((user) => user.role !== 'viewer');
    const assignee = chance(0.9) ? pick(teamPool) : null;

    const targets = sla.targets(severity);
    let status;
    if (ageDays > 6) {
      status = chance(0.9) ? 'closed' : chance(0.6) ? 'resolved' : chance(0.5) ? 'mitigated' : 'acknowledged';
    } else {
      const roll = rand();
      if (roll < 0.36) status = 'closed';
      else if (roll < 0.68) status = 'resolved';
      else if (roll < 0.78) status = 'mitigated';
      else if (roll < 0.9) status = 'acknowledged';
      else status = 'new';
    }

    const ACK_BREACH_RATE = { SEV1: 0.1, SEV2: 0.1, SEV3: 0.06, SEV4: 0.03 };
    const RESOLVE_BREACH_RATE = { SEV1: 0.18, SEV2: 0.14, SEV3: 0.1, SEV4: 0.06 };
    const ackBreach = status !== 'new' && chance(ACK_BREACH_RATE[severity]);
    // Most acknowledgements land early in the window; a few land late.
    const ackMinutes = ackBreach
      ? targets.ackMinutes + between(2, 45)
      : Math.max(1, Math.round(targets.ackMinutes * Math.pow(rand(), 2) * 0.9));
    const ackedAt = status === 'new' ? null : new Date(detectedAt.getTime() + minutes(ackMinutes));

    const resolveBreach = ['resolved', 'closed'].includes(status) && chance(RESOLVE_BREACH_RATE[severity]);
    const resolveMinutes = resolveBreach
      ? targets.resolveMinutes + between(30, 600)
      : Math.max(5, Math.round(targets.resolveMinutes * between(0.12, 0.75)));
    const resolvedAt = ['resolved', 'closed'].includes(status) ? new Date(detectedAt.getTime() + minutes(resolveMinutes)) : null;
    const mitigatedAt = ['mitigated', 'resolved', 'closed'].includes(status) && resolvedAt
      ? new Date(resolvedAt.getTime() - minutes(between(5, 40)))
      : null;
    const closedAt = status === 'closed' && resolvedAt ? new Date(resolvedAt.getTime() + minutes(between(30, 2400))) : null;

    refCounter += 1;
    const ref = sla.formatRef(detectedAt.getFullYear(), refCounter);
    const incidentId = uid();
    const postmortemRequired = severity === 'SEV1' || severity === 'SEV2';
    const title = pick(TITLES[category]);

    incidents.push({
      id: incidentId,
      ref,
      title,
      description: DESCRIPTIONS[category],
      service_id: serviceIds[service.slug],
      reporter_name: pick(['Karim Mostafa', 'Dina Farouk', 'Youssef Kamal', 'Automated monitor', 'Nour Adel', 'Hassan Ibrahim']),
      reporter_email: chance(0.7) ? 'staff@hares.app' : null,
      channel: pick(['web', 'email', 'slack', 'phone', 'monitoring', 'api']),
      category,
      severity,
      severity_source: chance(0.12) ? 'manual' : 'rule',
      status,
      impact_summary: pick(IMPACT_SUMMARIES),
      detected_at: detectedAt,
      acked_at: ackedAt,
      mitigated_at: mitigatedAt,
      resolved_at: resolvedAt,
      closed_at: closedAt,
      assignee_id: assignee ? userIds[assignee.email] : null,
      commander_id: severity === 'SEV1' ? userIds[USERS[0].email] : null,
      sla_ack_minutes: targets.ackMinutes,
      sla_resolve_minutes: targets.resolveMinutes,
      ack_due_at: new Date(detectedAt.getTime() + minutes(targets.ackMinutes)),
      resolve_due_at: new Date(detectedAt.getTime() + minutes(targets.resolveMinutes)),
      ack_breached_at: ackBreach ? new Date(detectedAt.getTime() + minutes(targets.ackMinutes + between(1, 20))) : null,
      resolve_breached_at: resolveBreach ? new Date(detectedAt.getTime() + minutes(targets.resolveMinutes + between(5, 120))) : null,
      postmortem_required: postmortemRequired,
      created_at: detectedAt,
      updated_at: closedAt || resolvedAt || mitigatedAt || ackedAt || detectedAt
    });

    const push = (kind, actor, body, at, meta = null) => {
      events.push({
        id: uid(),
        incident_id: incidentId,
        kind,
        actor_id: actor ? userIds[actor.email] : null,
        actor_name: actor ? actor.name : kind === 'triage' || kind === 'sla_breach' || kind === 'page' ? 'System' : 'Reporter',
        actor_role: actor ? actor.role : kind === 'report' ? 'reporter' : 'system',
        body,
        meta: meta ? JSON.stringify(meta) : null,
        created_at: at
      });
    };

    push('report', null, 'Incident reported through the intake form.', detectedAt, { category, channel: 'web' });
    push('triage', null, `Severity set to ${severity} from the intake answers.`, new Date(detectedAt.getTime() + minutes(1)), { severity });

    if (ackedAt) {
      const acker = assignee || USERS[0];
      push('acknowledged', acker, ackBreach ? 'Acknowledged after the target time.' : 'Acknowledged inside the target time.', ackedAt, { within_sla: !ackBreach });
      if (assignee) {
        push('assignment', USERS[0], `Assigned to ${assignee.name} (${assignee.team}).`, new Date(ackedAt.getTime() + minutes(2)), { assignee: assignee.name });
      }
      const comments = Math.floor(between(1, 3.9));
      for (let c = 0; c < comments; c += 1) {
        const author = assignee || USERS[0];
        push('comment', author, commentFor(category, severity), new Date(ackedAt.getTime() + minutes(between(5, 120) * (c + 1))));
      }
    }
    if (ackBreach) {
      push('sla_breach', null, `Acknowledgement target of ${targets.ackMinutes} minutes passed.`, new Date(detectedAt.getTime() + minutes(targets.ackMinutes)), { breach: 'ack' });
      alerts.push({
        id: uid(), incident_id: incidentId, kind: 'sla_ack_breach', severity, target_user_id: null, target_team: service.team,
        channel: 'in_app', message: `${ref} passed its acknowledgement target`, status: 'sent',
        payload: JSON.stringify({ ref }), created_at: new Date(detectedAt.getTime() + minutes(targets.ackMinutes)),
        delivered_at: new Date(detectedAt.getTime() + minutes(targets.ackMinutes))
      });
    }
    if (resolveBreach) {
      push('sla_breach', null, `Resolution target of ${targets.resolveMinutes} minutes passed.`, new Date(detectedAt.getTime() + minutes(targets.resolveMinutes)), { breach: 'resolve' });
      alerts.push({
        id: uid(), incident_id: incidentId, kind: 'sla_resolve_breach', severity, target_user_id: null, target_team: service.team,
        channel: 'in_app', message: `${ref} passed its resolution target`, status: 'sent',
        payload: JSON.stringify({ ref }), created_at: new Date(detectedAt.getTime() + minutes(targets.resolveMinutes)),
        delivered_at: new Date(detectedAt.getTime() + minutes(targets.resolveMinutes))
      });
    }
    if (mitigatedAt) {
      const author = assignee || USERS[0];
      push('status_change', author, 'Containment applied and the immediate risk removed.', mitigatedAt, { from: 'acknowledged', to: 'mitigated' });
    }
    if (resolvedAt) {
      const author = assignee || USERS[0];
      push('resolve', author, 'Fix verified and monitoring watched for 30 minutes without a repeat.', resolvedAt, { from: 'mitigated', to: 'resolved' });
    }
    if (closedAt) {
      push('close', USERS[0], 'Postmortem published and the incident closed.', closedAt, { from: 'resolved', to: 'closed' });
    }

    if (postmortemRequired) {
      const pager = primaryAt(service.team, detectedAt);
      if (pager) {
        alerts.push({
          id: uid(), incident_id: incidentId, kind: 'page', severity, target_user_id: userIds[pager.email], target_team: service.team,
          channel: 'in_app', message: `${ref} paged ${pager.name} for ${service.team}`, status: 'sent',
          payload: JSON.stringify({ ref }), created_at: detectedAt, delivered_at: detectedAt
        });
        push('page', null, `Paged ${pager.name}, primary on-call for ${service.team}.`, new Date(detectedAt.getTime() + minutes(2)), { user_id: userIds[pager.email] });
      }
    }

    audits.push({
      at: detectedAt, actor_email: 'public', actor_role: 'public', action: 'incident.report_public',
      entity_type: 'incident', entity_id: ref, after: JSON.stringify({ severity, service: service.slug })
    });
    if (ackedAt) {
      const acker = assignee || USERS[0];
      audits.push({
        at: ackedAt, actor_email: acker.email, actor_role: acker.role, action: 'incident.acknowledge',
        entity_type: 'incident', entity_id: ref, after: JSON.stringify({ status: 'acknowledged', within_sla: !ackBreach })
      });
    }
    if (resolvedAt) {
      audits.push({
        at: resolvedAt, actor_email: (assignee || USERS[0]).email, actor_role: 'responder', action: 'incident.status_change',
        entity_type: 'incident', entity_id: ref, after: JSON.stringify({ status: 'resolved' })
      });
    }
    if (closedAt) {
      audits.push({
        at: closedAt, actor_email: USERS[0].email, actor_role: 'admin', action: 'incident.status_change',
        entity_type: 'incident', entity_id: ref, after: JSON.stringify({ status: 'closed' })
      });
    }

    // Postmortems: every closed SEV1/SEV2 has a published one; some resolved
    // incidents still have a draft, which is what the dashboard debt counter shows.
    if (postmortemRequired && resolvedAt) {
      const publish = status === 'closed' ? true : chance(0.45);
      const author = pick([USERS[0], ...responders]);
      const postmortemId = uid();
      const createdAt = new Date(resolvedAt.getTime() + minutes(between(60, 600)));
      postmortems.push({
        id: postmortemId,
        incident_id: incidentId,
        status: publish ? 'published' : 'draft',
        summary: `${severity} on ${service.name}: ${title}. The team contained it in ${Math.round(resolveMinutes)} minutes and the fix was verified before closing.`,
        impact: pick(IMPACT_SUMMARIES),
        root_cause: pick(ROOT_CAUSES),
        detection: 'Detected from the alerting rule and a customer report that arrived at the same minute.',
        response: 'On-call acknowledged, opened a bridge, contained the change and verified the fix against the health checks.',
        prevention: pick(PREVENTIONS),
        author_id: userIds[author.email],
        created_at: createdAt,
        updated_at: new Date(createdAt.getTime() + minutes(between(60, 900))),
        published_at: publish ? new Date(createdAt.getTime() + minutes(between(120, 900))) : null
      });

      const actionCount = Math.floor(between(1, 3.99));
      for (let a = 0; a < actionCount; a += 1) {
        const owner = pick([USERS[0], ...responders]);
        const actionStatus = status === 'closed' ? pick(['done', 'done', 'in_progress', 'open']) : pick(['open', 'in_progress']);
        const dueAt = new Date(resolvedAt.getTime() + between(3, 30) * DAY);
        actionItems.push({
          id: uid(),
          incident_id: incidentId,
          postmortem_id: postmortemId,
          title: pick(ACTIONS),
          owner_id: userIds[owner.email],
          due_at: dueAt,
          status: actionStatus,
          created_at: createdAt,
          closed_at: actionStatus === 'done' ? new Date(dueAt.getTime() - between(0, 5) * DAY) : null
        });
      }

      if (publish) {
        audits.push({
          at: new Date(createdAt.getTime() + minutes(between(120, 900))), actor_email: USERS[0].email, actor_role: 'admin',
          action: 'postmortem.publish', entity_type: 'incident', entity_id: ref, after: JSON.stringify({ status: 'published' })
        });
      }
    }
  }

  await bulkInsert(
    'incidents',
    ['id', 'ref', 'title', 'description', 'service_id', 'reporter_name', 'reporter_email', 'channel', 'category',
      'severity', 'severity_source', 'status', 'impact_summary', 'detected_at', 'acked_at', 'mitigated_at', 'resolved_at',
      'closed_at', 'assignee_id', 'commander_id', 'sla_ack_minutes', 'sla_resolve_minutes', 'ack_due_at', 'resolve_due_at',
      'ack_breached_at', 'resolve_breached_at', 'postmortem_required', 'created_at', 'updated_at'],
    incidents,
    { id: 'uuid', service_id: 'uuid', assignee_id: 'uuid', commander_id: 'uuid' }
  );
  await bulkInsert(
    'incident_events',
    ['id', 'incident_id', 'kind', 'actor_id', 'actor_name', 'actor_role', 'body', 'meta', 'created_at'],
    events,
    { id: 'uuid', incident_id: 'uuid', actor_id: 'uuid', meta: 'jsonb' }
  );
  await bulkInsert(
    'postmortems',
    ['id', 'incident_id', 'status', 'summary', 'impact', 'root_cause', 'detection', 'response', 'prevention',
      'author_id', 'created_at', 'updated_at', 'published_at'],
    postmortems,
    { id: 'uuid', incident_id: 'uuid', author_id: 'uuid' }
  );
  await bulkInsert(
    'action_items',
    ['id', 'incident_id', 'postmortem_id', 'title', 'owner_id', 'due_at', 'status', 'created_at', 'closed_at'],
    actionItems,
    { id: 'uuid', incident_id: 'uuid', postmortem_id: 'uuid', owner_id: 'uuid' }
  );
  await bulkInsert(
    'alerts',
    ['id', 'incident_id', 'kind', 'severity', 'target_user_id', 'target_team', 'channel', 'message', 'status',
      'payload', 'created_at', 'delivered_at'],
    alerts,
    { id: 'uuid', incident_id: 'uuid', target_user_id: 'uuid', payload: 'jsonb' }
  );
  await bulkInsert(
    'audit_log',
    ['at', 'actor_email', 'actor_role', 'action', 'entity_type', 'entity_id', 'after', 'request_id'],
    audits,
    { after: 'jsonb' }
  );

  await db.query(`SELECT setseed(0.42)`);
  await db.query(
    `INSERT INTO health_checks (checked_at, ok, db_ms, version, source)
     SELECT ts,
            CASE WHEN ts BETWEEN now() - interval '6 days 3 hours' AND now() - interval '6 days 2 hours 40 minutes'
                 THEN false ELSE true END,
            (14 + random() * 22)::int,
            '1.0.0',
            'sweep'
       FROM generate_series(now() - interval '10 days', now(), interval '15 minutes') AS ts`
  );

  await db.query(`SELECT setval('incident_ref_seq', $1, true)`, [refCounter]);

  const summary = await db.one(
    `SELECT (SELECT count(*)::int FROM incidents) AS incidents,
            (SELECT count(*)::int FROM incidents WHERE status NOT IN ('closed','resolved')) AS open,
            (SELECT count(*)::int FROM incident_events) AS events,
            (SELECT count(*)::int FROM postmortems) AS postmortems,
            (SELECT count(*)::int FROM action_items) AS actions,
            (SELECT count(*)::int FROM alerts) AS alerts,
            (SELECT count(*)::int FROM audit_log) AS audit_rows,
            (SELECT count(*)::int FROM health_checks) AS health_checks`
  );
  console.log(`done in ${((Date.now() - started) / 1000).toFixed(1)}s:`, summary);
  await db.close();
}

main().catch(async (error) => {
  console.error('seed failed:', error);
  try { await db.close(); } catch (_) {}
  process.exit(1);
});
