const crypto = require('crypto');
const db = require('../db');
const { validatePublicUrl } = require('../utils/ssrfValidator');
const { validateOutboundUrl } = require('../utils/ssrf');
const { encryptSecret, decryptSecret } = require('../utils/symmetricEncryption');
const { retryDelivery, attemptDelivery, enqueueRedeliveries } = require('../services/webhook');
const { isQueueEnabled } = require('../services/webhookQueue');

const { WEBHOOK_EVENTS: VALID_EVENTS, WEBHOOK_EVENT_DESCRIPTIONS } = require('../services/webhookEvents');
const {
  parsePagination,
  buildKeysetWhere,
  formatPage,
  markLegacyPagination,
} = require('../utils/pagination');

// Shared URL validation for create/update: HTTPS-only + SSRF check.
async function validateWebhookUrl(url) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { status: 400, body: { error: 'Invalid URL format' } };
  }
  if (parsedUrl.protocol !== 'https:') {
    return { status: 400, body: { error: 'Webhook URL must use HTTPS' } };
  }
  const ssrfCheck = await validateOutboundUrl(url);
  if (!ssrfCheck.valid) {
    return {
      status: 400,
      body: {
        error: 'SSRF_BLOCKED',
        message: 'The provided URL resolves to a restricted network range.',
      },
    };
  }
  return null;
}

async function create(req, res, next) {
  try {
    const { url, events } = req.body;

    // Webhook endpoints must be HTTPS to protect the HMAC secret in transit
    const urlError = await validateWebhookUrl(url);
    if (urlError) return res.status(urlError.status).json(urlError.body);

    const invalidEvents = (events || []).filter((e) => !VALID_EVENTS.includes(e));
    if (invalidEvents.length) {
      return res.status(400).json({ error: `Invalid events: ${invalidEvents.join(', ')}` });
    }

    const plainSecret = crypto.randomBytes(32).toString('hex');
    const encryptedSecret = encryptSecret(plainSecret);

    const { rows } = await db.query(
      `INSERT INTO webhooks (user_id, url, secret, events)
       VALUES ($1, $2, $3, $4)
       RETURNING id, url, events, active, created_at`,
      [req.user.userId, url, encryptedSecret, events || []]
    );

    // Return the plain secret once — it will not be shown again
    res.status(201).json({ ...rows[0], secret: plainSecret });
  } catch (err) {
    next(err);
  }
}

// FE-203: summary of an endpoint's delivery health for the Webhooks page.
function buildHealth(wh, stats) {
  const total = Number(stats.total_24h) || 0;
  const delivered = Number(stats.delivered_24h) || 0;
  let status = 'healthy';
  if (wh.disabled_at || !wh.active) status = 'disabled';
  else if ((wh.consecutive_failures || 0) > 0) status = 'failing';
  return {
    status,
    success_rate_24h: total ? Math.round((delivered / total) * 1000) / 10 : null,
    deliveries_24h: total,
    last_success_at: stats.last_success_at || null,
    consecutive_failures: wh.consecutive_failures || 0,
    pending_deliveries: Number(stats.pending_count) || 0,
  };
}

async function list(req, res, next) {
  try {
    const { rows } = await db.query(
      `SELECT w.id, w.url, w.events, w.active, w.created_at, w.secret,
              w.consecutive_failures, w.disabled_at, w.disabled_reason,
              h.total_24h, h.delivered_24h, h.last_success_at, h.pending_count
       FROM webhooks w
       LEFT JOIN LATERAL (
         SELECT COUNT(*) FILTER (WHERE wd.created_at > NOW() - INTERVAL '24 hours' AND wd.status IN ('delivered', 'failed'))::int AS total_24h,
                COUNT(*) FILTER (WHERE wd.created_at > NOW() - INTERVAL '24 hours' AND wd.status = 'delivered')::int AS delivered_24h,
                MAX(COALESCE(wd.completed_at, wd.created_at)) FILTER (WHERE wd.status = 'delivered') AS last_success_at,
                COUNT(*) FILTER (WHERE wd.status = 'pending')::int AS pending_count
         FROM webhook_deliveries wd WHERE wd.webhook_id = w.id
       ) h ON TRUE
       WHERE w.user_id = $1 ORDER BY w.created_at DESC`,
      [req.user.userId]
    );

    const webhooks = rows.map((wh) => {
      let secretMasked = null;
      if (wh.secret) {
        try {
          const plain = decryptSecret(wh.secret);
          secretMasked = plain.slice(0, 4) + '****';
        } catch {
          secretMasked = '****';
        }
      }
      const { secret: _omit, total_24h, delivered_24h, last_success_at, pending_count, ...rest } = wh;
      return {
        ...rest,
        secret_masked: secretMasked,
        health: buildHealth(rest, { total_24h, delivered_24h, last_success_at, pending_count }),
      };
    });

    res.json({ webhooks });
  } catch (err) {
    next(err);
  }
}

