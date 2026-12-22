'use strict';

const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { mintPoints } = require('./loyaltyToken');
const { sendPushToUser } = require('../controllers/notificationController');
const { detectReferralAbuse } = require('./referralAbuseGuard');
const logger = require('../utils/logger');

const REFERRAL_REWARD_TOKENS = parseInt(process.env.REFERRAL_REWARD_TOKENS || '50', 10);
const REFERRAL_REVIEW_EXPIRY_DAYS = parseInt(process.env.REFERRAL_REVIEW_EXPIRY_DAYS || '7', 10);

// Simple in-process metrics for the referral review queue
const reviewMetrics = {
  pending: 0,
  approved: 0,
  rejected: 0,
  expired: 0,
};

function getReferralReviewMetrics() {
  const decided = reviewMetrics.approved + reviewMetrics.rejected + reviewMetrics.expired;
  return {
    reviewsPending: reviewMetrics.pending,
    approvalRate: decided > 0 ? reviewMetrics.approved / decided : 0,
    approved: reviewMetrics.approved,
    rejected: reviewMetrics.rejected,
    expired: reviewMetrics.expired,
  };
}

async function refreshPendingMetric() {
  try {
    const res = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM referral_rewards WHERE status = 'pending_review'`,
    );
    reviewMetrics.pending = res.rows[0] ? res.rows[0].cnt : 0;
  } catch (err) {
    logger.warn('Failed to refresh pending referral review metric', { error: err.message });
  }
  return reviewMetrics.pending;
}

/**
 * Credit loyalty-token reward to the referrer when their referee completes
 * their first successful payment.
 *
 * Idempotent: unique DB constraints on referee_id and payment_id prevent
 * duplicate rows. Concurrent calls race to INSERT; the loser gets a unique-
 * violation and exits silently.
 *
 * @param {string} refereeUserId  - UUID of the user who just paid
 * @param {string} paymentId      - UUID of the completed transaction
 */
async function creditReferralReward(refereeUserId, paymentId) {
  // 1. Is this user referred, and who referred them?
  const referralResult = await db.query(
    `SELECT u.id AS referrer_id, u.email AS referrer_email,
            u.push_subscription,
            ref.email AS referee_email
     FROM users ref
     JOIN users u ON u.referral_code = ref.referred_by
     WHERE ref.id = $1`,
    [refereeUserId],
  );
  if (!referralResult.rows[0]) return; // not a referred user

  const { referrer_id, referee_email } = referralResult.rows[0];

  // 2. Reject self-referral and circular referral chains before issuing a reward
  const guardResult = await detectReferralAbuse(referrer_id, refereeUserId);
  const decision = typeof guardResult === 'string'
    ? (guardResult ? 'block' : 'allow')
    : (guardResult && guardResult.decision) || 'allow';
  const reasons = typeof guardResult === 'object' && guardResult
    ? (guardResult.reasons || (guardResult.reason ? [guardResult.reason] : []))
    : (guardResult ? [guardResult] : []);
  const riskScore = typeof guardResult === 'object' && guardResult
    ? (guardResult.score != null ? guardResult.score : null)
    : null;

  if (decision === 'block') {
    logger.warn('Referral reward withheld — abuse check failed', {
      referrerId: referrer_id, refereeUserId, paymentId, reasons,
    });
    await db.query(
      `INSERT INTO referral_rewards (id, referrer_id, referee_id, reward_amount, status, payment_id)
       VALUES ($1, $2, $3, 0, 'flagged', $4)`,
      [uuidv4(), referrer_id, refereeUserId, paymentId],
    ).catch((err) => {
      if (err.code !== '23505') throw err; // already recorded — nothing more to do
    });
    return;
  }

  if (decision === 'review') {
    const expiresAt = new Date(Date.now() + REFERRAL_REVIEW_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
    logger.info('Referral reward held for admin review', {
      referrerId: referrer_id, refereeUserId, paymentId, reasons, riskScore,
    });
    try {
      await db.query(
        `INSERT INTO referral_rewards
           (id, referrer_id, referee_id, reward_amount, status, payment_id,
            review_reasons, risk_score, expires_at)
         VALUES ($1, $2, $3, $4, 'pending_review', $5, $6, $7, $8)`,
        [
          uuidv4(), referrer_id, refereeUserId, REFERRAL_REWARD_TOKENS, paymentId,
          JSON.stringify(reasons || []), riskScore, expiresAt,
        ],
      );
    } catch (err) {
      if (err.code === '23505') return;
      throw err;
    }
    await refreshPendingMetric();
    return;
  }

  // 3. Insert reward row — unique(referee_id) enforces one-time-only
  let rewardId;
  try {
    const insertResult = await db.query(
      `INSERT INTO referral_rewards (id, referrer_id, referee_id, reward_amount, status, payment_id)
       VALUES ($1, $2, $3, $4, 'pending', $5)
       RETURNING id`,
      [uuidv4(), referrer_id, refereeUserId, REFERRAL_REWARD_TOKENS, paymentId],
    );
    rewardId = insertResult.rows[0].id;
  } catch (err) {
    // 23505 = unique_violation — reward already issued or same payment re-processed
    if (err.code === '23505') return;
    throw err;
  }

  // 4. Mint tokens to referrer's wallet
  try {
    const walletResult = await db.query(
      'SELECT public_key FROM wallets WHERE user_id = $1 LIMIT 1',
      [referrer_id],
    );
    if (walletResult.rows[0]) {
      await mintPoints({
        recipientWallet: walletResult.rows[0].public_key,
        points: REFERRAL_REWARD_TOKENS,
      });
    }

    await db.query(
      `UPDATE referral_rewards SET status = 'credited' WHERE id = $1`,
      [rewardId],
    );
  } catch (err) {
    await db.query(
      `UPDATE referral_rewards SET status = 'failed' WHERE id = $1`,
      [rewardId],
    );
    logger.warn('Referral reward minting failed', { rewardId, error: err.message });
    return;
  }

// 5. Notify referrer (fire-and-forget)
   const message = `${referee_email} just made their first payment using your referral link! You've earned ${REFERRAL_REWARD_TOKENS} loyalty points.`;

   const { persistAndBroadcast } = require('../services/notificationInbox');
   persistAndBroadcast(referrer_id, 'referral_reward_earned', 'Referral reward earned! 🎉',
     message, { points: REFERRAL_REWARD_TOKENS }
   ).catch(() => {});
   sendPushToUser(referrer_id, {
     title: 'Referral reward earned! 🎉',
     body: message,
   }).catch(() => {});
 }

/**
 * List rewards held in the admin review queue, with linked accounts,
 * shared signals and reward amounts.
 */
async function listPendingReferralReviews() {
  const result = await db.query(
    `SELECT rr.id, rr.referrer_id, rr.referee_id, rr.reward_amount,
            rr.payment_id, rr.review_reasons, rr.risk_score,
            rr.expires_at, rr.created_at,
            referrer.email AS referrer_email,
            referee.email AS referee_email
     FROM referral_rewards rr
     LEFT JOIN users referrer ON referrer.id = rr.referrer_id
     LEFT JOIN users referee ON referee.id = rr.referee_id
     WHERE rr.status = 'pending_review'
     ORDER BY rr.created_at ASC`,
  );
  await refreshPendingMetric();
  return result.rows;
}

/**
 * Approve a held referral reward: mint tokens and mark it credited.
 */
async function approveReferralReward(id, adminId) {
  const result = await db.query(
    `SELECT * FROM referral_rewards WHERE id = $1 AND status = 'pending_review'`,
    [id],
  );
  const reward = result.rows[0];
  if (!reward) return null;

  const walletResult = await db.query(
    'SELECT public_key FROM wallets WHERE user_id = $1 LIMIT 1',
    [reward.referrer_id],
  );
  if (walletResult.rows[0]) {
    await mintPoints({
      recipientWallet: walletResult.rows[0].public_key,
      points: reward.reward_amount,
    });
  }

  const updated = await db.query(
    `UPDATE referral_rewards
     SET status = 'credited', reviewed_by = $2, reviewed_at = NOW()
     WHERE id = $1 AND status = 'pending_review'
     RETURNING *`,
    [id, adminId],
  );
  reviewMetrics.approved += 1;
  await refreshPendingMetric();
  return updated.rows[0] || null;
}

/**
 * Reject a held referral reward with a reason.
 */
async function rejectReferralReward(id, adminId, reason) {
  const updated = await db.query(
    `UPDATE referral_rewards
     SET status = 'rejected', rejection_reason = $3,
         reviewed_by = $2, reviewed_at = NOW()
     WHERE id = $1 AND status = 'pending_review'
     RETURNING *`,
    [id, adminId, reason],
  );
  if (!updated.rows[0]) return null;
  reviewMetrics.rejected += 1;
  await refreshPendingMetric();
  return updated.rows[0];
}

/**
 * Auto-expire held rewards that were not reviewed in time (default deny).
 */
async function expirePendingReferralRewards() {
  const result = await db.query(
    `UPDATE referral_rewards
     SET status = 'rejected',
         rejection_reason = COALESCE(rejection_reason, 'expired: review window elapsed'),
         reviewed_at = NOW()
     WHERE status = 'pending_review' AND expires_at IS NOT NULL AND expires_at < NOW()
     RETURNING id`,
  );
  reviewMetrics.expired += result.rows.length;
  await refreshPendingMetric();
  return result.rows.length;
}

module.exports = {
  creditReferralReward,
  REFERRAL_REWARD_TOKENS,
  REFERRAL_REVIEW_EXPIRY_DAYS,
  listPendingReferralReviews,
  approveReferralReward,
  rejectReferralReward,
  expirePendingReferralRewards,
  getReferralReviewMetrics,
};
