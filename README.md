# Hares — security incident desk

A security incident management system: intake and triage, severity by rule, SLA clocks, a timeline per incident, on-call rotations, postmortems with action items, an append-only audit log, role-based access, and a dashboard of what is open and what is late.

Live: **https://hares-incident-desk.vercel.app** · API reference: `/docs` · Status: `/status`

The numbers the portfolio card prints come from the `status` branch: the `status` workflow runs the suite with
coverage and a load test against the live deployment on every push, and publishes `status.json` with what that
run measured. A failing test or a failed load test publishes nothing, so the file never carries a guess.

## What it does

- **Intake** — a public report form (no account) and an internal form. Severity comes from fixed weights on impact, data risk and service tier; an admin can override it with a written reason.
- **SLA** — each severity has an acknowledgement target and a resolution target. Deadlines are computed from the detection time, and the dashboard counts what is past them right now.
- **Timeline** — every report, acknowledgement, comment, assignment, escalation, breach, resolution and close is an event with an actor and a time.
- **On-call** — weekly primary and secondary rotations per team, who is on duty now, and a page that writes an alert.
- **Postmortems** — summary, impact, root cause, detection, response, prevention, plus action items with owners and due dates. A SEV1 or SEV2 cannot close until its postmortem is published.
- **Audit log** — every action with actor, role, address and request id. The database refuses UPDATE and DELETE on the table.
- **Roles** — admin, responder, viewer, enforced on the server for every route.
- **Monitoring** — a scheduled sweep records health checks, marks breaches, escalates a stuck SEV1 and delivers alerts; the status page shows uptime and the checks.

## Stack

Node.js 20, Express, PostgreSQL, plain JavaScript on the client (no framework, no build step), scrypt password hashing, HS256 session cookies, GitHub Actions for CI and the sweep, Vercel for hosting.

## Run it

```bash
npm install
cp .env.example .env          # set DATABASE_URL, AUTH_SECRET, SWEEP_TOKEN
npm run migrate
npm run seed                  # 132 incidents with history, on-call, alerts, health checks
npm start                     # http://localhost:3000
```

Demo accounts are listed on the sign-in page; the shared password is `Hares-demo-2026`.

## Tests

```bash
TEST_DATABASE_URL=postgres://.../hares_test npm test
```

52 tests: unit tests for the rules and integration tests that run the app against PostgreSQL.

## Layout

```
api/index.js        serverless entry that exports the Express app
src/                routes, auth, rbac, sla rules, workflow, audit
db/                 schema.sql, migrate.js, seed.js
public/             index.html, app.js, i18n.js, styles.css
docs/ARCHITECTURE.md
.github/workflows/  ci.yml, sla-sweep.yml
```
