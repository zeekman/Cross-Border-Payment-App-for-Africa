const router = require("express").Router();
const { body, query, validationResult } = require("express-validator");
const rateLimit = require("express-rate-limit");
const StellarSdk = require("@stellar/stellar-sdk");
const authMiddleware = require("../middleware/auth");
const { requireStepUp } = require("../middleware/requireStepUp");
const { readLimiter, paymentLimiter } = require("../middleware/rateLimiter");
const idempotency = require("../middleware/idempotency");
const paymentSendValidators = require("../validators/paymentSendValidators");
const paymentBatchValidators = require("../validators/paymentBatchValidators");
const historyQueryValidators = require("../validators/historyQueryValidators");
const {
  send,
  sendBatch,
  previewBatch,
  history,
  exportCSV,
  estimateFee,
  estimateFees,
  getFeeStats,
  getFeeRate,
  findPath,
  sendPath,
  findReceivePathHandler,
  sendStrictReceivePath,
  getPaymentById,
  cancelPendingEscrow,
  getReceipt,
} = require("../controllers/paymentController");
const { buildTransaction, submitSigned } = require("../controllers/ledgerController");
const { resolveFederationAddress } = require("../services/stellar");
const { isMemoRequired } = require("../services/memoRequired");
const logger = require("../utils/logger");
const { ALLOWED_HISTORY_ASSETS } = require("../utils/historyQuery");

const VALID_ASSETS = ["XLM", "USDC", "NGN", "GHS", "KES"];

// Stellar minimum: 1 stroop = 0.0000001 XLM
const STELLAR_MIN = 0.0000001;
// Configurable max per transaction (env var, default 100 000)
const MAX_TX = parseFloat(process.env.MAX_TRANSACTION_AMOUNT || "100000");

function amountLimits(field = "amount") {
  return body(field)
    .isFloat({ gt: 0 }).withMessage("Amount must be greater than 0")
    .custom((v) => {
      const n = parseFloat(v);
      if (n < STELLAR_MIN) throw new Error(`Amount must be at least ${STELLAR_MIN} (1 stroop)`);
      if (n > MAX_TX) throw new Error(`Amount exceeds the maximum allowed per transaction (${MAX_TX})`);
      return true;
    });
}

const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  next();
};

router.use(authMiddleware);
router.use(readLimiter);

const estimateFeesLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: (req) => req.user?.userId || req.ip,
  message: { error: "Too many fee estimation requests. Limit: 60 per minute." },
  standardHeaders: true,
  legacyHeaders: false,
});

router.get("/estimate-fee", estimateFee);
router.get("/estimate-fees", estimateFeesLimiter, estimateFees);
router.get("/fee-stats", getFeeStats);
router.get("/fee-rate", getFeeRate);

/**
 * @openapi
 * /api/payments/send:
 *   post:
 *     summary: Send a payment
 *     description: >
 *       Request schema is generated from the same express-validator chains
 *       enforced at runtime (see validators/paymentSendValidators.js), so
 *       these docs cannot drift from actual validation behavior.
 *     tags: [Payments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         schema:
 *           type: string
 *         description: Prevents duplicate payments on client retry.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PaymentSendRequest'
 *     responses:
 *       200:
 *         description: Payment submitted
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post("/send", paymentLimiter, paymentSendValidators, validate, idempotency, requireStepUp, send);

/**
 * POST /api/payments/batch
 * @protected @idempotent
 */
const batchPreviewLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: (req) => req.user?.userId || req.ip,
  message: { error: "Too many batch preview requests. Limit: 20 per minute." },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * POST /api/payments/batch/preview
 * Dry-run preview of a batch payout. Makes no state changes.
 * @protected
 */
router.post("/batch/preview", batchPreviewLimiter, paymentBatchValidators, validate, previewBatch);

/**
 * POST /api/payments/batch
 * Accepts an optional `preview_id` (from /batch/preview). If the preview
 * conditions have drifted significantly (e.g. fee changed beyond the allowed
 * threshold), the batch is rejected with 409.
 * @protected @idempotent
 */
router.post("/batch", paymentBatchValidators, validate, idempotency, requireStepUp, sendBatch);

