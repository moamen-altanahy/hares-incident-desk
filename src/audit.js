'use strict';

const db = require('./db');

// One row per action, written inside the same transaction as the change it
// describes. The table refuses UPDATE and DELETE at the database level.
async function record(executor, entry) {
  const {
    actor = null,
    action,
    entityType,
    entityId = null,
    before = null,
    after = null,
    ip = null,
    requestId = null,
    note = null
  } = entry;

  await executor.query(
    `INSERT INTO audit_log (actor_id, actor_email, actor_role, action, entity_type, entity_id, before, after, ip, request_id, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      actor?.id || null,
      actor?.email || 'public',
      actor?.role || 'public',
      action,
      entityType,
      entityId,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      ip,
      requestId,
      note
    ]
  );
}

module.exports = { record };
