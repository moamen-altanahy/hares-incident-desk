'use strict';

function required(name, fallback) {
  const value = process.env[name] || fallback;
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const config = {
  env: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT || 3000),
  databaseUrl: required('DATABASE_URL', 'postgres://postgres:postgres@127.0.0.1:5432/hares'),
  authSecret: required('AUTH_SECRET', 'dev-only-secret-change-me-0123456789abcdef'),
  sweepToken: process.env.SWEEP_TOKEN || 'dev-sweep-token',
  alertWebhookUrl: process.env.ALERT_WEBHOOK_URL || '',
  appBaseUrl: process.env.APP_BASE_URL || 'http://localhost:3000',
  sessionCookie: 'hares_session',
  sessionTtlSeconds: 8 * 60 * 60,
  version: '1.0.0'
};

module.exports = config;
