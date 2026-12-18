/**
 * Shared cursor-based pagination contract.
 *
 * Request:  ?limit=<1..100>&cursor=<opaque base64url token>
 * Response: { data, next_cursor, has_more }
 *
 * Legacy ?page= / ?offset= requests are still honoured for one release and
 * answered with a `Deprecation` header pointing at the cursor contract.
 */

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]+$/;

function encodeCursor(createdAt, id) {
  const timestamp = createdAt instanceof Date ? createdAt.toISOString() : String(createdAt);
  return Buffer.from(JSON.stringify({ created_at: timestamp, id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || !TOKEN_RE.test(cursor)) return null;
  try {
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) return null;
    const value = JSON.parse(decoded.toString('utf8'));
    if (
      !value ||
      typeof value !== 'object' ||
      typeof value.created_at !== 'string' ||
      !Number.isFinite(Date.parse(value.created_at)) ||
      typeof value.id !== 'string' ||
      !UUID_RE.test(value.id)
    ) return null;
    return { created_at: value.created_at, id: value.id };
  } catch (_) {
    return null;
  }
}

/**
 * Parse pagination inputs from an Express request.
 *
 * Returns { limit, cursor, legacy, invalid }.
 *  - `cursor` is the decoded { created_at, id } pair, or null.
 *  - `legacy` is true when the caller used ?page= or ?offset=.
 *  - `invalid` is true when a cursor was supplied but could not be decoded.
 */
function parsePagination(req) {
  const query = (req && req.query) || {};
  const rawLimit = parseInt(query.limit, 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(MAX_LIMIT, Math.max(1, rawLimit))
    : DEFAULT_LIMIT;

  const legacy = query.page != null || query.offset != null;
  const rawCursor = query.cursor;
  let cursor = null;
  let invalid = false;

  if (rawCursor != null && String(rawCursor).trim() !== '') {
    cursor = decodeCursor(String(rawCursor));
    if (!cursor) invalid = true;
  }

  return { limit, cursor, legacy, invalid };
}

/**
 * Build a keyset WHERE fragment for `(created_at, id) < (cursor)` ordering.
 *
 * `column` may be a bare column name or a table-qualified one (e.g. `t.created_at`).
 * Returns { clause, params } where `clause` is null when no cursor is present.
 */
function buildKeysetWhere(cursor, params, column = 'created_at', idColumn = 'id') {
  if (!cursor) return { clause: null, params };
  const next = [...params];
  const tsIdx = next.length + 1;
  next.push(cursor.created_at);
  const idIdx = next.length + 1;
  next.push(cursor.id);
  return {
    clause: `(${column}, ${idColumn}) < ($${tsIdx}::timestamptz, $${idIdx}::uuid)`,
    params: next,
  };
}

/**
 * Slice a `limit + 1` result set into the shared response envelope.
 *
 * `rows` must be ordered newest-first and carry `created_at` and `id`.
 */
function formatPage(rows, limit) {
  const list = Array.isArray(rows) ? rows : [];
  const hasMore = list.length > limit;
  const data = hasMore ? list.slice(0, limit) : list;
  const last = data[data.length - 1];
  const nextCursor = hasMore && last ? encodeCursor(last.created_at, last.id) : null;
  return { data, next_cursor: nextCursor, has_more: hasMore };
}

/**
 * Mark a response as serving the deprecated page/offset contract.
 */
function markLegacyPagination(res) {
  if (res && typeof res.set === 'function') {
    res.set('Deprecation', 'true');
    res.set('Link', '</docs/api#pagination>; rel="deprecation"');
  }
}

module.exports = {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  encodeCursor,
  decodeCursor,
  parsePagination,
  buildKeysetWhere,
  formatPage,
  markLegacyPagination,
};
