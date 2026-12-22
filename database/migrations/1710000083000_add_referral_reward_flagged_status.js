/**
 * BE-023: allow a referral reward to be recorded as 'flagged' when
 * creditReferralReward() withholds it after detecting self-referral or a
 * circular referral chain, instead of only 'pending' | 'credited' | 'failed'.
 *
 * #1680: extend referral_rewards for the admin referral fraud review queue:
 * allow status = 'pending_review', store review metadata (reasons, risk score,
 * reviewer, rejection reason, expiry) and index (status, expires_at) for the
 * pending-review listing and the auto-expiry sweep.
 */

exports.up = (pgm) => {
  pgm.sql('ALTER TABLE referral_rewards DROP CONSTRAINT IF EXISTS referral_rewards_status_check');
  pgm.addConstraint('referral_rewards', 'referral_rewards_status_check', {
    check: "status IN ('pending', 'credited', 'failed', 'flagged', 'pending_review')",
  });

  pgm.addColumns('referral_rewards', {
    review_reasons: { type: 'jsonb' },
    risk_score: { type: 'integer' },
    reviewed_by: { type: 'uuid' },
    reviewed_at: { type: 'timestamptz' },
    rejection_reason: { type: 'text' },
    expires_at: { type: 'timestamptz' },
  });

  pgm.createIndex('referral_rewards', ['status', 'expires_at'], {
    name: 'idx_referral_rewards_status_expires_at',
  });
};

exports.down = (pgm) => {
  pgm.dropIndex('referral_rewards', ['status', 'expires_at'], {
    name: 'idx_referral_rewards_status_expires_at',
  });

  pgm.dropColumns('referral_rewards', [
    'review_reasons',
    'risk_score',
    'reviewed_by',
    'reviewed_at',
    'rejection_reason',
    'expires_at',
  ]);

  pgm.sql("DELETE FROM referral_rewards WHERE status = 'pending_review'");
  pgm.sql("DELETE FROM referral_rewards WHERE status = 'flagged'");
  pgm.dropConstraint('referral_rewards', 'referral_rewards_status_check');
  pgm.addConstraint('referral_rewards', 'referral_rewards_status_check', {
    check: "status IN ('pending', 'credited', 'failed')",
  });
};