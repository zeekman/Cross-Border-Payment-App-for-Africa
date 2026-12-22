'use strict';

const db = require('../db');

const MAX_REFERRAL_CHAIN_DEPTH = 20;

// Risk score thresholds mapping a numeric score to a decision.
const REVIEW_SCORE_THRESHOLD = 30;
const BLOCK_SCORE_THRESHOLD = 70;

// Weights for borderline shared signals.
const SIGNAL_WEIGHTS = {
  shared_device_fingerprint: 40,
  shared_ip_subnet: 20,
  shared_funding_source: 45,
};

/**
 * Normalises an IPv4 address to its /24 subnet (or an IPv6 address to its
 * /64 prefix) so that addresses from the same network can be compared.
 *
 * @param {string|null|undefined} ip
 * @returns {string|null}
 */
function normalizeIpSubnet(ip) {
  if (!ip || typeof ip !== 'string') return null;
  const trimmed = ip.trim();
  if (!trimmed) return null;

  if (trimmed.includes(':')) {
    // IPv6: keep the first four hextets (/64).
    const parts = trimmed.split(':');
    return parts.slice(0, 4).join(':').toLowerCase();
  }

  const parts = trimmed.split('.');
  if (parts.length !== 4) return null;
  return parts.slice(0, 3).join('.');
}

/**
 * Collects shared-signal evidence between the referrer and the referee.
 *
 * @param {string} referrerId
 * @param {string} refereeUserId
 * @returns {Promise<{signals: string[], score: number}>}
 */
async function collectSharedSignals(referrerId, refereeUserId) {
  const signals = [];
  let score = 0;

  // Device fingerprint(s) recorded for either account.
  try {
    const { rows } = await db.query(
      `SELECT DISTINCT device_fingerprint
         FROM user_devices
        WHERE user_id = ANY($1::uuid[])
          AND device_fingerprint IS NOT NULL`,
      [[referrerId, refereeUserId]],
    );
    const byFingerprint = new Map();
    for (const row of rows) {
      const fp = row.device_fingerprint;
      if (!fp) continue;
      const owners = byFingerprint.get(fp) || new Set();
      owners.add(row.user_id);
      byFingerprint.set(fp, owners);
    }
    // If a fingerprint appears for both accounts, it is shared.
    const sharedFingerprint = rows.some((row) => {
      const owners = byFingerprint.get(row.device_fingerprint);
      return owners && owners.size > 1;
    });
    if (sharedFingerprint) {
      signals.push('shared_device_fingerprint');
      score += SIGNAL_WEIGHTS.shared_device_fingerprint;
    }
  } catch (err) {
    // Table may not exist in some deployments; ignore signal collection errors.
  }

  // IP subnet comparison from recent login/activity records.
  try {
    const { rows } = await db.query(
      `SELECT user_id, ip_address
         FROM user_login_events
        WHERE user_id = ANY($1::uuid[])
          AND ip_address IS NOT NULL
        ORDER BY created_at DESC
        LIMIT 50`,
      [[referrerId, refereeUserId]],
    );
    const subnetsByUser = new Map();
    for (const row of rows) {
      const subnet = normalizeIpSubnet(row.ip_address);
      if (!subnet) continue;
      const set = subnetsByUser.get(row.user_id) || new Set();
      set.add(subnet);
      subnetsByUser.set(row.user_id, set);
    }
    const referrerSubnets = subnetsByUser.get(referrerId) || new Set();
    const refereeSubnets = subnetsByUser.get(refereeUserId) || new Set();
    let sharedSubnet = false;
    for (const subnet of referrerSubnets) {
      if (refereeSubnets.has(subnet)) {
        sharedSubnet = true;
        break;
      }
    }
    if (sharedSubnet) {
      signals.push('shared_ip_subnet');
      score += SIGNAL_WEIGHTS.shared_ip_subnet;
    }
  } catch (err) {
    // Ignore signal collection errors.
  }

  // Funding source (e.g. payment method / bank account) comparison.
  try {
    const { rows } = await db.query(
      `SELECT user_id, funding_source_hash
         FROM user_funding_sources
        WHERE user_id = ANY($1::uuid[])
          AND funding_source_hash IS NOT NULL`,
      [[referrerId, refereeUserId]],
    );
    const ownersBySource = new Map();
    for (const row of rows) {
      const owners = ownersBySource.get(row.funding_source_hash) || new Set();
      owners.add(row.user_id);
      ownersBySource.set(row.funding_source_hash, owners);
    }
    let sharedFunding = false;
    for (const owners of ownersBySource.values()) {
      if (owners.size > 1) {
        sharedFunding = true;
        break;
      }
    }
    if (sharedFunding) {
      signals.push('shared_funding_source');
      score += SIGNAL_WEIGHTS.shared_funding_source;
    }
  } catch (err) {
    // Ignore signal collection errors.
  }

  return { signals, score };
}

