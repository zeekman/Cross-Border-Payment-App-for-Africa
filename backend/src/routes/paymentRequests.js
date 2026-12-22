const express = require('express');
const { param, validationResult } = require('express-validator');
const auth = require('../middleware/auth');
const { readLimiter, paymentRequestCreateLimiter } = require('../middleware/rateLimiter');
const paymentRequestValidators = require('../validators/paymentRequestValidators');
const { readLimiter } = require('../middleware/rateLimiter');
const idempotency = require('../middleware/idempotency');
const { create, getById, markClaimed, listMine, cancel } = require('../controllers/paymentRequestController');

const router = express.Router();

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  next();
};

/**
 * @openapi
 * /api/payment-requests:
 *   post:
 *     summary: Create a payment request
 *     description: >
 *       Request schema is generated from the same express-validator chains
 *       enforced at runtime (see validators/paymentRequestValidators.js).
 *       Limited to 20 creations per hour per user; at most 100 open requests
 *       per user (429 otherwise).
 *     tags: [Payment Requests]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PaymentRequestCreateRequest'
 *     responses:
 *       200:
 *         description: Payment request created
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: Wallet not found
 *       429:
 *         description: Rate limit exceeded or too many open requests
 */
router.post('/', auth, paymentRequestCreateLimiter, paymentRequestValidators, validate, create);

router.post('/', auth, idempotency, create);
// BE-224: reject non-UUID ids with 400 instead of letting Postgres raise (500).
const validateId = [
  param('id').isUUID().withMessage('id must be a valid UUID'),
  validate,
];

router.get('/', auth, listMine);
router.get('/:id', readLimiter, validateId, getById);
router.delete('/:id', auth, validateId, cancel);
router.post('/:id/claim', auth, validateId, idempotency, markClaimed);

module.exports = router;
