const {
  getPreferences,
  updatePreferences,
  validatePreferenceUpdates,
} = require('../services/notificationPreferences');

/**
 * GET /api/notifications/preferences
 * Returns { preferences: { [eventType]: { [channel]: boolean } } } with
 * defaults filled in for every unset pair.
 */
async function getNotificationPreferences(req, res, next) {
  try {
    const preferences = await getPreferences(req.user.userId);
    res.json({ preferences });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/notifications/preferences
 * Body: { preferences: { [eventType]: { [channel]: boolean } } }
 * Partial updates are allowed. Returns the full resulting matrix.
 */
async function updateNotificationPreferences(req, res, next) {
  try {
    const updates = req.body?.preferences;
    const errors = validatePreferenceUpdates(updates);
    if (errors.length > 0) {
      return res.status(400).json({ errors });
    }

    const preferences = await updatePreferences(req.user.userId, updates);
    res.json({ preferences });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    next(err);
  }
}

module.exports = { getNotificationPreferences, updateNotificationPreferences };
