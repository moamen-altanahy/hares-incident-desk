'use strict';

const path = require('node:path');
const express = require('express');
const config = require('./config');
const { requestId, securityHeaders, rateLimit, ApiError, notFound } = require('./http');
const { attachUser } = require('./auth');

const authRoutes = require('./routes/auth');
const { router: incidentRoutes } = require('./routes/incidents');
const dashboardRoutes = require('./routes/dashboard');
const oncallRoutes = require('./routes/oncall');
const auditRoutes = require('./routes/audit');
const opsRoutes = require('./routes/ops');
const adminRoutes = require('./routes/admin');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.set('etag', 'strong');

app.use(requestId);
app.use(securityHeaders);
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(attachUser);

// One broad limit in front of every API route; the login and public intake
// routes add their own tighter windows.
app.use(
  '/api',
  rateLimit({
    windowMs: 60_000,
    max: 400,
    message: 'Too many requests from this address.'
  })
);

app.use(authRoutes);
app.use(incidentRoutes);
app.use(dashboardRoutes);
app.use(oncallRoutes);
app.use(auditRoutes);
app.use(opsRoutes);
app.use(adminRoutes);

app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    // No long cache: a deploy that changes the interface must show up on the
    // next load, and the files are small.
    maxAge: 0,
    etag: true,
    index: false,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
      else res.setHeader('Cache-Control', 'no-cache');
    }
  })
);

app.use('/api', (req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'No such API route.' }, request_id: req.id });
});

// Everything that is not an API call gets the single-page app, so deep links
// such as /incidents/INC-2026-0007 open the right view.
app.get('*', (req, res, next) => {
  if (req.method !== 'GET') return next(notFound());
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.use((req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'Not found.' }, request_id: req.id });
});

// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  if (error instanceof ApiError) {
    return res.status(error.status).json({
      error: { code: error.code, message: error.message, details: error.details },
      request_id: req.id
    });
  }
  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'invalid_json', message: 'The request body is not valid JSON.' }, request_id: req.id });
  }
  console.error(`[${req.id}] unhandled error`, error);
  res.status(500).json({
    error: { code: 'internal_error', message: 'Something went wrong on our side. The request id is in this response.' },
    request_id: req.id
  });
});

module.exports = app;
