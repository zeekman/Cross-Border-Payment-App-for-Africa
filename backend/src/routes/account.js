const router = require('express').Router();
const { body, validationResult } = require('express-validator');
const authMiddleware = require('../middleware/auth');
const { requireStepUp } = require('../middleware/requireStepUp');
const { dsarLimiter } = require('../middleware/rateLimiter');
const { exportMyData, deleteMyAccount } = require('../controllers/authController');

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  next();
};

// BE-232: data-subject requests. Each one needs a fresh step-up token (PIN or
// biometric) and is limited to 3 per user per hour.

/**
 * @openapi
 * /api/account/export:
 *   post:
 *     summary: Download a machine-readable copy of your personal data
 *     description: Requires a step-up token (X-Step-Up-Token). Returns JSON with your profile, every table row linked to your account, and your transactions. Credentials and key material are excluded.
 *     tags: [Account]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: JSON export delivered as an attachment }
 *       403: { description: Step-up required (STEP_UP_REQUIRED) }
 *       429: { description: Too many data requests }
 */
router.post('/export', authMiddleware, dsarLimiter, requireStepUp, exportMyData);

/**
 * @openapi
 * /api/account/delete:
 *   post:
 *     summary: Delete your account (erasure)
 *     description: Requires your password and a step-up token. Refused (WALLETS_NOT_CLOSED) while any wallet is still linked; close them with the merge flow first. Personal data is pseudonymized; transaction records are retained for AML.
 *     tags: [Account]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [password]
 *             properties:
 *               password: { type: string }
 *     responses:
 *       200: { description: Account deleted }
 *       403: { description: Invalid password or step-up required }
 *       404: { description: Account not found }
 *       409: { description: Wallets still linked (WALLETS_NOT_CLOSED) }
 *       429: { description: Too many data requests }
 */
router.post(
  '/delete',
  authMiddleware,
  dsarLimiter,
  requireStepUp,
  [body('password').notEmpty().withMessage('Password is required')],
  validate,
  deleteMyAccount
);

module.exports = router;
