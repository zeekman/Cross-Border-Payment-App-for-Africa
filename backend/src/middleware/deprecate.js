'use strict';

/**
 * Reusable API deprecation middleware.
 *
 * Sets RFC 8594 deprecation headers on every response passing through it:
 *   - `Deprecation: true`
 *   - `Sunset: <HTTP-date>` (RFC 8594 / RFC 7231 IMF-fixdate format)
 *   - `Link: <successor>; rel="successor-version"`
 *
 * Usage:
 *   router.use('/legacy', deprecate({
 *     sunset: '2026-01-01T00:00:00Z',
 *     successor: '/api/v1/legacy',
 *   }));
 *
 * @param {object} options
 * @param {string|Date|number} options.sunset - When the deprecated route will be removed.
 *   Accepts an ISO 8601 string, a Date instance, or a millisecond timestamp.
 * @param {string} options.successor - URL (path or absolute) of the replacement endpoint.
 * @returns {import('express').RequestHandler}
 */
function deprecate({ sunset, successor } = {}) {
  if (sunset === undefined || sunset === null || sunset === '') {
    throw new Error('deprecate(): "sunset" is required');
  }

  if (typeof successor !== 'string' || successor.trim() === '') {
    throw new Error('deprecate(): "successor" is required and must be a non-empty string');
  }

  const sunsetDate = sunset instanceof Date ? sunset : new Date(sunset);

  if (Number.isNaN(sunsetDate.getTime())) {
    throw new Error(`deprecate(): invalid "sunset" date: ${String(sunset)}`);
  }

  // Validate the successor URL. Relative paths (e.g. "/api/v1/foo") are allowed,
  // as are absolute URLs; anything else is rejected.
  const trimmedSuccessor = successor.trim();
  const isRelativePath = trimmedSuccessor.startsWith('/');
  if (!isRelativePath) {
    try {
      // eslint-disable-next-line no-new
      new URL(trimmedSuccessor);
    } catch (_err) {
      throw new Error(
        `deprecate(): invalid "successor" URL: ${trimmedSuccessor} (must be an absolute URL or a path starting with "/")`
      );
    }
  }

  const sunsetHeader = sunsetDate.toUTCString();
  const linkHeader = `<${trimmedSuccessor}>; rel="successor-version"`;

  return function deprecateMiddleware(req, res, next) {
    res.setHeader('Deprecation', 'true');
    res.setHeader('Sunset', sunsetHeader);
    res.setHeader('Link', linkHeader);
    next();
  };
}

module.exports = deprecate;
module.exports.deprecate = deprecate;