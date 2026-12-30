'use strict';

// The only status moves the API accepts. Anything else is a 409, so an
// incident cannot jump from new to closed or go backwards by accident.
const TRANSITIONS = {
  new: ['acknowledged', 'mitigated'],
  acknowledged: ['mitigated', 'resolved'],
  mitigated: ['resolved'],
  resolved: ['closed', 'reopened'],
  closed: ['reopened'],
  reopened: ['acknowledged', 'mitigated']
};

const STATUSES = ['new', 'acknowledged', 'mitigated', 'resolved', 'closed', 'reopened'];
const OPEN_STATUSES = ['new', 'acknowledged', 'mitigated', 'reopened'];

function canTransition(from, to) {
  return Boolean(TRANSITIONS[from]?.includes(to));
}

function allowedNext(from) {
  return TRANSITIONS[from] || [];
}

// Closing is the point where the record becomes history, so the postmortem has
// to exist first for the severities that require one.
function closeBlockedReason(incident, postmortem) {
  if (!incident.postmortem_required) return null;
  if (!postmortem) return 'postmortem_required';
  if (postmortem.status !== 'published') return 'postmortem_not_published';
  return null;
}

module.exports = { TRANSITIONS, STATUSES, OPEN_STATUSES, canTransition, allowedNext, closeBlockedReason };
