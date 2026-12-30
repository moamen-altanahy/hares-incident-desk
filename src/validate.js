'use strict';

const { badRequest } = require('./http');

function text(value, field, { min = 1, max = 500, optional = false, trim = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw badRequest('invalid_' + field, `${field} is required.`);
  }
  if (typeof value !== 'string') throw badRequest('invalid_' + field, `${field} must be text.`);
  const out = trim ? value.trim() : value;
  if (out.length < min) throw badRequest('invalid_' + field, `${field} must be at least ${min} characters.`);
  if (out.length > max) throw badRequest('invalid_' + field, `${field} must be at most ${max} characters.`);
  return out;
}

function email(value, field = 'email', { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw badRequest('invalid_' + field, `${field} is required.`);
  }
  const out = String(value).trim().toLowerCase();
  if (out.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(out)) {
    throw badRequest('invalid_' + field, `${field} must be a valid email address.`);
  }
  return out;
}

function oneOf(value, field, allowed, { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw badRequest('invalid_' + field, `${field} is required.`);
  }
  const out = String(value);
  if (!allowed.includes(out)) {
    throw badRequest('invalid_' + field, `${field} must be one of: ${allowed.join(', ')}.`);
  }
  return out;
}

function isoDate(value, field, { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw badRequest('invalid_' + field, `${field} is required.`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('invalid_' + field, `${field} must be a date.`);
  return date;
}

function integer(value, field, { min = 0, max = 1_000_000, optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw badRequest('invalid_' + field, `${field} is required.`);
  }
  const out = Number(value);
  if (!Number.isInteger(out) || out < min || out > max) {
    throw badRequest('invalid_' + field, `${field} must be a whole number between ${min} and ${max}.`);
  }
  return out;
}

function uuid(value, field, { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw badRequest('invalid_' + field, `${field} is required.`);
  }
  const out = String(value);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(out)) {
    throw badRequest('invalid_' + field, `${field} must be an id.`);
  }
  return out;
}

function boolean(value, field, { optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return null;
    throw badRequest('invalid_' + field, `${field} is required.`);
  }
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw badRequest('invalid_' + field, `${field} must be true or false.`);
}

module.exports = { text, email, oneOf, isoDate, integer, uuid, boolean };
