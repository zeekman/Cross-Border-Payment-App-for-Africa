const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { verifyIncomingPayment } = require('../services/stellar');
const paymentRequestValidators = require('../validators/paymentRequestValidators');

async function create(req, res, next) {
  try {
    const { amount, asset = 'XLM', memo, expires_in_hours } = req.body;
    const userId = req.user.userId;

    // Cap open (unpaid, uncancelled, unexpired) requests per user (BE-223).
    const openResult = await db.query(
      `SELECT COUNT(*)::int AS count FROM payment_requests
       WHERE requester_id = $1 AND claimed IS NOT TRUE
         AND status IS DISTINCT FROM 'cancelled' AND expires_at > NOW()`,
      [userId]
    );
    if (openResult.rows[0].count >= paymentRequestValidators.MAX_OPEN_REQUESTS_PER_USER) {
      return res.status(429).json({
        error: 'Too many open payment requests. Cancel or wait for existing requests to expire.',
      });
    }

    // Get requester's wallet
    const walletResult = await db.query(
      'SELECT public_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1',
      [userId]
    );
    if (!walletResult.rows[0]) {
      return res.status(404).json({ error: 'Wallet not found' });
    }
    const requesterWallet = walletResult.rows[0].public_key;

    // Expiry defaults to 7 days; expires_in_hours (validated 1–720) overrides it.
    const expiryHours = expires_in_hours !== undefined ? Number(expires_in_hours) : 7 * 24;
    const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000);
    const requestId = uuidv4();

    await db.query(
      `INSERT INTO payment_requests (id, requester_id, requester_wallet, amount, asset, memo, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [requestId, userId, requesterWallet, amount, asset, memo || null, expiresAt]
    );

    const domain = process.env.FRONTEND_URL || 'http://localhost:3000';
    // Only the request ID is embedded in the link. The canonical requester
    // wallet, amount, asset and memo are always loaded server-side from the
    // stored request, so tampering with URL params cannot redirect funds.
    const paymentLink = `${domain}/send?request=${requestId}`;

    res.json({
      id: requestId,
      amount,
      asset,
      memo,
      expiresAt,
      paymentLink
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Public display name: first name + last initial, never the full legal name
 * or email (BE-224).
 */
function toDisplayName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AfriPay user';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
}

async function getById(req, res, next) {
  try {
    const { id } = req.params;

    const result = await db.query(
      `SELECT pr.id, pr.requester_wallet, pr.amount, pr.asset, pr.memo, pr.expires_at,
              pr.claimed, pr.claimed_tx_hash, pr.status,
              u.full_name, u.avatar_url, u.kyc_status, u.created_at AS member_since,
              COALESCE(u.show_profile_on_requests, TRUE) AS show_profile
       FROM payment_requests pr
       LEFT JOIN users u ON u.id = pr.requester_id
       WHERE pr.id = $1`,
      [id]
    );

    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ error: 'Payment request not found' });
    }
    const unavailable = row.status === 'cancelled' || new Date(row.expires_at) <= new Date();
    if (unavailable) {
      // BE-224: signed-out viewers get the same 404 for unknown, expired and
      // cancelled requests (no enumeration); authenticated payers keep 410.
      if (!req.user) return res.status(404).json({ error: 'Payment request not found' });
      return res.status(410).json({
        error: row.status === 'cancelled' ? 'Payment request was cancelled' : 'Payment request has expired',
      });
    }

    const { full_name, avatar_url, kyc_status, member_since, show_profile, ...request } = row;
    request.requester = {
      display_name: show_profile ? toDisplayName(full_name) : 'AfriPay user',
      avatar_url: show_profile ? avatar_url || null : null,
      kyc_verified: kyc_status === 'verified',
      member_since: member_since ? new Date(member_since).toISOString().slice(0, 7) : null,
    };

    res.json(request);
  } catch (err) {
    next(err);
  }
}

async function markClaimed(req, res, next) {
  try {
    const { id } = req.params;
    const { txHash } = req.body;
    const userId = req.user.userId;

    const result = await db.query(
      `SELECT requester_id, requester_wallet, amount, asset, claimed, expires_at, status
       FROM payment_requests WHERE id = $1`,
      [id]
    );

    if (!result.rows[0]) {
      return res.status(404).json({ error: 'Payment request not found' });
    }
    if (new Date(result.rows[0].expires_at) <= new Date()) {
      return res.status(410).json({ error: 'Payment request has expired' });
    }

    const paymentRequest = result.rows[0];

    if (paymentRequest.requester_id !== userId) {
      return res.status(403).json({ error: 'Only the intended recipient can claim this payment request' });
    }

    if (paymentRequest.status === 'cancelled') {
      return res.status(410).json({ error: 'Payment request was cancelled' });
    }

    if (paymentRequest.claimed) {
      return res.status(409).json({ error: 'Payment request already claimed' });
    }

    const verification = await verifyIncomingPayment({
      txHash,
      destination: paymentRequest.requester_wallet,
      asset: paymentRequest.asset,
      minAmount: paymentRequest.amount,
    });

    if (!verification.verified) {
      return res.status(422).json({ error: verification.reason || 'Unable to verify transaction' });
    }

    await db.query(
      `UPDATE payment_requests SET claimed = true, claimed_tx_hash = $1 WHERE id = $2`,
      [txHash, id]
    );

    res.json({ message: 'Payment request marked as claimed' });
  } catch (err) {
    next(err);
  }
}

const STATUS_SQL = `CASE
  WHEN claimed THEN 'paid'
  WHEN status = 'cancelled' THEN 'cancelled'
  WHEN expires_at <= NOW() THEN 'expired'
  ELSE 'pending' END`;

async function listMine(req, res, next) {
  try {
    const { status } = req.query;
    if (status && !['pending', 'paid', 'expired', 'cancelled'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status filter' });
    }
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
    const params = [req.user.userId];
    let where = 'requester_id = $1';
    if (status) {
      params.push(status);
      where += ` AND (${STATUS_SQL}) = $2`;
    }
    const total = await db.query(`SELECT COUNT(*)::int AS count FROM payment_requests WHERE ${where}`, params);
    const rows = await db.query(
      `SELECT id, amount, asset, memo, expires_at, created_at, claimed_tx_hash, (${STATUS_SQL}) AS status
       FROM payment_requests WHERE ${where}
       ORDER BY created_at DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      params
    );
    res.json({ requests: rows.rows, page, limit, total: total.rows[0].count });
  } catch (err) {
    next(err);
  }
}

async function cancel(req, res, next) {
  try {
    const result = await db.query(
      'SELECT requester_id, claimed, status FROM payment_requests WHERE id = $1',
      [req.params.id]
    );
    const row = result.rows[0];
    if (!row || row.requester_id !== req.user.userId) {
      return res.status(404).json({ error: 'Payment request not found' });
    }
    if (row.claimed) {
      return res.status(409).json({ error: 'Payment request already paid' });
    }
    await db.query("UPDATE payment_requests SET status = 'cancelled' WHERE id = $1", [req.params.id]);
    res.json({ message: 'Payment request cancelled' });
  } catch (err) {
    next(err);
  }
}

module.exports = { create, getById, markClaimed, listMine, cancel, toDisplayName };