// Federation address resolution
router.get(
  "/resolve-federation",
  [query("address").notEmpty().withMessage("Address is required")],
  validate,
  async (req, res, next) => {
    try {
      const publicKey = await resolveFederationAddress(req.query.address);
      res.json({ public_key: publicKey });
    } catch (err) {
      if (err.code && [400, 404, 502].includes(err.status)) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      next(err);
    }
  },
);

// Memo requirement check
router.get(
  "/memo-required",
  [query("address").notEmpty().withMessage("Address is required")],
  validate,
  async (req, res) => {
    try {
      const required = await isMemoRequired(req.query.address);
      res.json({ memo_required: required, checked: true });
    } catch (err) {
      // Fail open for UX, but tell the client the check did not run.
      // Never leak upstream/DB error text to the client.
      logger.warn('memo-required check failed', { error: err.message });
      res.json({ memo_required: false, checked: false });
    }
  },
);

/**
 * @swagger
 * /api/payments/history:
 *   get:
 *     summary: Get transaction history
 *     tags: [Payments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: direction
 *         schema:
 *           type: string
 *           enum: [sent, received, all]
 *           default: all
 *         description: Filter by transaction direction.
 *       - in: query
 *         name: from
 *         schema:
 *           type: string
 *           format: date
 *         description: Start date (ISO 8601)
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *           format: date
 *         description: End date (ISO 8601)
 *       - in: query
 *         name: asset
 *         schema:
 *           type: string
 *           enum: [XLM, USDC, NGN, GHS, KES]
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *         description: Comma-separated status filter (pending, confirming, completed, failed, pending_claim, cancelled). Unknown values return 400.
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 20
 *       - in: query
 *         name: cursor
 *         schema:
 *           type: string
 *         description: Opaque cursor returned by the previous page
 *       - in: query
 *         name: wallet_id
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Wallet to query; must belong to the authenticated user
 *     responses:
 *       200:
 *         description: List of transactions
 *       400:
 *         description: Invalid query parameters
 */
router.get(
  "/history",
  [
    query('page').optional().isInt({ min: 1 }).withMessage('page must be a positive integer'),
    query("limit").optional().isInt({ min: 1, max: 100 }).withMessage("limit must be between 1 and 100"),
    query("from").optional({ values: "falsy" }).trim().isISO8601().withMessage("from must be a valid ISO 8601 date"),
    query("to").optional({ values: "falsy" }).trim().isISO8601().withMessage("to must be a valid ISO 8601 date"),
    query("asset")
      .optional({ values: "falsy" })
      .trim()
      .isIn(ALLOWED_HISTORY_ASSETS)
      .withMessage(`asset must be one of: ${ALLOWED_HISTORY_ASSETS.join(", ")}`),
    query("wallet_id").optional().isUUID().withMessage("wallet_id must be a valid UUID"),
    query("direction")
      .optional({ values: "falsy" })
      .isIn(["sent", "received", "all"])
      .withMessage("direction must be sent, received, or all"),
  ],
  validate,
  history,
);

router.get("/export", exportCSV);

router.post(
  "/find-path",
  [
    body("source_asset").isIn(VALID_ASSETS).withMessage("Invalid source asset"),
    amountLimits("source_amount"),
    body("destination_asset").isIn(VALID_ASSETS).withMessage("Invalid destination asset"),
    body("recipient_address")
      .notEmpty()
      .custom((value) => {
        if (!StellarSdk.StrKey.isValidEd25519PublicKey(value) && !StellarSdk.StrKey.isValidMed25519PublicKey(value)) throw new Error("Invalid Stellar wallet address");
        return true;
      }),
  ],
  validate,
  findPath,
);

/**
 * POST /api/payments/send-path
 * @protected @idempotent
 * Idempotency-Key header preven
 * Idempotency-Key header prevents duplicate path payments on client retry
 * (e.g. network timeout causing the client to resend the same request).
 * Closes #493
 */
router.post(
  "/send-path",
  [
    body("recipient_address")
      .notEmpty()
      .custom((value) => {
        if (!StellarSdk.StrKey.isValidEd25519PublicKey(value) && !StellarSdk.StrKey.isValidMed25519PublicKey(value)) throw new Error("Invalid Stellar wallet address");
        return true;
      }),
    body("source_asset").isIn(VALID_ASSETS).withMessage("Invalid source asset"),
    amountLimits("source_amount"),
    body("destination_asset").isIn(VALID_ASSETS).withMessage("Invalid destination asset"),
    body("destination_min_amount").isFloat({ gt: 0 }).withMessage("destination_min_amount must be greater than 0"),
    body("path").optional().isArray(),
  ],
  validate,
  idempotency,
  requireStepUp,
  sendPath,
);