/**
 * Evaluates a referral for abuse and returns a structured decision.
 *
 * Hard-block reasons (self-referral, KYC identity match, circular chain) map
 * to `decision: 'block'`. Borderline shared-signal cases (same device
 * fingerprint, IP subnet or funding source) contribute to a numeric risk
 * score which maps to `allow`, `review` or `block`.
 *
 * @param {string} referrerId    - account that would receive the reward
 * @param {string} refereeUserId - account whose action (payment) triggered it
 * @returns {Promise<{decision: 'allow'|'review'|'block', reasons: string[], score: number}>}
 */
async function evaluateReferralAbuse(referrerId, refereeUserId) {
  const reasons = [];
  let score = 0;

  if (!referrerId || !refereeUserId) {
    return { decision: 'allow', reasons, score };
  }

  if (referrerId === refereeUserId) {
    reasons.push('self_referral');
    score = 100;
    return { decision: 'block', reasons, score };
  }

  const identity = await db.query(
    `SELECT id, kyc_data->>'id_type' AS id_type,
            kyc_data->>'id_number_last4' AS id_last4,
            kyc_data->>'date_of_birth' AS dob
       FROM users WHERE id = ANY($1::uuid[])`,
    [[referrerId, refereeUserId]],
  );
  const byId = {};
  for (const row of identity.rows) byId[row.id] = row;
  const referrer = byId[referrerId];
  const referee = byId[refereeUserId];
  if (
    referrer?.id_type && referrer.id_last4 && referrer.dob &&
    referrer.id_type === referee?.id_type &&
    referrer.id_last4 === referee?.id_last4 &&
    referrer.dob === referee?.dob
  ) {
    reasons.push('kyc_identity_match');
    score = 100;
    return { decision: 'block', reasons, score };
  }

  // Walk the referrer's referred_by chain looking for the referee (or a
  // repeated node), which would indicate a circular referral ring.
  let currentId = referrerId;
  const visited = new Set([referrerId]);
  for (let hop = 0; hop < MAX_REFERRAL_CHAIN_DEPTH; hop++) {
    const { rows } = await db.query('SELECT referred_by FROM users WHERE id = $1', [currentId]);
    const referredByCode = rows[0]?.referred_by;
    if (!referredByCode) break;

    const parent = await db.query('SELECT id FROM users WHERE referral_code = $1', [referredByCode]);
    const parentId = parent.rows[0]?.id;
    if (!parentId) break;
    if (parentId === refereeUserId || visited.has(parentId)) {
      reasons.push('circular_chain');
      score = 100;
      return { decision: 'block', reasons, score };
    }
    visited.add(parentId);
    currentId = parentId;
  }

  // Borderline shared-signal checks.
  const { signals, score: signalScore } = await collectSharedSignals(referrerId, refereeUserId);
  for (const signal of signals) reasons.push(signal);
  score += signalScore;

  let decision = 'allow';
  if (score >= BLOCK_SCORE_THRESHOLD) {
    decision = 'block';
  } else if (score >= REVIEW_SCORE_THRESHOLD) {
    decision = 'review';
  }

  return { decision, reasons, score };
}

/**
 * Legacy helper: returns the primary abuse reason (or null if clean).
 * Delegates to {@link evaluateReferralAbuse} so existing callers keep working.
 *
 * @param {string} referrerId
 * @param {string} refereeUserId
 * @returns {Promise<string|null>}
 */
async function detectReferralAbuse(referrerId, refereeUserId) {
  const { decision, reasons } = await evaluateReferralAbuse(referrerId, refereeUserId);
  if (decision === 'allow') return null;
  return reasons[0] || null;
}

module.exports = {
  detectReferralAbuse,
  evaluateReferralAbuse,
  normalizeIpSubnet,
  REVIEW_SCORE_THRESHOLD,
  BLOCK_SCORE_THRESHOLD,
};
