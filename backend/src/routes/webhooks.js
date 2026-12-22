const router = require('express').Router();
const authMiddleware = require('../middleware/auth');
const isAdminOrOwner = require('../middleware/isAdminOrOwner');
const { readLimiter, redeliveryLimiter } = require('../middleware/rateLimiter');
const {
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
} = require('../controllers/webhookController');

router.use(authMiddleware);
router.use(readLimiter);

router.get('/events', listEvents);
router.post('/', create);
router.put('/:id', update);
router.get('/', list);
router.get('/deliveries', listDeliveries);

/**
 * @openapi
 * /api/webhooks/{id}/deliveries:
 *   get:
 *     summary: List delivery attempts for a webhook
 *     description: Newest first. Pass the returned `next_cursor` back as `cursor` to fetch the next page. Response bodies are truncated to 1 KB.
 *     tags: [Webhooks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [delivered, failed, pending] }
 *       - in: query
 *         name: cursor
 *         schema: { type: string }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 50 }
 *     responses:
 *       200:
 *         description: A page of delivery attempts
 *       400:
 *         description: Invalid status or cursor
 *       404:
 *         description: Webhook not found (also returned for another user's webhook)
 */
router.get('/:id/deliveries', isAdminOrOwner(loadWebhookForOwner), listWebhookDeliveries);

/**
 * @openapi
 * /api/webhooks/{id}/deliveries/{deliveryId}/redeliver:
 *   post:
 *     summary: Redeliver a failed delivery
 *     description: Re-enqueues the original payload with the same event id, a fresh timestamp and signature, and the X-AfriPay-Redelivery header. Rate limited to 5 requests per minute.
 *     tags: [Webhooks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: path
 *         name: deliveryId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       202:
 *         description: Redelivery queued
 *       404:
 *         description: Webhook or failed delivery not found
 *       409:
 *         description: Endpoint is disabled
 *       429:
 *         description: Rate limit exceeded
 *       503:
 *         description: Webhook queue is not running
 */
router.post(
  '/:id/deliveries/:deliveryId/redeliver',
  redeliveryLimiter,
  isAdminOrOwner(loadWebhookForOwner),
  redeliverDelivery
);

/**
 * @openapi
 * /api/webhooks/{id}/redeliver-failed:
 *   post:
 *     summary: Bulk redeliver failed deliveries
 *     description: Re-enqueues failed deliveries since `since` (default 7 days ago). Events that already have a delivered attempt are skipped. Capped at 500 events per call; `capped` is true when more remained. Rate limited to 5 requests per minute.
 *     tags: [Webhooks]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: since
 *         schema: { type: string, format: date-time }
 *     responses:
 *       202:
 *         description: Redelivery queued
 *       400:
 *         description: Invalid since timestamp
 *       404:
 *         description: Webhook not found
 *       409:
 *         description: Endpoint is disabled
 *       429:
 *         description: Rate limit exceeded
 *       503:
 *         description: Webhook queue is not running
 */
router.post('/:id/redeliver-failed', redeliveryLimiter, isAdminOrOwner(loadWebhookForOwner), redeliverFailed);

router.post('/deliveries/:id/retry', retry);
router.post('/:id/rotate-secret', rotateSecret);
router.post('/:id/reenable', reenable);

module.exports = router;
