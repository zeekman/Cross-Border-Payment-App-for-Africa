const crypto = require('crypto');
const db = require('../db');

// #1658: tamper-evident audit log hash chain.
// Every row stores prev_hash (the entry_hash of the previous row in the chain)
// and entry_hash = SHA-256 over the canonical serialisation of the row's
// immutable fields plus prev_hash. The chain is written under a transaction
// scoped advisory lock so concurrent inserts cannot fork it.
const AUDIT_CHAIN_LOCK_KEY = 'audit_logs_hash_chain';

function canonicalJson(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalJson);
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = canonicalJson(value[key]);
  return out;
}

function computeEntryHash(row) {
  const payload = JSON.stringify({
    prev_hash: row.prev_hash || null,
    user_id: row.user_id != null ? String(row.user_id) : null,
    actor_role: row.actor_role || null,
    action: row.action || null,
    resource_type: row.resource_type || null,
    resource_id: row.resource_id != null ? String(row.resource_id) : null,
    old_value: canonicalJson(row.old_value),
    new_value: canonicalJson(row.new_value),
    ip_address: row.ip_address || null,
    user_agent: row.user_agent || null,
    metadata: canonicalJson(row.metadata),
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Inserts an audit row as the next link in the hash chain.
 * Runs inside a transaction holding an advisory lock so parallel writers
 * serialise and the chain never forks.
 */
async function insertChainedAuditRow(fields) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [
      AUDIT_CHAIN_LOCK_KEY,
    ]);

    const prevResult = await client.query(
      'SELECT entry_hash FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT 1'
    );
    const prevHash = prevResult.rows[0]?.entry_hash || null;

    const createdResult = await client.query('SELECT NOW() AS now');
    const createdAt = createdResult.rows[0].now;

    const row = {
      user_id: fields.user_id ?? null,
      actor_role: fields.actor_role ?? null,
      action: fields.action,
      resource_type: fields.resource_type ?? null,
      resource_id: fields.resource_id ?? null,
      old_value: fields.old_value ?? null,
      new_value: fields.new_value ?? null,
      ip_address: fields.ip_address ?? null,
      user_agent: fields.user_agent ?? null,
      metadata: fields.metadata ?? null,
      created_at: createdAt,
      prev_hash: prevHash,
    };
    row.entry_hash = computeEntryHash(row);

    await client.query(
      `INSERT INTO audit_logs
         (user_id, actor_role, action, resource_type, resource_id,
          old_value, new_value, ip_address, user_agent, metadata,
          created_at, prev_hash, entry_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        row.user_id,
        row.actor_role,
        row.action,
        row.resource_type,
        row.resource_id,
        row.old_value != null ? JSON.stringify(row.old_value) : null,
        row.new_value != null ? JSON.stringify(row.new_value) : null,
        row.ip_address,
        row.user_agent,
        row.metadata != null ? JSON.stringify(row.metadata) : null,
        row.created_at,
        row.prev_hash,
        row.entry_hash,
      ]
    );

    await client.query('COMMIT');
    return row;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Walks the chain in insertion order and reports the first broken link.
 * A broken link is either a row whose recomputed entry_hash does not match
 * the stored one (modified row) or a row whose prev_hash does not match the
 * previous row's entry_hash (deleted/reordered row).
 */
async function verifyAuditChain() {
  const { rows } = await db.query(
    `SELECT id, user_id, actor_role, action, resource_type, resource_id,
            old_value, new_value, ip_address, user_agent, metadata,
            created_at, prev_hash, entry_hash
     FROM audit_logs
     ORDER BY created_at ASC, id ASC`
  );

  let expectedPrev = null;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const storedPrev = row.prev_hash || null;
    if (storedPrev !== expectedPrev) {
      return {
        valid: false,
        checked: i + 1,
        broken_at: row.id,
        reason: 'prev_hash_mismatch',
        expected_prev_hash: expectedPrev,
        actual_prev_hash: storedPrev,
      };
    }
    const recomputed = computeEntryHash(row);
    if (recomputed !== row.entry_hash) {
      return {
        valid: false,
        checked: i + 1,
        broken_at: row.id,
        reason: 'entry_hash_mismatch',
        expected_entry_hash: recomputed,
        actual_entry_hash: row.entry_hash,
      };
    }
    expectedPrev = row.entry_hash;
  }

  return { valid: true, checked: rows.length, broken_at: null, reason: null };
}

function anonymizeIp(ip) {
  if (!ip) return null;
  const v4 = ip.match(/^(\d+\.\d+\.\d+)\.\d+$/);
  if (v4) return `${v4[1]}.0`;
  const v6 = ip.match(/^(.*):[\da-fA-F]+$/);
  if (v6) return `${v6[1]}:0`;
  return ip;
}

// Legacy helper — kept for backward compatibility with existing callers.
async function log(userId, action, ipAddress, userAgent, metadata = null) {
  try {
    await insertChainedAuditRow({
      user_id: userId,
      action,
      ip_address: anonymizeIp(ipAddress),
      user_agent: userAgent || null,
      metadata: metadata || null,
    });
  } catch {
    // fail silently — audit logging must never break the main request flow
  }
}

/**
 * Structured audit log entry used by all admin and auth controller actions.
 *
 * @param {object} ctx         - Express request (or object with user, ip, headers)
 * @param {string} action      - Machine-readable action name, e.g. 'kyc_approved'
 * @param {object} [resource]  - { type, id, oldValue, newValue }
 */
async function auditLog(ctx, action, resource = {}) {
  try {
    const userId = ctx.user?.userId || ctx.user?.id || resource.userId || null;
    const role = ctx.user?.role || null;
    const ip = anonymizeIp(ctx.ip || ctx.connection?.remoteAddress || null);
    const userAgent = ctx.headers?.['user-agent'] || null;

    await insertChainedAuditRow({
      user_id: userId,
      actor_role: role,
      action,
      resource_type: resource.type || null,
      resource_id: resource.id != null ? String(resource.id) : null,
      old_value: resource.oldValue != null ? resource.oldValue : null,
      new_value: resource.newValue != null ? resource.newValue : null,
      ip_address: ip,
      user_agent: userAgent,
    });
  } catch {
    // fail silently
  }
}

/**
 * BE-037: Compliance report summarizing geo-restriction denials over a date
 * range, grouped by country/route/day, for questions like "how many
 * attempts did we see from a newly-sanctioned jurisdiction last month".
 *
 * @param {object} range
 * @param {string|Date} [range.from] - inclusive start (defaults to 30 days ago)
 * @param {string|Date} [range.to]   - inclusive end (defaults to now)
 * @returns {Promise<{ from: string, to: string, total: number, byCountry: Array, rows: Array }>}
 */
async function getGeoDenialReport({ from, to } = {}) {
  const fromDate = from ? new Date(from) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const toDate = to ? new Date(to) : new Date();

  const { rows } = await db.query(
    `SELECT
       new_value->>'country' AS country,
       new_value->>'route' AS route,
       date_trunc('day', created_at) AS day,
       COUNT(*) AS count
     FROM audit_logs
     WHERE action = 'geo_restriction_denied'
       AND created_at BETWEEN $1 AND $2
     GROUP BY country, route, day
     ORDER BY day DESC, count DESC`,
    [fromDate.toISOString(), toDate.toISOString()]
  );

  const byCountryMap = new Map();
  let total = 0;
  for (const r of rows) {
    const count = parseInt(r.count, 10);
    total += count;
    const country = r.country || 'unknown';
    byCountryMap.set(country, (byCountryMap.get(country) || 0) + count);
  }

  return {
    from: fromDate.toISOString(),
    to: toDate.toISOString(),
    total,
    byCountry: Array.from(byCountryMap.entries()).map(([country, count]) => ({ country, count })),
    rows: rows.map((r) => ({
      country: r.country || 'unknown',
      route: r.route,
      day: r.day,
      count: parseInt(r.count, 10),
    })),
  };
}

/**
 * Log a password-reset event with IP and user agent. Works for both
 * authenticated and unauthenticated requests (e.g. forgot-password, where
 * `ctx.user` is absent) by accepting an explicit userId.
 *
 * @param {object} ctx            - Express request (or object with ip, headers)
 * @param {string} action         - e.g. 'password_reset_requested' | 'password_reset_completed'
 * @param {object} [resource]     - { userId, email, ... } extra context
 */
async function logPasswordResetEvent(ctx, action, resource = {}) {
  return auditLog(ctx, action, {
    ...resource,
    type: resource.type || 'password_reset',
    id: resource.id != null ? resource.id : resource.userId,
  });
}

module.exports = { log, auditLog, logPasswordResetEvent, getGeoDenialReport };
