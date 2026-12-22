const express = require('express');
const { body, param, validationResult } = require('express-validator');
const auth = require('../middleware/auth');
const { requireStepUp } = require('../middleware/requireStepUp');
const idempotency = require('../middleware/idempotency');
const { create, list, withdraw, getWithdrawQuote } = require('../controllers/savingsController');

const router = express.Router();

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  next();
};

router.use(auth);

// BE-176: the feature is disabled in production unless explicitly enabled.
// With SAVINGS_ONCHAIN_ENABLED=true, new deposits go to the savings-vault contract;
// existing on-chain vaults are always settled on-chain (see savingsController).
router.use((req, res, next) => {
  const flag = process.env.SAVINGS_ENABLED;
  const enabled = flag !== undefined ? flag === 'true' : process.env.NODE_ENV !== 'production';
  if (!enabled) {
    return res.status(503).json({ error: 'Savings vaults are not available yet', code: 'FEATURE_DISABLED' });
  }
  next();
});

/**
 * @swagger
 * /api/savings:
 *   post:
 *     summary: Create a new savings vault
 *     description: >
 *       When SAVINGS_ONCHAIN_ENABLED=true the funds are deposited into the savings-vault
 *       Soroban contract before the row is stored; contract_vault_id and tx_hash link the row
 *       to the on-chain vault. Only the asset configured as SAVINGS_ONCHAIN_ASSET (USDC) is accepted.
 *     tags: [Savings]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount, lock_period_days]
 *             properties:
 *               amount:
 *                 type: number
 *               asset:
 *                 type: string
 *                 default: XLM
 *               lock_period_days:
 *                 type: integer
 *                 enum: [7, 30, 90, 180, 365]
 *     responses:
 *       201:
 *         description: Savings vault created
 *       400:
 *         description: Invalid input, unsupported asset, or a contract rejection (e.g. INVALID_AMOUNT, LOCK_PERIOD_OUT_OF_RANGE, VAULT_LIMIT_REACHED)
 *       404:
 *         description: Wallet not found
 *       409:
 *         description: Insufficient balance or vault limit reached
 *       503:
 *         description: Savings unavailable (FEATURE_DISABLED, DEPOSITS_DISABLED, CONTRACT_NOT_INITIALIZED)
 */
router.post(
  '/',
  [
    body('amount').isFloat({ gt: 0 }).withMessage('Amount must be greater than 0'),
    body('asset').optional().isString().isLength({ max: 12 }),
    body('lock_period_days')
      .isInt({ min: 1 })
      .custom((val) => [7, 30, 90, 180, 365].includes(parseInt(val)))
      .withMessage('Invalid lock period'),
  ],
  validate,
  idempotency,
  requireStepUp,
  create
);

router.get('/', list);

/**
 * @swagger
 * /api/savings/{id}/withdraw-quote:
 *   get:
 *     summary: Get the exact early-withdrawal penalty for a vault before confirming withdrawal
 *     tags: [Savings]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Withdrawal quote
 *       404:
 *         description: Vault not found
 */
router.get(
  '/:id/withdraw-quote',
  [
    param('id').isUUID().withMessage('Invalid vault ID'),
  ],
  validate,
  getWithdrawQuote
);

/**
 * @swagger
 * /api/savings/{id}/withdraw:
 *   post:
 *     summary: Withdraw a savings vault
 *     description: >
 *       Withdraws the full vault. For on-chain vaults the savings-vault contract applies its
 *       early-withdrawal penalty and the returned penalty is the contract's Withdrawal event value.
 *     tags: [Savings]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Vault withdrawn (tx_hash present for on-chain vaults)
 *       400:
 *         description: Vault already withdrawn
 *       404:
 *         description: Vault not found
 *       409:
 *         description: Contract rejection (e.g. INSUFFICIENT_BALANCE, NO_BALANCE_TO_WITHDRAW)
 *       503:
 *         description: Contract paused or savings unavailable
 */
router.post(
  '/:id/withdraw',
  [
    param('id').isUUID().withMessage('Invalid vault ID'),
  ],
  validate,
  idempotency,
  requireStepUp,
  withdraw
);

module.exports = router;
