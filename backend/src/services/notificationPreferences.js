const db = require('../db');

const EVENT_TYPES = [
  'payment_received',
  'payment_sent',
  'payment_failed',
  'request_received',
  'scheduled_payment_executed',
  'kyc_status_changed',
  'security_alert',
  'escrow_update',
  'dispute_update',
  'marketing',
  // Operational notices (fee config reminders, webhook failures). Not in the
  // original spec list; added so these sends can go through notify().
  'system_update',
];

const CHANNELS = ['email', 'sms', 'push', 'inbox'];

// Defaults for unset overrides. SMS costs money, so it is opt-in per event
// except for security alerts. Marketing is opt-in on every channel.
function defaultEnabled(eventType, channel) {
  if (eventType === 'marketing') return false;
  if (eventType === 'security_alert') return true;
  if (channel === 'sms') return false;
  return true;
}

function key(eventType, channel) {
  return `${eventType}:${channel}`;
}

function resolveMatrix(overrides) {
  const matrix = {};
  for (const eventType of EVENT_TYPES) {
    matrix[eventType] = {};
    for (const channel of CHANNELS) {
      const k = key(eventType, channel);
      matrix[eventType][channel] = overrides.has(k)
        ? overrides.get(k)
        : defaultEnabled(eventType, channel);
    }
  }
  return matrix;
}

async function loadOverrides(userId, eventType = null) {
  const params = [userId];
  let sql = 'SELECT event_type, channel, enabled FROM notification_preferences WHERE user_id = $1';
  if (eventType) {
    params.push(eventType);
    sql += ' AND event_type = $2';
  }
  const { rows } = await db.query(sql, params);
  return new Map(rows.map((r) => [key(r.event_type, r.channel), r.enabled]));
}

/** Full preference matrix for a user: { [eventType]: { [channel]: boolean } } */
async function getPreferences(userId) {
  return resolveMatrix(await loadOverrides(userId));
}

/** Set of channels enabled for one event type. Used by notify(). */
async function getEnabledChannels(userId, eventType) {
  const matrix = resolveMatrix(await loadOverrides(userId, eventType));
  return new Set(CHANNELS.filter((channel) => matrix[eventType][channel]));
}

/**
 * Validates a partial update of the shape
 * { [eventType]: { [channel]: boolean } }. Returns an array of { field, message }.
 */
function validatePreferenceUpdates(updates) {
  const errors = [];
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    return [{ field: 'preferences', message: 'preferences must be an object keyed by event type' }];
  }
  for (const [eventType, channelMap] of Object.entries(updates)) {
    if (!EVENT_TYPES.includes(eventType)) {
      errors.push({ field: `preferences.${eventType}`, message: 'unknown event type' });
      continue;
    }
    if (!channelMap || typeof channelMap !== 'object' || Array.isArray(channelMap)) {
      errors.push({ field: `preferences.${eventType}`, message: 'must be an object keyed by channel' });
      continue;
    }
    for (const [channel, value] of Object.entries(channelMap)) {
      if (!CHANNELS.includes(channel)) {
        errors.push({ field: `preferences.${eventType}.${channel}`, message: 'unknown channel' });
      } else if (typeof value !== 'boolean') {
        errors.push({ field: `preferences.${eventType}.${channel}`, message: 'must be a boolean' });
      }
    }
  }
  return errors;
}

/**
 * Applies a validated partial update and returns the resulting full matrix.
 * Throws { status: 422 } if the update would leave security_alert with no
 * channel enabled: users must always be able to receive security alerts.
 */
async function updatePreferences(userId, updates) {
  const current = resolveMatrix(await loadOverrides(userId));
  const merged = {};
  for (const eventType of EVENT_TYPES) {
    merged[eventType] = { ...current[eventType], ...(updates[eventType] || {}) };
  }

  if (!CHANNELS.some((channel) => merged.security_alert[channel])) {
    const err = new Error('security_alert must keep at least one channel enabled');
    err.status = 422;
    err.code = 'SECURITY_ALERT_REQUIRED';
    throw err;
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    for (const [eventType, channelMap] of Object.entries(updates)) {
      for (const [channel, enabled] of Object.entries(channelMap)) {
        await client.query(
          `INSERT INTO notification_preferences (user_id, event_type, channel, enabled, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (user_id, event_type, channel)
           DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
          [userId, eventType, channel, enabled],
        );
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return merged;
}

module.exports = {
  EVENT_TYPES,
  CHANNELS,
  defaultEnabled,
  getPreferences,
  getEnabledChannels,
  validatePreferenceUpdates,
  updatePreferences,
};
