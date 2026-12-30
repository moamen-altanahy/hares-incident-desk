'use strict';

const { Pool } = require('pg');
const config = require('./config');

const needsSsl = /sslmode=require|neon\.tech|supabase|render\.com/i.test(config.databaseUrl || '');

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: Number(process.env.PGPOOL_MAX || 4),
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined
});

pool.on('error', (err) => {
  console.error('idle database client error', err.message);
});

async function query(text, params) {
  const started = Date.now();
  const result = await pool.query(text, params);
  const duration = Date.now() - started;
  if (duration > 500) console.warn(`slow query ${duration}ms: ${text.slice(0, 120)}`);
  return result;
}

async function one(text, params) {
  const { rows } = await query(text, params);
  return rows[0] || null;
}

async function many(text, params) {
  const { rows } = await query(text, params);
  return rows;
}

async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* connection already gone */ }
    throw error;
  } finally {
    client.release();
  }
}

async function ping() {
  const started = Date.now();
  await pool.query('SELECT 1');
  return Date.now() - started;
}

async function close() {
  await pool.end();
}

module.exports = { pool, query, one, many, transaction, ping, close };
