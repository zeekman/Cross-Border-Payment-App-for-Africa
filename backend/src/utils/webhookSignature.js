/**
 * Webhook Signature
 *
 * The only HMAC-SHA256 implementation for outbound webhook deliveries. Delivery
 * (services/webhook.js) and verification must both go through this module so the
 * bytes merchants check are the bytes we sign.
 *
 * Headers sent with each delivery (see docs/webhooks.md):
 *   X-AfriPay-Timestamp:        <unix seconds>
 *   X-AfriPay-Signature-v2:     t=<unix>,v1=<hex HMAC_SHA256(secret, "<unix>.<raw body>")>[,v1=<previous>]
 *   X-AfriPay-Signature-256:    sha256=<hex HMAC_SHA256(secret, body)>[,sha256=<previous>]   (deprecated)
 *
 * Several signatures are sent during a secret-rotation overlap window so a receiver
 * that has not rolled its verification key yet still accepts the payload.
 */

const crypto = require('crypto');

const DEFAULT_TOLERANCE_SEC = 300;

/** Hex HMAC-SHA256 of `payload` under `secret`. The single signing primitive. */
function sign(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/** v2 signature: HMAC over "<timestamp>.<body>". */
function computeSignature(secret, timestamp, body) {
  return sign(secret, `${timestamp}.${body}`);
}

function listOf(secrets) {
  return (Array.isArray(secrets) ? secrets : [secrets]).filter(Boolean);
}

/** Build the X-AfriPay-Signature-v2 header value: t=<ts>,v1=<sig>[,v1=<sig_prev>] */
function buildHeader(secrets, timestamp, body) {
  return [`t=${timestamp}`, ...listOf(secrets).map((s) => `v1=${computeSignature(s, timestamp, body)}`)].join(',');
}

/** Build the deprecated X-AfriPay-Signature-256 header value: sha256=<sig>[,sha256=<sig_prev>] */
function buildSignatureHeader(secrets, payload) {
  return listOf(secrets)
    .map((secret) => `sha256=${sign(secret, payload)}`)
    .join(',');
}

function parseHeader(header) {
  const out = { t: null, v1: [] };
  String(header || '').split(',').forEach((part) => {
    const [k, v] = part.split('=');
    if (k === 't') out.t = parseInt(v, 10);
    else if (k === 'v1' && v) out.v1.push(v);
  });
  return out;
}

/** Constant-time comparison of two hex digests. Unequal lengths compare false without throwing. */
function safeEqual(a, b) {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Verify a v2 signature header. Returns true when any secret matches and the
 * timestamp is within toleranceSec of now (replay protection, in both directions).
 */
function verify(header, body, secrets, toleranceSec = DEFAULT_TOLERANCE_SEC) {
  const { t, v1 } = parseHeader(header);
  if (!t || !v1.length) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - t) > toleranceSec) return false;
  return listOf(secrets).some((secret) => {
    const expected = computeSignature(secret, t, body);
    return v1.some((sig) => safeEqual(sig, expected));
  });
}

/**
 * Verify a deprecated X-AfriPay-Signature-256 header against body-only signatures.
 * Returns true if any candidate secret produces a matching signature.
 */
function verifySignature(payload, signatureHeader, secrets) {
  if (!signatureHeader) return false;
  const provided = signatureHeader.split(',').map((s) => s.trim().replace(/^sha256=/, ''));

  return listOf(secrets).some((secret) => {
    const expected = sign(secret, payload);
    return provided.some((sig) => safeEqual(sig, expected));
  });
}

module.exports = {
  sign,
  computeSignature,
  buildHeader,
  buildSignatureHeader,
  parseHeader,
  verify,
  verifySignature,
  DEFAULT_TOLERANCE_SEC,
};
