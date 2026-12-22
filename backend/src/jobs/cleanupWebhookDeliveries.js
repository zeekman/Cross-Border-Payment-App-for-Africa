const db = require('../db');
const logger = require('../utils/logger');

const DEFAULT_RETENTION_DAYS = 30;
const BATCH_SIZE = 5000;
const MAX_BATCHES_PER_RUN = 20;

/** WEBHOOK_DELIVERY_RETENTION_DAYS, default 30. Malformed values fall back to the default. */
function retentionDays(env = process.env) {
  const parsed = parseInt(env.WEBHOOK_DELIVERY_RETENTION_DAYS || '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_RETENTION_DAYS;
}

/**
 * Delete webhook delivery log rows older than the retention window, in bounded batches
 * so a large backlog never holds one long lock on the table.
 */
async function cleanupWebhookDeliveries() {
  const days = retentionDays();
  let deleted = 0;
  for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
    const result = await db.query(
      `DELETE FROM webhook_deliveries
       WHERE id IN (
         SELECT id FROM webhook_deliveries
         WHERE created_at < NOW() - make_interval(days => $1)
         LIMIT $2
       )`,
      [days, BATCH_SIZE]
    );
    deleted += result.rowCount;
    if (result.rowCount < BATCH_SIZE) break;
  }
  if (deleted) logger.info('Cleaned up old webhook deliveries', { deleted, retentionDays: days });
  return deleted;
}

module.exports = { cleanupWebhookDeliveries, retentionDays };
