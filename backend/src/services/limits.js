/**
 * Per-corridor, per-KYC-tier transaction limits (issue #1671).
 *
 * Single entry point: limits.check({ userId, corridor, asset, amountUsd, direction })
 * Combines corridor limits and KYC tier limits stored per (corridor, kyc_tier, period)
 * in `corridor_limits`, and aggregates pending/processing transactions so concurrent
 * requests cannot bypass the limit.
 */
const db = require("../db");

const XLM_USD_RATE = parseFloat(process.env.XLM_USD_RATE || "0.11");
const DEFAULT_DAILY_LIMIT = parseFloat(process.env.DAILY_SEND_LIMIT || "50000");
const DEFAULT_TX_LIMIT = parseFloat(process.env.MAX_TRANSACTION_AMOUNT || "100000");

const TIER_ORDER = ["basic", "enhanced", "business"];
const PERIODS = ["tx", "daily", "monthly"];

function toUsd(amount, asset) {
  const n = parseFloat(amount);
  if (!Number.isFinite(n)) return 0;
  const a = String(asset || "USD").toUpperCase();
  if (a === "USD" || a === "USDC") return n;
  if (a === "XLM") return n * XLM_USD_RATE;
  return n;
}

function nextTier(tier) {
  const idx = TIER_ORDER.indexOf(tier);
  if (idx === -1 || idx === TIER_ORDER.length - 1) return null;
  return TIER_ORDER[idx + 1];
}

function periodStart(period) {
  if (period === "daily") return "date_trunc('day', NOW() AT TIME ZONE 'UTC')";
  if (period === "monthly") return "date_trunc('month', NOW() AT TIME ZONE 'UTC')";
  return null;
}

function resetsAt(period) {
  const now = new Date();
  if (period === "daily") {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    return d.toISOString();
  }
  if (period === "monthly") {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return d.toISOString();
  }
  return null;
}

async function loadTierLimits(corridor, kycTier) {
  const result = await db.query(
    `SELECT period, limit_usd
       FROM corridor_limits
      WHERE corridor = $1 AND kyc_tier = $2 AND is_active = TRUE`,
    [corridor || "default", kycTier || "basic"],
  );
  const limits = {};
  for (const row of result.rows || []) {
    limits[row.period] = Number(row.limit_usd);
  }
  return limits;
}

async function usedUsd(userId, corridor, period) {
  const start = periodStart(period);
  if (!start) return 0;
  const result = await db.query(
    `SELECT COALESCE(SUM(amount_usd), 0) AS used
       FROM transactions
      WHERE user_id = $1
        AND ($2::text IS NULL OR corridor = $2)
        AND status IN ('pending', 'processing', 'confirming', 'completed')
        AND created_at >= ${start}`,
    [userId, corridor || null],
  );
  return Number(result.rows?.[0]?.used || 0);
}

/**
 * Compute the effective limits and usage for a user in a corridor.
 * Returns { tier, limits: { tx, daily, monthly }, used: { daily, monthly } }.
 */
async function compute({ userId, corridor, kycTier }) {
  const tierResult = await db.query("SELECT kyc_tier FROM users WHERE id = $1", [userId]);
  const tier = kycTier || tierResult.rows?.[0]?.kyc_tier || "basic";
  const configured = await loadTierLimits(corridor, tier);
  const limits = {
    tx: configured.tx != null ? configured.tx : DEFAULT_TX_LIMIT,
    daily: configured.daily != null ? configured.daily : DEFAULT_DAILY_LIMIT,
    monthly: configured.monthly != null ? configured.monthly : null,
  };
  const used = {
    daily: await usedUsd(userId, corridor, "daily"),
    monthly: await usedUsd(userId, corridor, "monthly"),
  };
  return { tier, limits, used };
}

/**
 * Enforce limits. Throws a 422 LIMIT_EXCEEDED error with
 * { limit, used, remaining, resets_at, upgrade_tier_hint } when exceeded.
 */
async function check({ userId, corridor, asset, amountUsd, direction = "send" }) {
  const usd = amountUsd != null ? Number(amountUsd) : toUsd(asset?.amount, asset?.code || asset);
  const { tier, limits, used } = await compute({ userId, corridor });

  const checks = [
    { period: "tx", limit: limits.tx, used: 0 },
    { period: "daily", limit: limits.daily, used: used.daily },
    { period: "monthly", limit: limits.monthly, used: used.monthly },
  ];

  for (const { period, limit, used: periodUsed } of checks) {
    if (limit == null) continue;
    if (periodUsed + usd > limit) {
      const err = new Error(`Transaction limit exceeded (${period}).`);
      err.status = 422;
      err.payload = {
        code: "LIMIT_EXCEEDED",
        limit,
        used: periodUsed,
        remaining: Math.max(0, limit - periodUsed),
        resets_at: resetsAt(period),
        upgrade_tier_hint: nextTier(tier),
        period,
        direction,
      };
      throw err;
    }
  }
  return { ok: true, tier, limits, used };
}

module.exports = { check, compute, toUsd, PERIODS, TIER_ORDER };
