'use strict';

// Service level targets per severity, in minutes. Acknowledgement is the first
// human response; resolution is the fix being verified.
const SEVERITIES = {
  SEV1: { ackMinutes: 15, resolveMinutes: 4 * 60, label: 'Critical', order: 1 },
  SEV2: { ackMinutes: 30, resolveMinutes: 8 * 60, label: 'High', order: 2 },
  SEV3: { ackMinutes: 4 * 60, resolveMinutes: 48 * 60, label: 'Medium', order: 3 },
  SEV4: { ackMinutes: 24 * 60, resolveMinutes: 7 * 24 * 60, label: 'Low', order: 4 }
};

const SEVERITY_KEYS = Object.keys(SEVERITIES);

const IMPACT_WEIGHT = { all_customers: 3, many_customers: 2, some_customers: 1, internal_only: 0 };
const DATA_WEIGHT = { confirmed_exposure: 3, suspected_exposure: 2, no_data_risk: 0 };
const TIER_WEIGHT = { critical: 2, important: 1, internal: 0 };

// Deterministic triage: the intake answers map to a score, the score to a
// severity. The rules live in one place so tests can pin them.
function suggestSeverity({ impact, dataRisk, serviceTier }) {
  const score =
    (IMPACT_WEIGHT[impact] ?? 0) + (DATA_WEIGHT[dataRisk] ?? 0) + (TIER_WEIGHT[serviceTier] ?? 0);
  if (score >= 6) return 'SEV1';
  if (score >= 4) return 'SEV2';
  if (score >= 2) return 'SEV3';
  return 'SEV4';
}

function targets(severity) {
  const found = SEVERITIES[severity];
  if (!found) throw new Error(`unknown severity: ${severity}`);
  return { ackMinutes: found.ackMinutes, resolveMinutes: found.resolveMinutes };
}

function deadlines(detectedAt, severity) {
  const start = new Date(detectedAt);
  const { ackMinutes, resolveMinutes } = targets(severity);
  return {
    ackDueAt: new Date(start.getTime() + ackMinutes * 60_000),
    resolveDueAt: new Date(start.getTime() + resolveMinutes * 60_000),
    slaAckMinutes: ackMinutes,
    slaResolveMinutes: resolveMinutes
  };
}

function minutesBetween(from, to) {
  if (!from || !to) return null;
  return Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000);
}

// Status the dashboard shows for one incident: what is late, and by how much.
function slaState(incident, now = new Date()) {
  const nowMs = new Date(now).getTime();
  const ackDue = incident.ack_due_at ? new Date(incident.ack_due_at).getTime() : null;
  const resolveDue = incident.resolve_due_at ? new Date(incident.resolve_due_at).getTime() : null;
  const acked = Boolean(incident.acked_at);
  const resolved = Boolean(incident.resolved_at);

  const ackBreached = Boolean(incident.ack_breached_at) || (!acked && ackDue !== null && nowMs > ackDue);
  const resolveBreached = Boolean(incident.resolve_breached_at) || (!resolved && resolveDue !== null && nowMs > resolveDue);

  return {
    ackBreached,
    resolveBreached,
    ackOverdueMinutes: ackBreached ? Math.round((nowMs - ackDue) / 60_000) : 0,
    resolveOverdueMinutes: resolveBreached ? Math.round((nowMs - resolveDue) / 60_000) : 0,
    ackRemainingMinutes: !acked && ackDue !== null ? Math.round((ackDue - nowMs) / 60_000) : null,
    resolveRemainingMinutes: !resolved && resolveDue !== null ? Math.round((resolveDue - nowMs) / 60_000) : null
  };
}

const ACK_ORDER = { SEV1: 0, SEV2: 1, SEV3: 2, SEV4: 3 };

// What the on-call engineer should pick up first: breached, then most severe,
// then oldest.
function triageOrder(incidents, now = new Date()) {
  return [...incidents].sort((a, b) => {
    const sa = slaState(a, now);
    const sb = slaState(b, now);
    const breachDelta = Number(sb.ackBreached) + Number(sb.resolveBreached) - (Number(sa.ackBreached) + Number(sa.resolveBreached));
    if (breachDelta !== 0) return breachDelta;
    const sevDelta = ACK_ORDER[a.severity] - ACK_ORDER[b.severity];
    if (sevDelta !== 0) return sevDelta;
    return new Date(a.detected_at).getTime() - new Date(b.detected_at).getTime();
  });
}

function formatRef(year, sequence) {
  return `INC-${year}-${String(sequence).padStart(4, '0')}`;
}

module.exports = {
  SEVERITIES,
  SEVERITY_KEYS,
  IMPACT_WEIGHT,
  DATA_WEIGHT,
  TIER_WEIGHT,
  suggestSeverity,
  targets,
  deadlines,
  minutesBetween,
  slaState,
  triageOrder,
  formatRef
};
