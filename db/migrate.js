'use strict';

const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/db');

async function main() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await db.query(sql);
  const { rows } = await db.query(
    "SELECT count(*)::int AS tables FROM information_schema.tables WHERE table_schema = 'public'"
  );
  console.log(`schema applied: ${rows[0].tables} tables in public`);
  await db.close();
}

main().catch(async (error) => {
  console.error('migration failed:', error.message);
  try { await db.close(); } catch (_) {}
  process.exit(1);
});
