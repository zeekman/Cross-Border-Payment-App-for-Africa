/**
 * Resolve Express's `trust proxy` setting from TRUSTED_PROXIES.
 *
 * TRUSTED_PROXIES accepts either a hop count (e.g. "1" behind a single load
 * balancer) or a comma-separated list of proxy IPs/CIDRs. Unset means no proxy
 * is trusted, so req.ip is always the socket address. "true" (trust every hop)
 * re-enables X-Forwarded-For spoofing and is rejected in production.
 *
 * The legacy TRUST_PROXY variable is no longer honoured.
 */
function resolveTrustProxy(env = process.env, logger = console) {
  if (env.TRUST_PROXY !== undefined) {
    logger.error(
      'TRUST_PROXY is deprecated and ignored; use TRUSTED_PROXIES (hop count or comma-separated IPs/CIDRs)'
    );
  }

  const raw = (env.TRUSTED_PROXIES || '').trim();
  let setting = false;

  if (/^\d+$/.test(raw)) {
    setting = parseInt(raw, 10);
  } else if (raw === 'true') {
    if (env.NODE_ENV === 'production') {
      throw new Error('TRUSTED_PROXIES=true trusts every hop and is not allowed in production');
    }
    setting = true;
  } else if (raw) {
    const list = raw
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    setting = list.length ? list : false;
  }

  logger.info(`trust proxy set to ${JSON.stringify(setting)}`);
  return setting;
}

/**
 * Resolve the real client IP for a request given a trust-proxy setting.
 *
 * Mirrors Express's `req.ip` semantics but is usable in isolation (and in
 * tests) without a full Express app. The returned object also records the
 * source of the resolved IP so compliance reports can distinguish a direct
 * socket address from a forwarded one.
 *
 * @param {object} req - Express-like request ({ socket, connection, headers, ip }).
 * @param {number|boolean|string[]|false} trustProxy - Value from resolveTrustProxy.
 * @returns {{ ip: string|null, source: 'socket'|'x-forwarded-for'|'req.ip' }}
 */
function resolveClientIp(req, trustProxy) {
  const socketIp =
    (req.socket && req.socket.remoteAddress) ||
    (req.connection && req.connection.remoteAddress) ||
    null;

  const forwardedHeader = req.headers && req.headers['x-forwarded-for'];
  const forwarded = forwardedHeader
    ? String(forwardedHeader)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    : [];

  // No proxy trusted: the socket address is authoritative.
  if (trustProxy === false || trustProxy === 0 || trustProxy === undefined || trustProxy === null) {
    return { ip: socketIp, source: 'socket' };
  }

  // Trust every hop: left-most X-Forwarded-For entry is the client.
  if (trustProxy === true) {
    if (forwarded.length) {
      return { ip: forwarded[0], source: 'x-forwarded-for' };
    }
    return { ip: socketIp, source: 'socket' };
  }

  // Hop count: walk from the right, skipping the trusted proxies.
  if (typeof trustProxy === 'number') {
    if (forwarded.length) {
      const index = Math.max(0, forwarded.length - trustProxy);
      return { ip: forwarded[index], source: 'x-forwarded-for' };
    }
    return { ip: socketIp, source: 'socket' };
  }

  // List of trusted proxy IPs/CIDRs: fall back to Express's own resolution.
  if (Array.isArray(trustProxy)) {
    if (req.ip) {
      return { ip: req.ip, source: 'req.ip' };
    }
    return { ip: socketIp, source: 'socket' };
  }

  return { ip: socketIp, source: 'socket' };
}

module.exports = { resolveTrustProxy, resolveClientIp };