router.post(
  "/find-receive-path",
  [
    body("source_asset").isIn(VALID_ASSETS).withMessage("Invalid source asset"),
    body("destination_asset").isIn(VALID_ASSETS).withMessage("Invalid destination asset"),
    body("destination_amount").isFloat({ gt: 0 }).withMessage("destination_amount must be greater than 0"),
    body("recipient_address")
      .notEmpty()
      .custom((value) => {
        if (!StellarSdk.StrKey.isValidEd25519PublicKey(value) && !StellarSdk.StrKey.isValidMed25519PublicKey(value)) throw new Error("Invalid Stellar wallet address");
        return true;
      }),
  ],
  validate,
  findReceivePathHandler,
);

/**
 * POST /api/payments/send-strict-receive
 * @protected @idempotent
 */
router.post(
  "/send-strict-receive",
  [
    body("recipient_address")
      .notEmpty()
      .custom((value) => {
        if (!StellarSdk.StrKey.isValidEd25519PublicKey(value) && !StellarSdk.StrKey.isValidMed25519PublicKey(value)) throw new Error("Invalid Stellar wallet address");
        return true;
      }),
    body("source_asset").isIn(VALID_ASSETS).withMessage("Invalid source asset"),
    body("source_max_amount").isFloat({ gt: 0 }).withMessage("source_max_amount must be greater than 0"),
    body("destination_asset").isIn(VALID_ASSETS).withMessage("Invalid destination asset"),
    body("destination_amount").isFloat({ gt: 0 }).withMessage("destination_amount must be greater than 0"),
    body("path").optional().isArray(),
  ],
  validate,
  idempotency,
  requireStepUp,
  sendStrictReceivePath,
);

router.post(
  "/build-transaction",
  [
    body("recipient_address")
      .notEmpty()
      .custom((v) => {
        if (!StellarSdk.StrKey.isValidEd25519PublicKey(v) && !StellarSdk.StrKey.isValidMed25519PublicKey(v)) throw new Error("Invalid Stellar address");
        return true;
      }),
    body("amount").isFloat({ gt: 0 }).withMessage("Amount must be greater than 0"),
    body("asset").optional().isIn(["XLM", "USDC", "NGN", "GHS", "KES"]),
  ],
  validate,
  buildTransaction,
);

router.post(
  "/submit-signed",
  [body("xdr").notEmpty().withMessage("Signed XDR is required")],
  validate,
  idempotency,
  requireStepUp,
  submitSigned,
);

// User-specific analytics (accessible to all authenticated users)
const { summary: userAnalyticsSummary } = require("../controllers/analyticsController");
router.get("/analytics", userAnalyticsSummary);

/**
 * POST /api/payments/:id/cancel
 * Cancel a pending escrow payment and refund the sender on-chain.
 * The 48-hour lock must have elapsed before cancellation is allowed.
 */
router.post(
  "/:id/cancel",
  [
    require("express-validator").param("id").isUUID().withMessage("id must be a valid UUID"),
    validate,
    requireStepUp,
  ],
  cancelPendingEscrow,
);

/**
 * GET /api/payments/:id/receipt?format=pdf|png|json  (BE-226)
 * Shareable single-transaction receipt; sender or recipient only.
 */
router.get("/:id/receipt", [
  require("express-validator").param("id").isUUID().withMessage("id must be a valid UUID"),
  query("format").optional().isIn(["pdf", "png", "json"]).withMessage("format must be pdf, png or json"),
  query("fiat").optional().isIn(["USD", "NGN", "GHS", "KES"]),
  validate,
], getReceipt);

/**
 * GET /api/payments/:id
 * Returns a single payment with fee_breakdown.
 * Must be after all named GET routes.
 */
router.get("/:id", [
  require("express-validator").param("id").isUUID().withMessage("id must be a valid UUID"),
  validate,
], getPaymentById);

/* … truncated 3719 chars — edit only what you need near the top … */
