const { createLogger, format, transports } = require('winston');
const { redactUrl } = require('./redactUrl');

const isProd = process.env.NODE_ENV === 'production';

// Keys whose values are never logged (compared after normalising case and removing _ / -).
const SENSITIVE_KEYS = new Set([
  'password',
  'pin',
  'otp',
  'token',
  'secret',
  'authorization',
  'cookie',
  'secretkey',
  'encryptedsecretkey',
]);

// Keys whose values are logged raw (identifiers needed for debugging). Never put secrets here.
const RAW_KEYS = new Set(['requestid', 'userid', 'txhash']);

const normalizeKey = (key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, '');

const EMAIL_PATTERN = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-])[A-Za-z0-9.-]*\.([A-Za-z]{2,})/g;
// E.164: "+" followed by 8-15 digits. Keeps the first 3 and last 3 digits.
const PHONE_PATTERN = /\+\d{8,15}\b/g;

const maskEmail = (_, first, domainFirst, tld) => `${first}***@${domainFirst}***.${tld}`;
const maskPhone = (match) => {
  const digits = match.slice(1);
  return `+${digits.slice(0, 3)}${'*'.repeat(digits.length - 6)}${digits.slice(-3)}`;
};

// Redacts URL credentials/tokens, then masks emails and phone numbers inside any string.
function maskString(text) {
  return redactUrl(text).replace(EMAIL_PATTERN, maskEmail).replace(PHONE_PATTERN, maskPhone);
}

function redactValue(value, seen) {
  if (typeof value === 'string') return maskString(value);
  if (value === null || typeof value !== 'object') return value;

  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: maskString(value.message),
      code: value.code,
      stack: value.stack ? maskString(value.stack) : undefined,
    };
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, seen));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value; // Dates, Buffers, class instances

  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = redactEntry(key, item, seen);
  }
  return out;
}

function redactEntry(key, value, seen) {
  const normalized = normalizeKey(key);
  if (RAW_KEYS.has(normalized)) return value;
  if (SENSITIVE_KEYS.has(normalized)) return '[REDACTED]';
  return redactValue(value, seen);
}

// Winston format: walks every top-level field of the log entry (including nested metadata)
// and redacts sensitive keys and PII patterns before any transport sees it.
const redactSensitive = format((info) => {
  const seen = new WeakSet();
  for (const key of Object.keys(info)) {
    info[key] = redactEntry(key, info[key], seen);
  }
  return info;
});

const logger = createLogger({
  level: process.env.LOG_LEVEL || (isProd ? 'info' : 'debug'),
  format: isProd
    ? format.combine(
        format.timestamp(),
        format.errors({ stack: true }),
        redactSensitive(),
        format.json()
      )
    : format.combine(
        format.errors({ stack: true }),
        redactSensitive(),
        format.colorize(),
        format.timestamp({ format: 'HH:mm:ss' }),
        format.printf(({ timestamp, level, message, requestId, ...meta }) => {
        format.errors({ stack: true }),
        format.printf(({ timestamp, level, message, requestId, traceId, ...meta }) => {
          const rid = requestId ? ` [${requestId}]` : '';
          const tid = traceId ? ` [trace:${traceId}]` : '';
          const extra = Object.keys(meta).length ? ' ' + JSON.stringify(meta) : '';
          return `${timestamp} ${level}${rid}${tid}: ${message}${extra}`;
        })
      ),
  transports: [new transports.Console()],
});

module.exports = logger;
