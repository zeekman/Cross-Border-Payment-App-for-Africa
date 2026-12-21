const db = require('../db');
const logger = require('../utils/logger');
const webpush = require('./webpush');
const { persistAndBroadcast } = require('./notificationInbox');
const { CHANNELS, EVENT_TYPES, getEnabledChannels } = require('./notificationPreferences');

async function dispatchPush(userId, { title, body, data }) {
  const { rows } = await db.query(
    'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1 AND active = true',
    [userId],
  );
  // Fan out to every active device. Failures (including permanent 410/404)
  // are tracked per subscription inside webpush.sendNotification.
  const payload = JSON.stringify({ title, body, data });
  await Promise.all(rows.map((sub) => webpush.sendNotification(
    { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, sub.id, db,
  ).catch(() => {})));
}

function dispatch(channel, userId, spec) {
  switch (channel) {
    case 'email':
    case 'sms':
      // Thunk supplied by the caller: () => Promise
      return spec();
    case 'push':
      return dispatchPush(userId, spec);
    case 'inbox':
      return persistAndBroadcast(userId, spec.type, spec.title, spec.body, spec.data || {});
    default:
      throw new Error(`Unknown notification channel: ${channel}`);
  }
}

/**
 * Single entry point for every user-facing notification.
 *
 * channels: any of
 *   email: () => Promise      sends via email.js
 *   sms:   () => Promise      sends via sms.js
 *   push:  { title, body, data }
 *   inbox: { type, title, body, data }
 *
 * Only channels enabled for (userId, eventType) are dispatched.
 *
 * options.essential: auth flows (verification, OTP, password reset) that the
 * user cannot opt out of, because without them they cannot log in or recover
 * their account. Skips preference lookup.
 *
 * Every enabled channel is attempted. If any fails, the first error is
 * rethrown after all channels settle, so callers keep their existing
 * error handling.
 */
async function notify(userId, eventType, channels, { essential = false } = {}) {
  if (!EVENT_TYPES.includes(eventType)) {
    throw new Error(`Unknown notification event type: ${eventType}`);
  }
  for (const channel of Object.keys(channels)) {
    if (!CHANNELS.includes(channel)) {
      throw new Error(`Unknown notification channel: ${channel}`);
    }
  }

  const requested = CHANNELS.filter((channel) => channels[channel]);
  const enabled = essential ? new Set(requested) : await getEnabledChannels(userId, eventType);
  const selected = requested.filter((channel) => enabled.has(channel));

  const results = await Promise.allSettled(
    selected.map((channel) => dispatch(channel, userId, channels[channel])),
  );

  const failures = [];
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      failures.push(result.reason);
      logger.warn('Notification channel failed', {
        userId,
        eventType,
        channel: selected[i],
        error: result.reason?.message,
      });
    }
  });
  if (failures.length > 0) throw failures[0];
}

module.exports = { notify };
