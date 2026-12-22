const { body } = require('express-validator');
const { openApiSchemaFromSpec } = require('../utils/openApiSchemaFromValidator');

// Must match the asset list accepted by POST /payments/send.
const SUPPORTED_ASSETS = ['XLM', 'USDC', 'NGN', 'GHS', 'KES'];
const MAX_REQUEST_AMOUNT = parseFloat(process.env.MAX_REQUEST_AMOUNT || '1000000');
// Stellar text memos are limited to 28 bytes; longer memos fail at submission.
const MEMO_MAX_BYTES = 28;
const EXPIRES_MIN_HOURS = 1;
const EXPIRES_MAX_HOURS = 720;
// Decimal string with at most 7 places (Stellar precision). Rejects exponent
// form, signs, and non-numeric strings like "10abc".
const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/;

/**
 * Declarative field spec for POST /payment-requests. Used for the OpenAPI
 * request schema (PaymentRequestCreateRequest, wired into app.js). The
 * runtime checks below must stay in line with it.
 */
const paymentRequestFieldSpec = [
  {
    name: 'amount',
    type: 'string',
    required: true,
    description: `Amount as a decimal string with at most 7 decimal places. Must be greater than 0 and at most ${MAX_REQUEST_AMOUNT}.`,
  },
  {
    name: 'asset',
    type: 'string',
    required: false,
    enum: SUPPORTED_ASSETS,
    description: 'Asset code to request. Defaults to XLM when omitted.',
  },
  {
    name: 'memo',
    type: 'string',
    required: false,
    description: `Optional text memo, at most ${MEMO_MAX_BYTES} UTF-8 bytes.`,
  },
  {
    name: 'expires_in_hours',
    type: 'integer',
    required: false,
    description: `Hours until the request expires, between ${EXPIRES_MIN_HOURS} and ${EXPIRES_MAX_HOURS}. Defaults to 168 (7 days).`,
  },
];

const paymentRequestValidators = [
  body('amount')
    .custom((value) => {
      const str = typeof value === 'number' ? String(value) : value;
      if (typeof str !== 'string' || !AMOUNT_PATTERN.test(str)) {
        throw new Error('Amount must be a decimal with at most 7 decimal places');
      }
      const amount = Number(str);
      if (!(amount > 0)) {
        throw new Error('Amount must be greater than 0');
      }
      if (amount > MAX_REQUEST_AMOUNT) {
        throw new Error(`Amount exceeds maximum request amount of ${MAX_REQUEST_AMOUNT}`);
      }
      return true;
    }),
  body('asset')
    .optional()
    .isIn(SUPPORTED_ASSETS)
    .withMessage(`asset must be one of: ${SUPPORTED_ASSETS.join(', ')}`),
  body('memo')
    .optional({ values: 'null' })
    .custom((value) => {
      if (typeof value !== 'string') {
        throw new Error('memo must be a string');
      }
      if (Buffer.byteLength(value, 'utf8') > MEMO_MAX_BYTES) {
        throw new Error(`memo must be at most ${MEMO_MAX_BYTES} bytes`);
      }
      return true;
    }),
  body('expires_in_hours')
    .optional()
    .isInt({ min: EXPIRES_MIN_HOURS, max: EXPIRES_MAX_HOURS })
    .withMessage(`expires_in_hours must be an integer between ${EXPIRES_MIN_HOURS} and ${EXPIRES_MAX_HOURS}`),
];

paymentRequestValidators.openApiSchema = openApiSchemaFromSpec(paymentRequestFieldSpec, {
  title: 'PaymentRequestCreateRequest',
});
paymentRequestValidators.fieldSpec = paymentRequestFieldSpec;
paymentRequestValidators.MAX_OPEN_REQUESTS_PER_USER = 100;

module.exports = paymentRequestValidators;
