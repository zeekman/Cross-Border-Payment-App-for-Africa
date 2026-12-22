/**
 * Central error-code catalogue shared by the backend and the frontend.
 *
 * Every API error response carries `error.code` from this catalogue, plus a
 * matching frontend translation key (`errors.<CODE>` in the `en` locale).
 */
const CODES = {
  VALIDATION_ERROR: { status: 400, description: 'Request payload failed validation' },
  BAD_REQUEST: { status: 400, description: 'Malformed or invalid request' },
  UNAUTHORIZED: { status: 401, description: 'Authentication is required' },
  TOKEN_EXPIRED: { status: 401, description: 'Access token has expired' },
  TOKEN_SCOPE_INVALID: { status: 401, description: 'Token is not valid for this endpoint' },
  FORBIDDEN: { status: 403, description: 'Caller is not allowed to perform this action' },
  CSRF_INVALID: { status: 403, description: 'CSRF token missing or invalid' },
  NOT_FOUND: { status: 404, description: 'The requested resource does not exist' },
  CONFLICT: { status: 409, description: 'The request conflicts with the current state' },
  IDEMPOTENCY_CONFLICT: { status: 409, description: 'Idempotency-Key reused with a different request body' },
  RATE_LIMITED: { status: 429, description: 'Too many requests' },
  GEO_RESTRICTED: { status: 451, description: 'Service unavailable in your jurisdiction' },
  INTERNAL_ERROR: { status: 500, description: 'Unexpected server error' },
  BAD_GATEWAY: { status: 502, description: 'Upstream dependency returned an invalid response' },
  SERVICE_UNAVAILABLE: { status: 503, description: 'Service temporarily unavailable' },
};

/** Map an HTTP status to the closest catalogue code. */
function codeForStatus(status) {
  switch (status) {
    case 400: return 'VALIDATION_ERROR';
    case 401: return 'UNAUTHORIZED';
    case 403: return 'FORBIDDEN';
    case 404: return 'NOT_FOUND';
    case 409: return 'CONFLICT';
    case 429: return 'RATE_LIMITED';
    case 451: return 'GEO_RESTRICTED';
    case 502: return 'BAD_GATEWAY';
    case 503: return 'SERVICE_UNAVAILABLE';
    default: return status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST';
  }
}

/** Frontend translation key for a code (e.g. `errors.NOT_FOUND`). */
function translationKey(code) {
  return `errors.${code}`;
}

/** Serialisable catalogue for GET /api/meta/error-codes. */
function toJSON() {
  return Object.entries(CODES).map(([code, meta]) => ({
    code,
    status: meta.status,
    description: meta.description,
    translation_key: translationKey(code),
  }));
}

module.exports = { CODES, codeForStatus, translationKey, toJSON };
