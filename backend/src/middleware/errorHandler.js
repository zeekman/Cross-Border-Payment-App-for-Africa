const logger = require('../utils/logger');
const { CODES, codeForStatus } = require('../errors/codes');

/**
 * Build the standard error body:
 *   { error: { code, message, details?, request_id }, error_legacy: string }
 * The top-level `error` string is kept for one release for backward
 * compatibility (issue #1670).
 */
function errorBody({ code, message, details, requestId }) {
  const body = {
    error: { code, message, request_id: requestId },
    error_legacy: message,
  };
  if (details !== undefined) body.error.details = details;
  return body;
}

/**
 * BE-174: final Express error handler.
 *
 * Never leaks internal error details (SQL, Horizon URLs, decryption failures)
 * for 5xx responses — those return a generic message plus the request id, and
 * the full error is logged. Only intentional 4xx errors expose their message.
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err.status || err.statusCode || 500;
  const requestId = req.requestId || req.id;
  (req.logger || logger).error(err.message, { stack: err.stack, status });
  const code = err.code && CODES[err.code] ? err.code : codeForStatus(status);
  if (status >= 500) {
    return res.status(status).json(errorBody({
      code,
      message: 'Internal server error',
      requestId,
    }));
  }
  res.status(status).json(errorBody({
    code,
    message: err.message || 'Request failed',
    details: err.details,
    requestId,
  }));
}

errorHandler.errorBody = errorBody;

module.exports = errorHandler;
