# Hares: how it is built

## Shape

- `public/` is the interface: one HTML shell, `app.js` (router and views), `i18n.js` (English and Arabic), `styles.css`.
- `api/index.js` exports the Express app as one serverless function. `vercel.json` rewrites `/api/*` to it and everything else to the static shell, so deep links work.
- `src/` holds the server: routes, role checks, SLA rules, the status transition table, the audit writer.
- `db/` holds the schema, the migration and a deterministic seed that writes 132 incidents with timelines, postmortems, action items, alerts and ten days of health checks.

## Decisions worth naming

**Severity is a rule, not an opinion.** The intake answers carry weights (impact, data risk, service tier) and the score maps to SEV1–SEV4. A person can override it, but only an admin, only with a written reason, and the change lands on the timeline and in the audit log. The same report always gets the same first severity.

**Deadlines are computed, never typed.** `ack_due_at` and `resolve_due_at` come from the severity targets and the detection time. When the severity changes, the deadlines move with it. Overdue is a comparison against the clock, not a stored boolean, so nothing has to run for the dashboard to be right; the sweep only records the breach event and the alert.

**Status moves through a table.** `new → acknowledged → mitigated → resolved → closed`, with reopen from resolved or closed. Anything else is a 409 with the moves that are allowed. Closing a SEV1 or SEV2 requires a published postmortem, which is why the postmortem is part of the workflow rather than a document next to it.

**The audit log is append-only in the database.** A trigger raises on UPDATE and DELETE, so a bug in a handler or a bad migration cannot rewrite history. Every mutating route writes a row inside the same transaction as the change it describes, with the actor, the address and the request id.

**Roles are enforced on the server.** `src/rbac.js` is a matrix from action to roles; each route asks for an action. The interface hides what the API would refuse, and the integration tests check both halves: a viewer is refused a write, and a responder is refused an admin action.

**Alerts are records, not console output.** A page, an SLA breach, an escalation and a missing postmortem each write an `alerts` row with a target and a status, and the sweep delivers queued rows to a webhook when one is configured. The status page reads the same table.

## What runs on a schedule

`.github/workflows/sla-sweep.yml` calls `POST /api/internal/sweep` every fifteen minutes with a bearer token. The endpoint records a health check, marks acknowledgements and resolutions that passed their target, escalates a SEV1 that has sat unacknowledged for fifteen minutes to the secondary on-call, and raises a postmortem reminder for anything resolved more than a day ago without one. If the request fails, the workflow fails, and that failure is the alarm.

## Tests

`test/unit.test.js` covers the rules: severity scoring, deadline arithmetic, the transition table, the role matrix, password hashing. `test/api.test.js` runs the real Express app against a real PostgreSQL database and covers sign-in, refusals, the full incident lifecycle, the postmortem gate, escalation, the sweep, rate limits and the immutability of the audit table.
