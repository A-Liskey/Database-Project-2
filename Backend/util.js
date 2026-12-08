// Shared helpers: HTTP errors, async wrapper, input validation, money math.

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Express 4 does not catch rejected promises; forward them to the error handler.
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function str(value, field, { required = false, max = 255 } = {}) {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    if (required) throw new HttpError(400, `${field} is required.`);
    return null;
  }
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, `${field} must be ${max} characters or fewer.`);
  return trimmed;
}

function num(value, field, { required = false, min, max, integer = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpError(400, `${field} is required.`);
    return null;
  }
  const n = typeof value === 'number' ? value : (typeof value === 'string' ? Number(value) : NaN);
  if (!Number.isFinite(n)) throw new HttpError(400, `${field} must be a number.`);
  if (integer && !Number.isInteger(n)) throw new HttpError(400, `${field} must be a whole number.`);
  if (min !== undefined && n < min) throw new HttpError(400, `${field} must be at least ${min}.`);
  if (max !== undefined && n > max) throw new HttpError(400, `${field} must be at most ${max}.`);
  return n;
}

function id(value, field) {
  return num(value, field, { required: true, integer: true, min: 1 });
}

function bool(value, field) {
  if (value === undefined || value === null || value === '') return false;
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  throw new HttpError(400, `${field} must be true or false.`);
}

// Accepts YYYY-MM-DD and returns it unchanged if it is a real calendar date.
function date(value, field, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpError(400, `${field} is required.`);
    return null;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, `${field} must be a date in YYYY-MM-DD format.`);
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `${field} is not a valid date.`);
  }
  return value;
}

function today() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function oneOf(value, allowed, field) {
  if (!allowed.includes(value)) {
    throw new HttpError(400, `${field} must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

function array(value, field, { min = 0, max = 100 } = {}) {
  if (value === undefined || value === null) value = [];
  if (!Array.isArray(value)) throw new HttpError(400, `${field} must be a list.`);
  if (value.length < min) throw new HttpError(400, `${field} must contain at least ${min} item(s).`);
  if (value.length > max) throw new HttpError(400, `${field} can contain at most ${max} items.`);
  return value;
}

// Timestamps may be back-dated only when ALLOW_DEMO_DATES=true. This lets the
// dashboard queries about overdue/late bills be demonstrated without waiting
// days. Returns 'YYYY-MM-DD HH:MM:SS' or null (meaning "use the database's NOW").
function demoTimestamp(value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (process.env.ALLOW_DEMO_DATES !== 'true') {
    throw new HttpError(400, `${field} can only be set when ALLOW_DEMO_DATES=true.`);
  }
  const m = typeof value === 'string' &&
    value.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) throw new HttpError(400, `${field} must be YYYY-MM-DD or YYYY-MM-DD HH:MM[:SS].`);
  date(m[1], field);
  const [h, mi, s] = [m[2] || '00', m[3] || '00', m[4] || '00'];
  if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) {
    throw new HttpError(400, `${field} has an invalid time.`);
  }
  return `${m[1]} ${h}:${mi}:${s}`;
}

const placeholders = list => list.map(() => '?').join(', ');

module.exports = {
  HttpError, wrap, round2, str, num, id, bool, date, today, oneOf, array,
  demoTimestamp, placeholders
};