async function listDeliveries(req, res, next) {
  try {
    const { webhook_id } = req.query;
    let query = `
      SELECT wd.id, wd.webhook_id, wd.event_type, wd.target_url, wd.status_code,
             wd.response_time_ms, wd.status, wd.attempt, wd.max_attempts, wd.error_message,
             wd.created_at, wd.completed_at
      FROM webhook_deliveries wd
      JOIN webhooks w ON w.id = wd.webhook_id
      WHERE w.user_id = $1
    `;
    const params = [req.user.userId];
    if (webhook_id) {
      params.push(webhook_id);
      query += ` AND wd.webhook_id = $${params.length}`;
    }
    if (['delivered', 'failed', 'pending'].includes(req.query.status)) {
      params.push(req.query.status);
      query += ` AND wd.status = $${params.length}`;
    }
    if (req.query.event_type) {
      params.push(String(req.query.event_type));
      query += ` AND wd.event_type = $${params.length}`;
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 100);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    params.push(limit + 1, offset);
    query += ` ORDER BY wd.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;
    const { rows } = await db.query(query, params);
    res.json({ deliveries: rows.slice(0, limit), has_more: rows.length > limit });
  } catch (err) {
    next(err);
  }
}

const ROTATION_OVERLAP_HOURS = parseInt(process.env.WEBHOOK_SECRET_ROTATION_OVERLAP_HOURS || '24', 10);

/**
 * POST /api/webhooks/:id/rotate-secret
 * Issues a new signing secret while keeping the old one valid for a grace
 * window, so in-flight deliveries and not-yet-updated verifiers don't break.
 */
async function rotateSecret(req, res, next) {
  try {
    const { id } = req.params;

    const { rows } = await db.query(
      `SELECT id, secret FROM webhooks WHERE id = $1 AND user_id = $2`,
      [id, req.user.userId]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'Webhook not found' });
    }

    const newPlainSecret = crypto.randomBytes(32).toString('hex');
    const newEncryptedSecret = encryptSecret(newPlainSecret);

    const { rows: updated } = await db.query(
      `UPDATE webhooks
          SET secret = $1,
              previous_secret = $2,
              previous_secret_expires_at = NOW() + ($3 || ' hours')::interval
        WHERE id = $4
        RETURNING id, url, events, active, created_at, previous_secret_expires_at`,
      [newEncryptedSecret, rows[0].secret, ROTATION_OVERLAP_HOURS, id]
    );

    // Return the plain secret once — it will not be shown again
    res.json({ ...updated[0], secret: newPlainSecret, rotation_overlap_hours: ROTATION_OVERLAP_HOURS });
  } catch (err) {
    next(err);
  }
}

async function retry(req, res, next) {
  try {
    const { id } = req.params;
    // Verify ownership
    const { rows } = await db.query(
      `SELECT wd.id FROM webhook_deliveries wd
       JOIN webhooks w ON w.id = wd.webhook_id
       WHERE wd.id = $1 AND w.user_id = $2`,
      [id, req.user.userId]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'Delivery not found or not owned by user' });
    }
    await retryDelivery(id);
    res.json({ message: 'Retry initiated' });
  } catch (err) {
    next(err);
  }
}

async function update(req, res, next) {
  try {
    const { id } = req.params;
    const { url, events, active } = req.body;

    // Verify ownership
    const { rows: owned } = await db.query(
      `SELECT id FROM webhooks WHERE id = $1 AND user_id = $2`,
      [id, req.user.userId]
    );
    if (!owned.length) return res.status(404).json({ error: 'Webhook not found' });

    if (url !== undefined) {
      const urlError = await validateWebhookUrl(url);
      if (urlError) return res.status(urlError.status).json(urlError.body);
    }

    const invalidEvents = (events || []).filter((e) => !VALID_EVENTS.includes(e));
    if (invalidEvents.length) {
      return res.status(400).json({ error: `Invalid events: ${invalidEvents.join(', ')}` });
    }

    const { rows } = await db.query(
      `UPDATE webhooks
       SET url = COALESCE($1, url),
           events = COALESCE($2, events),
           active = COALESCE($3, active),
           -- Re-enabling an endpoint (BE-217) starts it with a clean slate, otherwise the
           -- next single failure would put it straight back over the auto-disable threshold.
           consecutive_failures = CASE WHEN $3::boolean IS TRUE THEN 0 ELSE consecutive_failures END,
           disabled_at = CASE WHEN $3::boolean IS TRUE THEN NULL ELSE disabled_at END,
           disabled_reason = CASE WHEN $3::boolean IS TRUE THEN NULL ELSE disabled_reason END
       WHERE id = $4 AND user_id = $5
       RETURNING id, url, events, active, created_at, consecutive_failures, disabled_at, disabled_reason`,
      [url || null, events || null, active !== undefined ? active : null, id, req.user.userId]
    );

    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
}

const REDELIVERY_CAP = 500;
const DEFAULT_REDELIVERY_WINDOW_DAYS = 7;
const DELIVERY_STATUSES = ['delivered', 'failed', 'pending'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

/**
 * Resource loader for isAdminOrOwner on /:id routes. Another user's webhook comes back
 * as null, so it looks missing (404) rather than forbidden. Admins never reach the loader.
 */
async function loadWebhookForOwner(req) {
  if (!UUID_RE.test(req.params.id)) return null;
  const { rows } = await db.query('SELECT id, user_id FROM webhooks WHERE id = $1', [req.params.id]);
  if (!rows[0] || rows[0].user_id !== req.user.userId) return null;
  return rows[0];
}

// Opaque keyset cursor over (created_at, id), newest first.
function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ t: row.cursor_at, i: row.id })).toString('base64url');
}

function decodeCursor(raw) {
  try {
    const { t, i } = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
    if (typeof t !== 'string' || !CURSOR_TIME_RE.test(t) || typeof i !== 'string' || !UUID_RE.test(i)) return null;
    return { t, i };
  } catch {
    return null;
  }
}

/**
 * GET /api/webhooks/:id/deliveries?status=&cursor=&limit=
 * Delivery attempts for one endpoint, newest first. `next_cursor` is null on the last page.
 */
async function listWebhookDeliveries(req, res, next) {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Webhook not found' });
    const { status, cursor: rawCursor } = req.query;
    if (status !== undefined && !DELIVERY_STATUSES.includes(status)) {
      return res.status(400).json({ error: `status must be one of ${DELIVERY_STATUSES.join(', ')}` });
    }
    let cursor = null;
    if (rawCursor !== undefined) {
      cursor = decodeCursor(rawCursor);
      if (!cursor) return res.status(400).json({ error: 'Invalid cursor' });
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);

    const params = [req.params.id];
    let where = 'wd.webhook_id = $1';
    if (status) {
      params.push(status);
      where += ` AND wd.status = $${params.length}`;
    }
    if (cursor) {
      params.push(cursor.t, cursor.i);
      where += ` AND (wd.created_at, wd.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
    }
    params.push(limit + 1);

    const { rows } = await db.query(
      `SELECT wd.id, wd.payload->>'id' AS event_id, wd.event_type, wd.status, wd.status_code,
              wd.response_time_ms AS latency_ms, wd.attempt, wd.max_attempts, wd.error_message,
              wd.response_body, wd.created_at,
              to_char(wd.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
       FROM webhook_deliveries wd
       WHERE ${where}
       ORDER BY wd.created_at DESC, wd.id DESC
       LIMIT $${params.length}`,
      params
    );

    const page = rows.slice(0, limit);
    res.json({
      deliveries: page.map(({ cursor_at: _omit, ...delivery }) => delivery),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/webhooks/:id/deliveries/:deliveryId/redeliver
 * Re-enqueues one failed delivery's original payload (same event id, fresh signature).
 */
async function redeliverDelivery(req, res, next) {
  try {
    if (!UUID_RE.test(req.params.id) || !UUID_RE.test(req.params.deliveryId)) {
      return res.status(404).json({ error: 'Failed delivery not found' });
    }
    const { rows: hooks } = await db.query('SELECT id, user_id, active FROM webhooks WHERE id = $1', [req.params.id]);
    if (!hooks.length) return res.status(404).json({ error: 'Webhook not found' });
    if (!isQueueEnabled()) return res.status(503).json({ error: 'Redelivery is unavailable: the webhook queue is not running' });
    if (!hooks[0].active) return res.status(409).json({ error: 'Webhook endpoint is disabled. Re-enable it before redelivering.' });

    const { rows } = await db.query(
      `SELECT id, event_type, payload FROM webhook_deliveries
       WHERE id = $1 AND webhook_id = $2 AND status = 'failed'`,
      [req.params.deliveryId, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Failed delivery not found' });

    await enqueueRedeliveries(hooks[0], rows);
    res.status(202).json({ message: 'Redelivery queued', enqueued: 1 });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/webhooks/:id/redeliver-failed?since=<ISO 8601>
 * Re-enqueues failed deliveries since `since` (default: 7 days ago), capped at
 * REDELIVERY_CAP events. Events that already have a delivered attempt are skipped, and
 * one failed attempt is sent per event, so a retried event is not sent twice.
 */
async function redeliverFailed(req, res, next) {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Webhook not found' });
    let since = new Date(Date.now() - DEFAULT_REDELIVERY_WINDOW_DAYS * 86_400_000);
    if (req.query.since) {
      since = new Date(req.query.since);
      if (Number.isNaN(since.getTime())) return res.status(400).json({ error: 'since must be an ISO 8601 timestamp' });
    }

    const { rows: hooks } = await db.query('SELECT id, user_id, active FROM webhooks WHERE id = $1', [req.params.id]);
    if (!hooks.length) return res.status(404).json({ error: 'Webhook not found' });
    if (!isQueueEnabled()) return res.status(503).json({ error: 'Redelivery is unavailable: the webhook queue is not running' });
    if (!hooks[0].active) return res.status(409).json({ error: 'Webhook endpoint is disabled. Re-enable it before redelivering.' });

    const { rows } = await db.query(
      `SELECT id, event_type, payload FROM (
         SELECT DISTINCT ON (COALESCE(wd.payload->>'id', wd.id::text))
                wd.id, wd.event_type, wd.payload, wd.created_at
         FROM webhook_deliveries wd
         WHERE wd.webhook_id = $1 AND wd.status = 'failed' AND wd.created_at >= $2
           AND NOT EXISTS (
             SELECT 1 FROM webhook_deliveries ok
             WHERE ok.webhook_id = wd.webhook_id AND ok.status = 'delivered'
               AND COALESCE(ok.payload->>'id', ok.id::text) = COALESCE(wd.payload->>'id', wd.id::text)
           )
         ORDER BY COALESCE(wd.payload->>'id', wd.id::text), wd.created_at DESC
       ) latest
       ORDER BY created_at DESC
       LIMIT $3`,
      [req.params.id, since.toISOString(), REDELIVERY_CAP + 1]
    );

    const capped = rows.length > REDELIVERY_CAP;
    const batch = rows.slice(0, REDELIVERY_CAP);
    const enqueued = await enqueueRedeliveries(hooks[0], batch);
    res.status(202).json({ message: 'Redelivery queued', enqueued, capped, cap: REDELIVERY_CAP });
  } catch (err) {
    next(err);
  }
}

function listEvents(req, res) {
  res.json({
    events: VALID_EVENTS.map((name) => ({ name, description: WEBHOOK_EVENT_DESCRIPTIONS[name] })),
  });
}

/**
 * POST /api/webhooks/:id/reenable (FE-203)
 * Sends a test delivery to an auto-disabled endpoint and only re-enables it
 * (with a clean failure streak) when that delivery succeeds.
 */
async function reenable(req, res, next) {
  try {
    const { rows } = await db.query(
      'SELECT * FROM webhooks WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.userId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Webhook not found' });
    const payload = { event: 'webhook.test', data: { webhook_id: rows[0].id }, timestamp: new Date().toISOString() };
    try {
      await attemptDelivery(rows[0], payload, 1, 1);
    } catch (err) {
      return res.status(422).json({ error: `Test delivery failed: ${err.message}` });
    }
    const { rows: updated } = await db.query(
      `UPDATE webhooks SET active = TRUE, consecutive_failures = 0, disabled_at = NULL, disabled_reason = NULL
       WHERE id = $1 AND user_id = $2
       RETURNING id, url, events, active, created_at, consecutive_failures, disabled_at, disabled_reason`,
      [req.params.id, req.user.userId]
    );
    res.json(updated[0]);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listEvents,
  create,
  update,
  list,
  listDeliveries,
  listWebhookDeliveries,
  loadWebhookForOwner,
  redeliverDelivery,
  redeliverFailed,
  retry,
  rotateSecret,
  reenable,
};
