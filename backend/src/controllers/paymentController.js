const { v4: uuidv4 } = require("uuid");
const { stringify: stringifySync } = require("csv-stringify/sync");
const { stringify: stringifyStream } = require("csv-stringify");
const db = require("../db");
const StellarSdk = require("@stellar/stellar-sdk");
const {
  sendPayment,
  sendBatchPayment,
  sendPathPayment,
  findPaymentPath,
  fetchFee,
  fetchFeeStats,
  validateBatchRecipient,
  findReceivePath,
  sendStrictReceivePathPayment,
  getBalance,
} = require("../services/stellar");
const { baseAccountAddress } = require("../utils/stellarAddress");
const webhook = require("../services/webhook");
const cache = require("../utils/cache");
const { sendTransactionEmail, sendEscrowCancelledEmail } = require("../services/email");
const { notify } = require("../services/notify");
const { checkVelocity, checkFraud, logFraudBlock } = require("../services/fraudDetection");
const { withLock } = require("../utils/distributedLock");
const { parseHistoryFrom, parseHistoryTo, normalizeAsset, validateDateRange } = require("../utils/historyQuery");
const { isMemoRequired } = require("../services/memoRequired");
const { awardReferralCredit } = require("./referralController");
const { enqueueMint } = require("../services/loyaltyMintQueue");
const { creditReferralReward } = require("../services/referralRewardService");
const { buildFeeBreakdown, collectPlatformFee, withStellarFee } = require("../services/fees");
const { getActiveConfig } = require("../services/feeConfigService");
const logger = require("../utils/logger");
const { cancelEscrow } = require("../services/agentEscrow");
const audit = require("../services/audit");
const { amlRescreenForPayment } = require("./kycController");
const { getUserCorridorConfig } = require("../services/corridorConfigService");
const transactionMonitoring = require("../services/transactionMonitoring");
const { persistSnapshots, fiatValueAtSend } = require("../utils/txSnapshots");
const { validateBatchPayment } = require("../validators/paymentBatchValidators");

const KYC_THRESHOLD_USD = parseFloat(process.env.KYC_THRESHOLD_USD || "100");

const FALLBACK_PLATFORM_FEE_BPS = parseInt(process.env.PLATFORM_FEE_BPS || "250", 10);

function decodeHistoryCursor(cursor) {
  if (typeof cursor !== "string" || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;

  try {
    const decoded = Buffer.from(cursor, "base64url");
    if (decoded.toString("base64url") !== cursor) return null;
    const value = JSON.parse(decoded.toString("utf8"));
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.created_at !== "string" ||
      !Number.isFinite(Date.parse(value.created_at)) ||
      typeof value.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)
    ) return null;
    return { created_at: value.created_at, id: value.id };
  } catch (_) {
    return null;
  }
}

function encodeHistoryCursor(createdAt, id) {
  const timestamp = createdAt instanceof Date ? createdAt.toISOString() : String(createdAt);
  return Buffer.from(JSON.stringify({ created_at: timestamp, id }), "utf8").toString("base64url");
}

// buildFeeBreakdown comes from services/fees (shared with scheduled payments).

// Approximate XLM/USD rate  in production replace with a live price feed
const XLM_USD_RATE = parseFloat(process.env.XLM_USD_RATE || "0.11");

// Daily send limit per user
const DAILY_SEND_LIMIT = parseFloat(process.env.DAILY_SEND_LIMIT || "50000");

// Threshold for phone verification check
const PHONE_VERIFICATION_THRESHOLD_USD = parseFloat(process.env.PHONE_VERIFICATION_THRESHOLD_USD || "100");

const horizonUrl = process.env.STELLAR_HORIZON_URL || "https://horizon-testnet.stellar.org";
const horizonServer = new StellarSdk.Horizon.Server(horizonUrl);

async function fetchLedgerCloseTime(ledgerSequence) {
  if (!ledgerSequence) return null;
  try {
    const ledger = await horizonServer.ledgers().ledger(ledgerSequence).call();
    return ledger.closed_at || null;
  } catch {
    return null;
  }
}

function estimateUSDValue(amount, asset) {
  if (asset === "USD" || asset === "USDC") return parseFloat(amount);
  if (asset === "XLM") return parseFloat(amount) * XLM_USD_RATE;
  
  // For any asset not explicitly supported, use a conservative 1:1 USD estimate
  // to ensure KYC/AML/phone verification thresholds are enforced (issue #1148).
  // In production, integrate a live price feed for NGN, GHS, KES, etc.
  logger.warn('estimateUSDValue: unsupported asset, using 1:1 fallback', { asset, amount });
  return parseFloat(amount);
}

async function dailyLimitExceeded(walletAddress, amount, asset, configuredLimit = DAILY_SEND_LIMIT) {
  const result = await db.query(
    `SELECT amount, asset
     FROM transactions
     WHERE sender_wallet = $1
       AND status != 'failed'
       AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')`,
    [walletAddress],
  );
  // Older test doubles may still return the former aggregate shape.
  const hasAssetRows = result.rows.some((row) => row.amount !== undefined);
  if (!hasAssetRows) {
    // Compatibility path for an older aggregate response; the old query
    // already represented the configured limit's units.
    return parseFloat(result.rows[0]?.total || 0) + parseFloat(amount) > configuredLimit;
  }
  const totalToday = result.rows.reduce((total, row) => total + estimateUSDValue(row.amount, row.asset), 0);
  return totalToday + estimateUSDValue(amount, asset) > configuredLimit;
}

/**
 * Check that the sender has sufficient balance (cached or live) for amount + estimated fee.
 * Throws a structured 400 error if underfunded.
 */
async function checkSufficientBalance(publicKey, amount, asset) {
  const FEE_XLM = 0.00001; // conservative single-op fee estimate
  const required = parseFloat(amount) + (asset === 'XLM' ? FEE_XLM : 0);

  let balances = await cache.get(`balance:${publicKey}`);
  if (!balances) {
    balances = await getBalance(publicKey);
    await cache.set(`balance:${publicKey}`, balances);
  }

  const entry = balances.find(b => b.asset === asset);
  const available = parseFloat(entry?.available_balance ?? entry?.balance ?? '0');

  if (available < required) {
    const err = new Error('Insufficient balance');
    err.status = 400;
    err.payload = {
      code: 'INSUFFICIENT_BALANCE',
      available: (entry?.available_balance ?? entry?.balance ?? '0').toString(),
      required: required.toFixed(7),
    };
    throw err;
  }
}

async function checkPaymentPreflight(publicKey, amount, asset, corridor = null) {
  const corridorDailyLimit = corridor && corridor.daily_limit_usd != null
    ? Number(corridor.daily_limit_usd)
    : DAILY_SEND_LIMIT;
  const overLimit = await dailyLimitExceeded(publicKey, amount, asset, corridorDailyLimit);
  if (overLimit) {
    throw Object.assign(new Error(`Daily send limit of ${corridorDailyLimit} reached. Try again tomorrow.`), {
      status: 400, payload: { code: "DAILY_LIMIT_EXCEEDED" },
    });
  }

  const isSuspicious = await checkVelocity(publicKey);
  if (isSuspicious) {
    throw Object.assign(new Error("Transaction limit reached. Please wait before sending again."), { status: 429 });
  }

  const fraudCheck = await checkFraud(publicKey, amount, asset);
  if (fraudCheck.blocked && fraudCheck.action === 'hold') {
    throw Object.assign(new Error(fraudCheck.reason), {
      tmAlert: { source: 'fraud', ruleName: fraudCheck.rule, reason: fraudCheck.reason },
    });
  }
  if (fraudCheck.blocked && fraudCheck.action !== 'allow') {
    await logFraudBlock(publicKey, fraudCheck.reason, amount, asset);
    throw Object.assign(new Error(fraudCheck.reason), { status: 429 });
  }
}

async function mapWithConcurrency(items, concurrency, mapper) {
  let nextIndex = 0;
  const workerCount = Math.min(items.length, concurrency);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      await mapper(items[index], index);
    }
  }));
}

const KYC_TIER_RANK = { basic: 1, enhanced: 2, business: 3 };

async function ensureKycIfNeeded(userId, amount, asset, corridor = null) {
  const estimatedUSD = estimateUSDValue(amount, asset);
  const threshold = corridor && corridor.kyc_threshold_usd != null
    ? Number(corridor.kyc_threshold_usd)
    : KYC_THRESHOLD_USD;
  const requiredTier = corridor?.required_kyc_tier || 'basic';
  if (estimatedUSD < threshold) return null;

  const kycResult = await db.query("SELECT kyc_status, kyc_tier FROM users WHERE id = $1", [userId]);
  const kycStatus = kycResult.rows[0]?.kyc_status || "unverified";
  const kycTier = kycResult.rows[0]?.kyc_tier || 'basic';
  if (kycStatus === "expired") {
    const err = new Error("Your identity document has expired. Please re-verify to continue.");
    err.status = 403;
    err.payload = { kyc_status: kycStatus, code: "KYC_EXPIRED" };
    throw err;
  }
  if (kycStatus !== "verified") {
    const err = new Error(
      `KYC verification required for transactions above $${threshold} USD equivalent.`,
    );
    err.status = 403;
    err.payload = { kyc_status: kycStatus, code: "KYC_REQUIRED" };
    throw err;
  }
  if ((KYC_TIER_RANK[kycTier] || 0) < (KYC_TIER_RANK[requiredTier] || 0)) {
    const err = new Error(`KYC tier ${requiredTier} is required for this corridor.`);
    err.status = 403;
    err.payload = { kyc_status: kycStatus, kyc_tier: kycTier, required_kyc_tier: requiredTier, code: 'KYC_TIER_REQUIRED' };
    throw err;
  }
  return kycStatus;
}

async function loadCorridorForPayment(userId, recipientAddress, amount, asset) {
  const corridor = await getUserCorridorConfig(userId, baseAccountAddress(recipientAddress));
  if (!corridor) return null;
  if (!corridor.is_active) {
    const err = new Error('Payments are not enabled for this corridor.');
    err.status = 403;
    err.payload = { code: 'CORRIDOR_DISABLED' };
    throw err;
  }
  if (!corridor.allowed_assets.includes(String(asset).toUpperCase())) {
    const err = new Error(`Asset ${asset} is not allowed for this payment corridor.`);
    err.status = 403;
    err.payload = { code: 'CORRIDOR_ASSET_NOT_ALLOWED', allowed_assets: corridor.allowed_assets };
    throw err;
  }
  if (
    corridor.single_transaction_limit_usd != null &&
    estimateUSDValue(amount, asset) > Number(corridor.single_transaction_limit_usd)
  ) {
    const err = new Error('Payment exceeds the single-transaction limit for this corridor.');
    err.status = 400;
    err.payload = {
      code: 'CORRIDOR_TRANSACTION_LIMIT_EXCEEDED',
      limit_usd: Number(corridor.single_transaction_limit_usd),
    };
    throw err;
  }
  return corridor;
}

async function openPaymentReviewCase(req, res, payment, alert) {
  const reviewCase = await transactionMonitoring.openCase({
    userId: req.user.userId,
    senderWallet: payment.senderWallet,
    recipientWallet: payment.recipientWallet,
    amount: payment.amount,
    asset: payment.asset,
    source: alert.source,
    ruleName: alert.ruleName || null,
    reason: alert.reason,
    paymentId: payment.paymentId,
    metadata: alert.metadata || {},
  });
  return res.status(202).json({
    code: 'PAYMENT_HELD_FOR_REVIEW',
    status: 'pending_review',
    case_id: reviewCase.id,
    sla_due_at: reviewCase.sla_due_at,
    message: 'Payment is held pending compliance review.',
  });
}

async function getWalletForUser(userId) {
  const walletResult = await db.query(
    "SELECT public_key, encrypted_secret_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1",
    [userId],
  );
  return walletResult.rows[0] || null;
}

async function insertTransactionRecord({
  id = uuidv4(),
  sender_wallet,
  recipient_wallet,
  amount,
  asset,
  memo = null,
  memo_type = null,
  tx_hash = null,
  status,
  ledger_close_time = null,
  fee_amount = 0,
  fee_breakdown = null,
}) {
  await db.query(
    `INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, memo, memo_type, tx_hash, status, ledger_close_time, fee_amount, fee_breakdown)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, sender_wallet, recipient_wallet, amount, asset, memo, memo_type, tx_hash, status, ledger_close_time, fee_amount, fee_breakdown ? JSON.stringify(fee_breakdown) : null],
  );
  if (status !== "failed") await persistSnapshots(id, asset);
  return id;
}

async function estimateFee(req, res, next) {
  try {
    const fee = await fetchFee();
    res.json({ fee_stroops: fee, fee_xlm: (fee / 1e7).toFixed(7) });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/payments/estimate-fees?amount=100&asset=USDC
 * Queries fee rate from fee-distributor contract via Horizon simulate (read-only).
 * Falls back to Redis cache, then PLATFORM_FEE_BPS env var.
 */
async function estimateFees(req, res, next) {
  try {
    const { amount, asset = "USDC" } = req.query;
    if (!amount || isNaN(parseFloat(amount)) || parseFloat(amount) <= 0) {
      return res.status(400).json({ error: "amount must be a positive number" });
    }
    const VALID = ["XLM", "USDC", "NGN", "GHS", "KES"];
    if (!VALID.includes(asset)) {
      return res.status(400).json({ error: `asset must be one of: ${VALID.join(", ")}` });
    }

    const CACHE_KEY = 'fee_rate_bps_onchain';
    const CACHE_TTL = 60; // 60-second TTL per issue #765
    let feeBps = null;
    let feeRateSource = 'on-chain';
    let lastFetchedAt = new Date().toISOString();

    // 1. Try on-chain via Horizon simulate
    try {
      const contractId = process.env.FEE_DISTRIBUTOR_CONTRACT_ID;
      if (contractId) {
        const axios = require('axios');
        const horizonUrl = process.env.STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org';
        const { data } = await axios.post(`${horizonUrl}/simulate_transaction`, {
          contract_id: contractId,
          function_name: 'get_fee_rate',
          args: [],
        }, { timeout: 5000 });
        const onChainBps = data?.result ?? data?.return_value;
        if (onChainBps != null) {
          feeBps = parseInt(onChainBps, 10);
          await cache.set(CACHE_KEY, feeBps, CACHE_TTL);
          lastFetchedAt = new Date().toISOString();
        }
      }
    } catch (_) {
      feeRateSource = 'cached';
    }

    // 2. Fall back to Redis cache
    if (feeBps == null) {
      const cached = await cache.get(CACHE_KEY);
      if (cached != null) {
        feeBps = parseInt(cached, 10);
        feeRateSource = 'cached';
      }
    }

    // 3. Fall back to env var
    if (feeBps == null) {
      feeBps = FALLBACK_PLATFORM_FEE_BPS;
      feeRateSource = 'config_fallback';
      logger.warn('Fee rate falling back to PLATFORM_FEE_BPS env var', { feeBps });
    }

    let stellarFeeStroops = null;
    try { stellarFeeStroops = await fetchFee(); } catch (_) { /* non-fatal */ }
    const breakdown = await buildFeeBreakdown(amount, asset, stellarFeeStroops);
    // Override fee_bps with the on-chain/cached value
    breakdown.platform_fee_bps = feeBps;
    breakdown.platform_fee_usdc = parseFloat((parseFloat(amount) * feeBps / 10000).toFixed(7));
    breakdown.net_amount_usdc = parseFloat((parseFloat(amount) - breakdown.platform_fee_usdc).toFixed(7));
    breakdown.platform_fee_amount = breakdown.platform_fee_usdc;
    breakdown.net_amount = breakdown.net_amount_usdc;

    res.json({
      fee_breakdown: breakdown,
      fee_rate_bps: feeBps,
      fee_rate_source: feeRateSource,
      last_fetched_at: lastFetchedAt,
    });
  } catch (err) {
    next(err);
  }
}

async function getFeeRate(req, res, next) {
  try {
    let feeBps = FALLBACK_PLATFORM_FEE_BPS;
    const asset = req.query.asset || 'USDC';
    try {
      const cfg = await getActiveConfig('platform', asset);
      if (cfg) feeBps = cfg.fee_bps;
    } catch (_) {
      // fall back to env var
    }
    res.json({ fee_bps: feeBps });
  } catch (err) {
    next(err);
  }
}

async function getFeeStats(req, res, next) {
  try {
    const stats = await fetchFeeStats();
    res.json({
      min: stats.min,
      p10: stats.p10,
      p50: stats.p50,
      p90: stats.p90,
      p99: stats.p99,
      priorities: {
        economy: stats.p10,
        standard: stats.p50,
        priority: stats.p90,
      },
    });
  } catch (err) {
    next(err);
  }
}
async function send(req, res, next) {
  const txId = uuidv4();
  // declare these in outer scope so the catch block can reference them safely
  let public_key, encrypted_secret_key, recipient_address, amount, asset, memo, memo_type;

  try {
    ({
      recipient_address,
      amount,
      asset = "XLM",
      memo: rawMemo,
      memo_type: rawMemoType,
      encrypt_memo = false,
      fee_priority = "standard",
    } = req.body);

    memo = typeof rawMemo === "string" ? rawMemo.trim() : "";
    memo_type = memo ? (rawMemoType || "text") : null;
    const recipientAccountAddress = baseAccountAddress(recipient_address);

    const estimatedUSD = estimateUSDValue(amount, asset);
    let is_encrypted = false;
    let encrypted_memo = null;
    if (encrypt_memo && memo) {
      // Issue #1163: Encrypted memos are base64-encoded and typically exceed
      // the 28-byte text memo limit. For now, reject encrypted memos that are
      // too long with a clear error. Future: store encrypted data off-chain or
      // use memo_type=hash with a content-addressed reference.
      const { encryptMemo } = require("../utils/encryption");
      encrypted_memo = encryptMemo(memo, recipientAccountAddress);
      const encryptedBytes = Buffer.byteLength(encrypted_memo, 'utf8');
      if (encryptedBytes > 28) {
        return res.status(400).json({
          error: `Encrypted memo is too long (${encryptedBytes} bytes). Stellar text memos are limited to 28 bytes. ` +
                 `Use a shorter memo or disable encryption.`
        });
      }
      memo = encrypted_memo;
      is_encrypted = true;
    }

    const { wallet_id: sendWalletId } = req.body;
    const walletQuery = sendWalletId
      ? { text: "SELECT public_key, encrypted_secret_key FROM wallets WHERE id = $1 AND user_id = $2", values: [sendWalletId, req.user.userId] }
      : { text: "SELECT public_key, encrypted_secret_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1", values: [req.user.userId] };
    const walletResult = await db.query(walletQuery.text, walletQuery.values);
    if (!walletResult.rows[0]) return res.status(404).json({ error: "Wallet not found" });

    ({ public_key, encrypted_secret_key } = walletResult.rows[0]);

    if (recipientAccountAddress === public_key) {
      return res.status(400).json({ error: "Cannot send payment to your own wallet" });
    }

    const corridor = await loadCorridorForPayment(req.user.userId, recipient_address, amount, asset);
    await ensureKycIfNeeded(req.user.userId, amount, asset, corridor);

    const phoneThreshold = corridor && corridor.phone_verification_threshold_usd != null
      ? Number(corridor.phone_verification_threshold_usd)
      : PHONE_VERIFICATION_THRESHOLD_USD;
    const kycThreshold = corridor && corridor.kyc_threshold_usd != null
      ? Number(corridor.kyc_threshold_usd)
      : KYC_THRESHOLD_USD;
    if (estimatedUSD >= phoneThreshold) {
      const userResult = await db.query(
        "SELECT kyc_status, phone_verified FROM users WHERE id = $1",
        [req.user.userId],
      );
      const { kyc_status: kycStatus, phone_verified: phoneVerified } = userResult.rows[0] || {};
      if (!phoneVerified) {
        return res.status(403).json({
          error: `Phone verification required for transactions above $${phoneThreshold} USD equivalent.`,
          phone_verified: false,
          code: "PHONE_VERIFICATION_REQUIRED",
        });
      }
      if (estimatedUSD >= kycThreshold && kycStatus !== "verified") {
        const code = kycStatus === "expired" ? "KYC_EXPIRED" : "KYC_REQUIRED";
        const message = kycStatus === "expired"
          ? "Your identity document has expired. Please re-verify to continue."
          : `KYC verification required for transactions above $${kycThreshold} USD equivalent.`;
        webhook.deliver("payment.failed", req.user.userId, { code, error: message }).catch(() => {});
        return res.status(403).json({ error: message, kyc_status: kycStatus || "unverified", code });
      }
    }

    const amlResult = await amlRescreenForPayment(req.user.userId, public_key, estimatedUSD, {
      paymentId: txId,
      senderWallet: public_key,
      recipientWallet: recipient_address,
      amount,
      asset,
    });
    if (amlResult?.caseOpened) {
      return res.status(202).json({
        code: 'PAYMENT_HELD_FOR_REVIEW',
        status: 'pending_review',
        case_id: amlResult.case.id,
        sla_due_at: amlResult.case.sla_due_at,
        message: 'Payment is held pending compliance review.',
      });
    }

    // Use a per-wallet distributed lock to prevent concurrent sends from
    // racing past the daily-limit check (issue #888).
    const lockKey = `daily_limit:${public_key}`;
    let txResult;
    const lockAcquired = await withLock(lockKey, 10, async () => {
      await checkPaymentPreflight(public_key, amount, asset, corridor);

      if (await isMemoRequired(recipientAccountAddress) && !memo) {
        throw Object.assign(new Error("This address requires a memo to route your payment correctly. Please include a memo."), {
          status: 422, payload: { code: "MEMO_REQUIRED" },
        });
      }

      // Balance check — fail fast with a clear message before hitting Stellar
      await checkSufficientBalance(public_key, amount, asset);

      // Calculate fee before sending payment
      const fee_breakdown = await buildFeeBreakdown(amount, asset, null); // We'll update with actual stellar fee later
      const netAmount = fee_breakdown.net_amount_usdc;

      // Broadcast to Stellar - send net amount to recipient
      const { transactionHash, ledger, type, claimableBalanceId, feeCharged, successful, maxTime } = await sendPayment({
      const {
        transactionHash, ledger, type, claimableBalanceId, expiresAt, claimableAmount, feeCharged, successful, maxTime,
      } = await sendPayment({
        senderPublicKey: public_key,
        encryptedSecretKey: encrypted_secret_key,
        recipientPublicKey: recipient_address,
        amount: netAmount.toString(), // Send net amount, not gross amount
        asset,
        memo: memo || undefined,
        memoType: memo ? memo_type : undefined,
        feePriority: fee_priority,
      }, req.logger);

      const ledger_close_time = await fetchLedgerCloseTime(ledger);

      // Update fee breakdown with actual stellar fee
      const updated_fee_breakdown = withStellarFee(fee_breakdown, feeCharged);

      // Save to DB
      const txStatus = type === "claimable_balance"
        ? "pending_claim"
        : successful === false ? "failed" : "completed";
      const confirmationExpiresAt = maxTime ? new Date(Number(maxTime) * 1000) : null;
      const transactionParams = [
        txId,
        public_key,
        recipient_address,
        amount,
        asset,
        memo || null,
        memo_type,
        transactionHash,
        txStatus,
        claimableBalanceId || null,
        req.requestId,
        is_encrypted,
        encrypted_memo,
        ledger_close_time,
        JSON.stringify(updated_fee_breakdown),
        updated_fee_breakdown.platform_fee_amount,
        txStatus === "completed" || txStatus === "failed" ? new Date() : null,
        confirmationExpiresAt,
      ];
      if (type === "claimable_balance") {
        await db.query(
          `WITH inserted_transaction AS (
             INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, memo, memo_type, tx_hash, status, claimable_balance_id, request_id, is_encrypted, encrypted_memo, ledger_close_time, fee_breakdown, fee_amount, confirmed_at, confirmation_expires_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
      // Save to DB. A known Horizon result is final; otherwise the row stays
      // 'confirming' until transactionConfirmationJob reconciles it.
      let txStatus;
      if (type === "claimable_balance") txStatus = "pending_claim";
      else if (successful === true) txStatus = "completed";
      else if (successful === false) txStatus = "failed";
      else txStatus = "confirming";
      const confirmationExpiresAt = maxTime ? new Date(Number(maxTime) * 1000) : null;
      const confirmedAt = txStatus === "completed" || txStatus === "failed" ? new Date() : null;
      const transactionParams = [txId, public_key, recipient_address, amount, asset, memo || null, memo_type, transactionHash, txStatus, claimableBalanceId || null, req.requestId, is_encrypted, encrypted_memo, ledger_close_time, JSON.stringify(updated_fee_breakdown), updated_fee_breakdown.platform_fee_amount, confirmedAt, confirmationExpiresAt];
      const insertTransactionSql = `INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, memo, memo_type, tx_hash, status, claimable_balance_id, request_id, is_encrypted, encrypted_memo, ledger_close_time, fee_breakdown, fee_amount, confirmed_at, confirmation_expires_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`;
      if (type === "claimable_balance") {
        await db.query(
          `WITH inserted_transaction AS (
             ${insertTransactionSql}
             RETURNING id
           )
           INSERT INTO claimable_balances (balance_id, user_id, asset, amount, claimant_wallet, expires_at)
           SELECT $19, $20, $5, $21, $3, $22
           FROM inserted_transaction
           ON CONFLICT (balance_id) DO NOTHING`,
          [...transactionParams, claimableBalanceId, req.user.userId, amount, confirmationExpiresAt],
        );
      } else {
        await db.query(
          `INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, memo, memo_type, tx_hash, status, claimable_balance_id, request_id, is_encrypted, encrypted_memo, ledger_close_time, fee_breakdown, fee_amount, confirmed_at, confirmation_expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          transactionParams,
        );
      }
        await db.query(insertTransactionSql, transactionParams);
      }

      await persistSnapshots(txId, asset, updated_fee_breakdown);

      txResult = { transactionHash, ledger, type, claimableBalanceId, expiresAt, fee_breakdown: updated_fee_breakdown, txStatus };
    });

    if (!lockAcquired) {
      // Lock was held by another request — treat as rate-limited
      return res.status(429).json({
        error: "Too many concurrent payment requests. Please try again.",
        code: "CONCURRENCY_LIMIT",
      });
    }

    await cache.del(`balance:${public_key}`);

    const txCount = await db.query(
      `SELECT COUNT(*) AS cnt FROM transactions WHERE sender_wallet = $1`,
      [public_key],
    );
    if (parseInt(txCount.rows[0].cnt, 10) === 1) {
      creditReferralReward(req.user.userId, txId).catch(() => {});
    }

    enqueueMint({ transactionId: txId, userId: req.user.userId, walletAddress: public_key, amount, asset }).catch((err) => {
      logger.error('Failed to enqueue loyalty mint', { userId: req.user.userId, error: err.message });
    });

    collectPlatformFee(txResult.fee_breakdown, public_key);

    const txData = { id: txId, tx_hash: txResult.transactionHash, ledger: txResult.ledger, amount, asset, sender: public_key, recipient: recipient_address, type: txResult.type };
    webhook.deliver("payment.sent", req.user.userId, txData).catch(() => {});
    if (txResult.type !== "claimable_balance") {
      webhook.deliver("payment.received", req.user.userId, txData).catch(() => {});
    }

    // Fire-and-forget email notifications
    const emailTxData = { amount, asset, senderAddress: public_key, recipientAddress: recipient_address, memo: memo || null, txHash: txResult.transactionHash };
    db.query("SELECT email FROM users WHERE id = $1", [req.user.userId])
      .then(({ rows }) => rows[0] && notify(req.user.userId, 'payment_sent', {
        email: () => sendTransactionEmail(rows[0].email, "sent", emailTxData),
      }))
      .catch(() => {});
    db.query(
      "SELECT u.id, u.email FROM users u JOIN wallets w ON w.user_id = u.id WHERE w.public_key = $1 LIMIT 1",
      [recipientAccountAddress],
    )
      .then(({ rows }) => rows[0] && notify(rows[0].id, 'payment_received', {
        email: () => sendTransactionEmail(rows[0].email, "received", emailTxData),
      }))
      .catch(() => {});

    // Persist in-app notifications
    notify(req.user.userId, 'payment_sent', {
      inbox: { type: 'payment_sent', title: 'Payment Sent', body: `You sent ${amount} ${asset} to ${recipient_address}`, data: emailTxData },
    }).catch(() => {});

    db.query(
      "SELECT u.id AS user_id FROM users u JOIN wallets w ON w.user_id = u.id WHERE w.public_key = $1 LIMIT 1",
      [recipientAccountAddress],
    ).then(({ rows }) => {
      if (rows[0]) {
        notify(rows[0].user_id, 'payment_received', {
          inbox: { type: 'payment_received', title: 'Payment Received', body: `You received ${amount} ${asset}`, data: emailTxData },
        }).catch(() => {});
      }
    }).catch(() => {});

    res.json({
      message: txResult.type === "claimable_balance" ? "Claimable balance created" : "Payment sent successfully",
      transaction: {
        id: txId,
        tx_hash: txResult.transactionHash,
        ledger: txResult.ledger,
        amount,
        asset,
        recipient: recipient_address,
        type: txResult.type,
        claimableBalanceId: txResult.claimableBalanceId,
        claimableBalanceExpiresAt: txResult.expiresAt || null,
        fee_breakdown: txResult.fee_breakdown,
      },
    });
  } catch (err) {
    if (err.tmAlert && public_key) {
      return openPaymentReviewCase(req, res, {
        paymentId: txId,
        senderWallet: public_key,
        recipientWallet: recipient_address,
        amount,
        asset,
      }, err.tmAlert);
    }
    // Do not persist a failed transaction here; let caller decide and avoid
    // creating records when Stellar submission fails during business logic.
    if (err.status === 400 || err.status === 500) {
      webhook.deliver('payment.failed', req.user.userId, { error: err.message }).catch(() => {});
      return res.status(err.status).json({ error: err.message, ...(err.payload || {}) });
    }
    // Issue #243: Insert a failed transaction record when sendPayment throws
    // and the sender wallet is known, to maintain a full audit trail.
    if (public_key) {
      await db.query(
        `INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, tx_hash, status)
         VALUES ($1,$2,$3,$4,$5,$6,'failed')`,
        [txId, public_key, recipient_address || "", amount || "0", asset || "XLM", null],
      ).catch(() => {});
    }

    if (err.status) {
      const failedPayload = { error: err.message };
      if (err.payload?.code) failedPayload.code = err.payload.code;
      webhook.deliver("payment.failed", req.user.userId, failedPayload).catch(() => {});
      return res.status(err.status).json({ error: err.message, ...(err.payload || {}) });
    }
    if (err.response?.data) {
      const extras = err.response.data?.extras;
      webhook.deliver("payment.failed", req.user.userId, { error: "Transaction failed", details: extras }).catch(() => {});
      return res.status(400).json({ error: "Transaction failed", details: extras });
    }
    next(err);
  }
}

const BATCH_PREVIEW_TTL_SECONDS = parseInt(process.env.BATCH_PREVIEW_TTL_SECONDS || "600", 10);
const BATCH_PREVIEW_FEE_DRIFT_PCT = parseFloat(process.env.BATCH_PREVIEW_FEE_DRIFT_PCT || "5");
const BATCH_PREVIEW_TOTAL_DRIFT_PCT = parseFloat(process.env.BATCH_PREVIEW_TOTAL_DRIFT_PCT || "5");
const BATCH_PREVIEW_KEY_PREFIX = "batch_preview:";

function batchPreviewKey(previewId) {
  return `${BATCH_PREVIEW_KEY_PREFIX}${previewId}`;
}

function pctDrift(previous, current) {
  const prev = Number(previous) || 0;
  const curr = Number(current) || 0;
  if (prev === 0) return curr === 0 ? 0 : Infinity;
  return Math.abs(curr - prev) / Math.abs(prev) * 100;
}

/**
 * POST /api/payments/batch/preview
 *
 * Dry-run preview of a batch payment. Performs no state changes: no
 * transactions are inserted, no funds move, no webhooks are delivered.
 * Returns per-row status/issues/fee/net_amount/delivery plus totals and the
 * required sender balance (including fees and account reserves).
 */
async function previewBatchPayment(req, res, next) {
  try {
    const validation = validateBatchPayment(req.body);
    if (!validation.valid) {
      return res.status(400).json({
        error: "Invalid batch payment request",
        code: "VALIDATION_ERROR",
        details: validation.errors,
      });
    }

    const { recipients, memo: rawMemo, memo_type: rawMemoType, asset: rawAsset } = validation.value;
    const asset = rawAsset || "XLM";
    const memo = typeof rawMemo === "string" ? rawMemo.trim() : "";
    const memo_type = memo ? (rawMemoType || "text") : null;

    const wallet = await getWalletForUser(req.user.userId);
    if (!wallet) return res.status(404).json({ error: "Wallet not found" });
    const { public_key } = wallet;

    const totalAmount = recipients.reduce((sum, r) => sum + parseFloat(r.amount), 0);

    // Sender-level checks surfaced as batch-level issues rather than hard failures
    // so the preview can still describe every row.
    const batchIssues = [];
    try {
      await ensureKycIfNeeded(req.user.userId, totalAmount, asset);
    } catch (err) {
      batchIssues.push(err.payload?.code || "KYC_REQUIRED");
    }

    let amlFlagged = false;
    try {
      const amlResult = await amlRescreenForPayment(
        req.user.userId,
        public_key,
        estimateUSDValue(totalAmount, asset),
      );
      amlFlagged = Boolean(amlResult?.caseOpened);
    } catch (_) {
      amlFlagged = true;
    }
    if (amlFlagged) batchIssues.push("AML_REVIEW_REQUIRED");

    let fraudBlocked = false;
    try {
      const fraudCheck = await checkFraud(public_key, totalAmount, asset);
      fraudBlocked = Boolean(fraudCheck?.blocked && fraudCheck.action !== "allow");
    } catch (_) {
      fraudBlocked = true;
    }
    if (fraudBlocked) batchIssues.push("FRAUD_BLOCKED");

    let dailyLimitHit = false;
    try {
      dailyLimitHit = await dailyLimitExceeded(public_key, totalAmount, asset);
    } catch (_) {
      dailyLimitHit = false;
    }
    if (dailyLimitHit) batchIssues.push("DAILY_LIMIT_EXCEEDED");

    // Memo-required lookups (deduplicated, bounded concurrency).
    const memoRequiredByAddress = new Map();
    if (!memo) {
      const memoAddresses = [...new Set(recipients
        .map((recipient) => recipient.recipient_address)
        .filter((address) => address !== public_key))];
      await mapWithConcurrency(memoAddresses, 5, async (address) => {
        try {
          memoRequiredByAddress.set(address, await isMemoRequired(address));
        } catch (_) {
          memoRequiredByAddress.set(address, false);
        }
      });
    }

    // Live sender balances for reserve / funding checks.
    let balances = [];
    try {
      balances = await getBalance(public_key);
    } catch (_) {
      balances = [];
    }
    const assetEntry = balances.find((b) => b.asset === asset);
    const availableBalance = parseFloat(assetEntry?.available_balance ?? assetEntry?.balance ?? "0");
    const xlmEntry = balances.find((b) => b.asset === "XLM");
    const availableXlm = parseFloat(xlmEntry?.available_balance ?? xlmEntry?.balance ?? "0");

    let stellarFeeStroops = null;
    try { stellarFeeStroops = await fetchFee(); } catch (_) { /* non-fatal */ }
    const stellarFeeXlm = stellarFeeStroops != null ? stellarFeeStroops / 1e7 : 0.00001;

    const rows = [];
    let totalFee = 0;
    let totalNet = 0;
    let totalStellarFeeXlm = 0;
    let okCount = 0;
    let warningCount = 0;
    let errorCount = 0;

    for (let index = 0; index < recipients.length; index += 1) {
      const recipient = recipients[index];
      const recipientAddress = recipient.recipient_address;
      const amount = recipient.amount;
      const issues = [];
      let delivery = "payment";
      let fee = 0;
      let netAmount = parseFloat(amount);

      if (recipientAddress === public_key) {
        issues.push("SELF_PAYMENT");
      }

      if (memoRequiredByAddress.get(recipientAddress) && !memo) {
        issues.push("MEMO_REQUIRED");
      }

      try {
        const validationResult = await validateBatchRecipient({ recipientPublicKey: recipientAddress, asset });
        if (validationResult && validationResult.needsClaimableBalance) {
          delivery = "claimable_balance";
          issues.push("CLAIMABLE_BALANCE_REQUIRED");
        }
        if (validationResult && validationResult.hasTrustline === false) {
          issues.push("TRUSTLINE_MISSING");
        }
      } catch (err) {
        issues.push(err.code || "INVALID_RECIPIENT");
      }

      try {
        const feeBreakdown = await buildFeeBreakdown(amount, asset, stellarFeeStroops);
        fee = Number(feeBreakdown.platform_fee_amount ?? feeBreakdown.platform_fee_usdc ?? 0);
        netAmount = Number(feeBreakdown.net_amount ?? feeBreakdown.net_amount_usdc ?? parseFloat(amount) - fee);
      } catch (_) {
        issues.push("FEE_UNAVAILABLE");
      }

      totalFee += fee;
      totalNet += netAmount;
      totalStellarFeeXlm += stellarFeeXlm;

      const hasError = issues.some((code) => [
        "SELF_PAYMENT",
        "MEMO_REQUIRED",
        "INVALID_RECIPIENT",
        "TRUSTLINE_MISSING",
        "FEE_UNAVAILABLE",
      ].includes(code));
      const status = hasError ? "error" : issues.length > 0 ? "warning" : "ok";
      if (status === "error") errorCount += 1;
      else if (status === "warning") warningCount += 1;
      else okCount += 1;

      rows.push({
        index,
        recipient_address: recipientAddress,
        amount,
        status,
        issues,
        fee,
        net_amount: netAmount,
        delivery,
      });
    }

    // Required balance: gross amount + platform fees + Stellar network fees
    // + account reserves (base reserve + one entry per claimable balance).
    const claimableCount = rows.filter((row) => row.delivery === "claimable_balance").length;
    const baseReserveXlm = 1; // 2 * base reserve (0.5 XLM each) for the account itself
    const claimableReserveXlm = claimableCount * 0.5;
    const requiredAssetBalance = totalAmount + totalFee;
    const requiredXlmBalance = totalStellarFeeXlm + baseReserveXlm + claimableReserveXlm;

    const insufficientAsset = asset !== "XLM" && availableBalance < requiredAssetBalance;
    const insufficientXlm = availableXlm < requiredXlmBalance;
    if (insufficientAsset || (asset === "XLM" && availableBalance < requiredAssetBalance + requiredXlmBalance)) {
      batchIssues.push("INSUFFICIENT_BALANCE");
    }

    const previewId = uuidv4();
    const snapshot = {
      preview_id: previewId,
      user_id: req.user.userId,
      sender_wallet: public_key,
      asset,
      memo: memo || null,
      memo_type,
      recipient_count: recipients.length,
      total_amount: totalAmount,
      total_fee: totalFee,
      total_net: totalNet,
      required_asset_balance: requiredAssetBalance,
      required_xlm_balance: requiredXlmBalance,
      rows: rows.map((row) => ({
        index: row.index,
        recipient_address: row.recipient_address,
        amount: row.amount,
        fee: row.fee,
        net_amount: row.net_amount,
        delivery: row.delivery,
        status: row.status,
      })),
      created_at: new Date().toISOString(),
    };
    await cache.set(batchPreviewKey(previewId), snapshot, BATCH_PREVIEW_TTL_SECONDS);

    return res.json({
      preview_id: previewId,
      expires_in_seconds: BATCH_PREVIEW_TTL_SECONDS,
      asset,
      rows,
      totals: {
        total: recipients.length,
        ok: okCount,
        warning: warningCount,
        error: errorCount,
        total_amount: totalAmount,
        total_fee: totalFee,
        total_net: totalNet,
        total_stellar_fee_xlm: totalStellarFeeXlm,
      },
      required_balance: {
        asset,
        asset_amount: requiredAssetBalance,
        xlm_amount: requiredXlmBalance,
        available_asset: availableBalance,
        available_xlm: availableXlm,
        sufficient: !insufficientAsset && !insufficientXlm,
      },
      issues: batchIssues,
    });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, ...(err.payload || {}) });
    next(err);
  }
}

async function sendBatch(req, res, next) {
  let public_key;
  let memo;
  let memo_type;
  let asset;

  try {
    const validation = validateBatchPayment(req.body);
    if (!validation.valid) {
      return res.status(400).json({
        error: "Invalid batch payment request",
        code: "VALIDATION_ERROR",
        details: validation.errors,
      });
    }

    const { recipients, memo: rawMemo, memo_type: rawMemoType, preview_id: previewId } = validation.value;
    asset = validation.value.asset || "XLM";
    memo = typeof rawMemo === "string" ? rawMemo.trim() : "";
    memo_type = memo ? (rawMemoType || "text") : null;

    const totalAmount = recipients.reduce((sum, r) => sum + parseFloat(r.amount), 0);

    // If a preview_id was supplied, verify the snapshot is still valid and that
    // conditions have not drifted materially since the preview was generated.
    if (previewId) {
      const snapshot = await cache.get(batchPreviewKey(previewId));
      if (!snapshot) {
        return res.status(409).json({
          error: "Preview has expired or is unknown. Please re-run the preview.",
          code: "PREVIEW_EXPIRED",
        });
      }
      if (snapshot.user_id !== req.user.userId) {
        return res.status(409).json({
          error: "Preview does not belong to this user.",
          code: "PREVIEW_MISMATCH",
        });
      }
      if (snapshot.asset !== asset || snapshot.recipient_count !== recipients.length) {
        return res.status(409).json({
          error: "Batch contents changed since preview. Please re-run the preview.",
          code: "PREVIEW_STALE",
        });
      }
      const totalDrift = pctDrift(snapshot.total_amount, totalAmount);
      if (totalDrift > BATCH_PREVIEW_TOTAL_DRIFT_PCT) {
        return res.status(409).json({
          error: "Batch total changed significantly since preview. Please re-run the preview.",
          code: "PREVIEW_STALE",
          drift_pct: totalDrift,
        });
      }

      let currentFeeTotal = 0;
      for (const recipient of recipients) {
        try {
          const feeBreakdown = await buildFeeBreakdown(recipient.amount, asset);
          currentFeeTotal += Number(feeBreakdown.platform_fee_amount ?? feeBreakdown.platform_fee_usdc ?? 0);
        } catch (_) {
          currentFeeTotal += 0;
        }
      }
      const feeDrift = pctDrift(snapshot.total_fee, currentFeeTotal);
      if (feeDrift > BATCH_PREVIEW_FEE_DRIFT_PCT) {
        return res.status(409).json({
          error: "Fee conditions changed significantly since preview. Please re-run the preview.",
          code: "PREVIEW_FEE_CHANGED",
          drift_pct: feeDrift,
        });
      }
    }

    await ensureKycIfNeeded(req.user.userId, totalAmount, asset);

    const wallet = await getWalletForUser(req.user.userId);
    if (!wallet) return res.status(404).json({ error: "Wallet not found" });

    ({ public_key } = wallet);
    const { encrypted_secret_key } = wallet;

    // AML re-screen for high-value batches — fail closed when screening is unavailable
    await amlRescreenForPayment(req.user.userId, public_key, estimateUSDValue(totalAmount, asset));

    const memoRequiredByAddress = new Map();
    if (!memo) {
      const memoAddresses = [...new Set(recipients
        .map((recipient) => recipient.recipient_address)
        .filter((address) => address !== public_key))];
      await mapWithConcurrency(memoAddresses, 5, async (address) => {
        memoRequiredByAddress.set(address, await isMemoRequired(address));
      });
    }

    const lockKey = `daily_limit:${public_key}`;
    const lockAcquired = await withLock(lockKey, 10, async () => {
      await checkPaymentPreflight(public_key, totalAmount, asset);
      await checkSufficientBalance(public_key, totalAmount, asset);

    const results = [];
    const validRecipients = [];

    for (let index = 0; index < recipients.length; index += 1) {
      const recipient = recipients[index];
      const recipientAddress = recipient.recipient_address;
      const amount = recipient.amount;

      if (recipientAddress === public_key) {
        results.push({ index, recipient_address: recipientAddress, amount, status: "failed", error: "Cannot send payment to your own wallet" });
        continue;
      }

      if (memoRequiredByAddress.get(recipientAddress) && !memo) {
        results.push({ index, recipient_address: recipientAddress, amount, status: "failed", error: "This address requires a memo.", code: "MEMO_REQUIRED" });
        continue;
      }

      try {
        await validateBatchRecipient({ recipientPublicKey: recipientAddress, asset });
        const fee_breakdown = await buildFeeBreakdown(amount, asset);
        results.push({ index, recipient_address: recipientAddress, amount, status: "pending", fee_breakdown });
        validRecipients.push({ index, recipientPublicKey: recipientAddress, amount: fee_breakdown.net_amount, fee_breakdown });
      } catch (err) {
        results.push({ index, recipient_address: recipientAddress, amount, status: "failed", error: err.message });
      }
    }

    if (validRecipients.length === 0) {
      await Promise.all(results.map((result) => insertTransactionRecord({
        sender_wallet: public_key, recipient_wallet: result.recipient_address,
        amount: result.amount, asset, memo: memo || null, memo_type, status: "failed",
      })));
      return res.status(400).json({
        message: "No valid recipients were submitted",
        summary: { total: recipients.length, submitted: 0, successful: 0, failed: results.length },
        results,
      });
    }

    try {
      const { transactionHash, ledger, operationCount } = await sendBatchPayment({
        senderPublicKey: public_key, encryptedSecretKey: encrypted_secret_key,
        recipients: validRecipients, asset, memo: memo || undefined, memoType: memo ? memo_type : undefined,
      });

      await Promise.all(results.map(async (result) => {
        const isSubmitted = result.status === "pending";
        if (isSubmitted) { result.status = "success"; result.tx_hash = transactionHash; result.ledger = ledger; }
        const txId = await insertTransactionRecord({
          sender_wallet: public_key, recipient_wallet: result.recipient_address,
          amount: result.amount, asset, memo: memo || null, memo_type,
          tx_hash: result.tx_hash || null, status: result.status === "success" ? "completed" : "failed",
          fee_amount: result.status === "success" ? result.fee_breakdown.platform_fee_amount : 0,
          fee_breakdown: result.status === "success" ? result.fee_breakdown : null,
        });
        result.id = txId;
        if (result.status === "success") {
          const txData = { id: txId, tx_hash: transactionHash, ledger, amount: result.amount, asset, sender: public_key, recipient: result.recipient_address, type: "payment" };
          webhook.deliver("payment.sent", req.user.userId, txData).catch(() => {});
          webhook.deliver("payment.received", req.user.userId, txData).catch(() => {});
        }
      }));

      const batchFeeTotal = validRecipients.reduce((total, recipient) => total + recipient.fee_breakdown.platform_fee_amount, 0);
      collectPlatformFee({ asset, platform_fee_amount: batchFeeTotal }, public_key);

      await cache.del(`balance:${public_key}`);
      return res.json({
        message: "Batch payment submitted successfully",
        transaction: { tx_hash: transactionHash, ledger, asset, operation_count: operationCount },
        summary: { total: recipients.length, submitted: validRecipients.length, successful: validRecipients.length, failed: results.length - validRecipients.length },
        results,
      });
    } catch (err) {
      await Promise.all(results.map(async (result) => {
        if (result.status === "pending") {
          result.status = "failed";
          result.error = err.response?.data ? "Transaction failed" : err.message;
          if (err.response?.data?.extras) result.details = err.response.data.extras;
        }
        const txId = await insertTransactionRecord({
          sender_wallet: public_key, recipient_wallet: result.recipient_address,
          amount: result.amount, asset, memo: memo || null, memo_type, status: "failed",
        });
        result.id = txId;
      }));
      const statusCode = err.status || (err.response?.data ? 400 : 500);
      return res.status(statusCode).json({
        error: err.response?.data ? "Batch transaction failed" : err.message,
        details: err.response?.data?.extras,
        summary: { total: recipients.length, submitted: validRecipients.length, successful: 0, failed: results.length },
        results,
      });
    }
    });

    if (!lockAcquired) {
      return res.status(429).json({
        error: "Too many concurrent payment requests. Please try again.",
        code: "CONCURRENCY_LIMIT",
      });
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, ...(err.payload || {}) });
    next(err);
  }
}

const HISTORY_STATUSES = ["pending", "confirming", "completed", "failed", "pending_claim", "cancelled"];

// Parse a comma-separated status filter; returns null when absent, false when invalid.
function parseStatusFilter(raw) {
  if (raw == null || String(raw).trim() === "") return null;
  const values = [...new Set(String(raw).split(",").map((v) => v.trim()).filter(Boolean))];
  if (!values.length || values.some((v) => !HISTORY_STATUSES.includes(v))) return false;
  return values;
}

async function history(req, res, next) {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const cursorValue = req.query.cursor;
    const cursor = cursorValue == null ? null : decodeHistoryCursor(cursorValue);
    if (cursorValue != null && !cursor) return res.status(400).json({ error: "Invalid cursor" });

    const walletId = req.query.wallet_id || null;
    if (walletId && (typeof walletId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(walletId))) {
      return res.status(400).json({ error: "Invalid wallet_id" });
    }

    let fromBound = null;
    let toBound = null;
    if (req.query.from != null && String(req.query.from).trim() !== "") {
      fromBound = parseHistoryFrom(req.query.from);
      if (!fromBound) return res.status(400).json({ error: "Invalid from date; use ISO 8601 (e.g. YYYY-MM-DD)" });
    }
    if (req.query.to != null && String(req.query.to).trim() !== "") {
      toBound = parseHistoryTo(req.query.to);
      if (!toBound) return res.status(400).json({ error: "Invalid to date; use ISO 8601 (e.g. YYYY-MM-DD)" });
    }
    if (fromBound && toBound && fromBound.getTime() > toBound.getTime()) {
      return res.status(400).json({ error: "from must be before or equal to to" });
    }

    // Issue #244: enforce maximum date range of 366 days
    const rangeError = validateDateRange(fromBound, toBound);
    if (rangeError) {
      return res.status(400).json({ error: rangeError });
    }

    let assetFilter = null;
    if (req.query.asset != null && String(req.query.asset).trim() !== "") {
      assetFilter = normalizeAsset(req.query.asset);
      if (!assetFilter) return res.status(400).json({ error: "Invalid asset filter" });
    }

    const statusFilter = parseStatusFilter(req.query.status);
    if (statusFilter === false) {
      return res.status(400).json({ error: `Invalid status value. Must be one of: ${HISTORY_STATUSES.join(", ")}` });
    }

    const walletResult = walletId
      ? await db.query("SELECT public_key FROM wallets WHERE user_id = $1 AND id = $2", [req.user.userId, walletId])
      : await db.query(
        "SELECT public_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1",
        [req.user.userId],
      );
    if (!walletResult.rows[0]) return res.status(404).json({ error: "Wallet not found" });

    const { public_key } = walletResult.rows[0];

    const direction = req.query.direction || "all";
    let directionCondition;
    if (direction === "sent") {
      directionCondition = "sender_wallet = $1";
    } else if (direction === "received") {
      directionCondition = "recipient_wallet = $1";
    } else {
      directionCondition = "(sender_wallet = $1 OR recipient_wallet = $1)";
    }

    const conditions = [directionCondition];
    const baseParams = [public_key];

    if (cursor) {
      conditions.push(`(created_at, id) < ($${baseParams.length + 1}::timestamptz, $${baseParams.length + 2}::uuid)`);
      baseParams.push(cursor.created_at, cursor.id);
    }
    if (fromBound) {
      conditions.push(`created_at >= $${baseParams.length + 1}`);
      baseParams.push(fromBound);
    }
    if (toBound) {
      conditions.push(`created_at <= $${baseParams.length + 1}`);
      baseParams.push(toBound);
    }
    if (assetFilter) {
      conditions.push(`asset = $${baseParams.length + 1}`);
      baseParams.push(assetFilter);
    }
    if (statusFilter) {
      conditions.push(`status = ANY($${baseParams.length + 1})`);
      baseParams.push(statusFilter);
    }
    const whereClause = conditions.join(" AND ");

      const listSql = `SELECT id, sender_wallet, recipient_wallet, amount, asset, memo, memo_type, tx_hash, status, created_at, created_at::text AS cursor_created_at, ledger_close_time, fee_breakdown, fx_snapshot, fee_snapshot
         FROM transactions
         WHERE ${whereClause}
         ORDER BY created_at DESC, id DESC LIMIT $${baseParams.length + 1}`;

    const result = await db.query(listSql, [...baseParams, limit + 1]);

    const rows = result.rows;
    const hasMore = rows.length > limit;
    const displayFiat = String(req.query.fiat || "USD").toUpperCase();
    const transactions = rows.slice(0, limit).map(({ cursor_created_at, ...tx }) => ({
      ...tx,
      direction: tx.sender_wallet === public_key ? "sent" : "received",
      // BE-227: fiat value at send time; null => "rate unavailable"
      fiat_value_at_send: fiatValueAtSend(tx, displayFiat),
      fiat_currency: displayFiat,
    }));

    const lastRow = rows[limit - 1];
    const next_cursor = hasMore
      ? encodeHistoryCursor(lastRow.cursor_created_at || lastRow.created_at, lastRow.id)
      : null;
    res.json({ transactions, next_cursor, has_more: hasMore });
  } catch (err) {
    next(err);
  }
}

async function findPath(req, res, next) {
  try {
    const { source_asset, source_amount, destination_asset, recipient_address } = req.body;
    const result = await findPaymentPath(source_asset, source_amount, destination_asset, recipient_address);
    if (!result) return res.status(404).json({ error: "No conversion path found between these assets" });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

async function sendPath(req, res, next) {
  const txId = uuidv4();
  let public_key, recipient_address, source_amount, source_asset;
  try {
    ({
      recipient_address,
      source_asset = "XLM",
      source_amount,
      destination_asset,
      destination_min_amount,
      path = [],
      memo,
      encrypt_memo = false,
    } = req.body);

    let memoStr = typeof memo === "string" ? memo.trim() : "";
    let is_encrypted = false;
    let encrypted_memo = null;
    const recipientAccountAddress = baseAccountAddress(recipient_address);

    if (encrypt_memo && memoStr) {
      // Issue #1163: Validate encrypted memo length
      const { encryptMemo } = require("../utils/encryption");
      encrypted_memo = encryptMemo(memoStr, recipientAccountAddress);
      const encryptedBytes = Buffer.byteLength(encrypted_memo, 'utf8');
      if (encryptedBytes > 28) {
        return res.status(400).json({
          error: `Encrypted memo is too long (${encryptedBytes} bytes). Stellar text memos are limited to 28 bytes. ` +
                 `Use a shorter memo or disable encryption.`
        });
      }
      memoStr = encrypted_memo;
      is_encrypted = true;
    }

    const { wallet_id: sendWalletId } = req.body;
    const pathWalletQuery = sendWalletId
      ? { text: "SELECT public_key, encrypted_secret_key FROM wallets WHERE id = $1 AND user_id = $2", values: [sendWalletId, req.user.userId] }
      : { text: "SELECT public_key, encrypted_secret_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1", values: [req.user.userId] };
    const walletResult = await db.query(pathWalletQuery.text, pathWalletQuery.values);
    if (!walletResult.rows[0]) return res.status(404).json({ error: "Wallet not found" });

    ({ public_key } = walletResult.rows[0]);
    const { encrypted_secret_key } = walletResult.rows[0];

    if (recipientAccountAddress === public_key) return res.status(400).json({ error: "Cannot send payment to your own wallet" });

    const estimatedUSD = estimateUSDValue(source_amount, source_asset);
    const corridor = await loadCorridorForPayment(req.user.userId, recipient_address, source_amount, source_asset);
    if (corridor && !corridor.allowed_assets.includes(String(destination_asset).toUpperCase())) {
      return res.status(403).json({
        error: `Asset ${destination_asset} is not allowed for this payment corridor.`,
        code: 'CORRIDOR_ASSET_NOT_ALLOWED',
        allowed_assets: corridor.allowed_assets,
      });
    }
    await ensureKycIfNeeded(req.user.userId, source_amount, source_asset, corridor);
    const phoneThreshold = corridor && corridor.phone_verification_threshold_usd != null
      ? Number(corridor.phone_verification_threshold_usd)
      : PHONE_VERIFICATION_THRESHOLD_USD;
    const kycThreshold = corridor && corridor.kyc_threshold_usd != null
      ? Number(corridor.kyc_threshold_usd)
      : KYC_THRESHOLD_USD;
    if (estimatedUSD >= phoneThreshold) {
      const userResult = await db.query("SELECT kyc_status, phone_verified FROM users WHERE id = $1", [req.user.userId]);
      const { kyc_status: kycStatus, phone_verified: phoneVerified } = userResult.rows[0] || {};
      if (!phoneVerified) {
        return res.status(403).json({ error: `Phone verification required for transactions above $${phoneThreshold} USD equivalent.`, phone_verified: false, code: "PHONE_VERIFICATION_REQUIRED" });
      }
      if (estimatedUSD >= kycThreshold && kycStatus !== "verified") {
        const code = kycStatus === "expired" ? "KYC_EXPIRED" : "KYC_REQUIRED";
        const message = kycStatus === "expired"
          ? "Your identity document has expired. Please re-verify to continue."
          : `KYC verification required for transactions above $${kycThreshold} USD equivalent.`;
        return res.status(403).json({ error: message, kyc_status: kycStatus || "unverified", code });
      }
    }

    const amlResult = await amlRescreenForPayment(req.user.userId, public_key, estimatedUSD, {
      paymentId: txId,
      senderWallet: public_key,
      recipientWallet: recipient_address,
      amount: source_amount,
      asset: source_asset,
    });
    if (amlResult?.caseOpened) {
      return res.status(202).json({
        code: 'PAYMENT_HELD_FOR_REVIEW',
        status: 'pending_review',
        case_id: amlResult.case.id,
        sla_due_at: amlResult.case.sla_due_at,
        message: 'Payment is held pending compliance review.',
      });
    }

    if (await isMemoRequired(recipientAccountAddress) && !memoStr) {
      return res.status(422).json({ error: 'This address requires a memo to route your payment correctly.', code: 'MEMO_REQUIRED' });
    }
    await checkPaymentPreflight(public_key, source_amount, source_asset, corridor);

    // Balance check — fail fast with a clear message before hitting Stellar
    await checkSufficientBalance(public_key, source_amount, source_asset);

    const fee_breakdown = await buildFeeBreakdown(source_amount, source_asset);
    const { transactionHash, ledger, successful, maxTime } = await sendPathPayment({
      senderPublicKey: public_key, encryptedSecretKey: encrypted_secret_key,
      recipientPublicKey: recipient_address, sourceAsset: source_asset, sourceAmount: fee_breakdown.net_amount,
      destinationAsset: destination_asset, destinationMinAmount: destination_min_amount, path, memo: memoStr,
    }, req.logger);

    const txStatus = successful === false ? "failed" : "completed";
    const confirmationExpiresAt = maxTime ? new Date(Number(maxTime) * 1000) : null;
    await db.query(
      `INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, memo, tx_hash, status, request_id, is_encrypted, encrypted_memo, confirmed_at, confirmation_expires_at, fee_amount, fee_breakdown)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [txId, public_key, recipient_address, source_amount, source_asset, memoStr || null, transactionHash, txStatus, req.requestId, is_encrypted, encrypted_memo, new Date(), confirmationExpiresAt, fee_breakdown.platform_fee_amount, JSON.stringify(fee_breakdown)],
    );
    await persistSnapshots(txId, source_asset);
    collectPlatformFee(fee_breakdown, public_key);

    // Invalidate sender's cached balance after successful path payment
    await cache.del(`balance:${public_key}`);

    const txData = { id: txId, tx_hash: transactionHash, ledger, source_amount, source_asset, destination_asset, sender: public_key, recipient: recipient_address };
    webhook.deliver("payment.sent", req.user.userId, txData).catch(() => {});
    webhook.deliver("payment.received", req.user.userId, txData).catch(() => {});

    res.json({
      message: "Path payment sent successfully",
      transaction: { id: txId, tx_hash: transactionHash, ledger, source_amount, source_asset, destination_asset, recipient: recipient_address, status: txStatus },
    });
  } catch (err) {
    if (err.tmAlert && public_key) {
      return openPaymentReviewCase(req, res, {
        paymentId: txId,
        senderWallet: public_key,
        recipientWallet: recipient_address,
        amount: source_amount,
        asset: source_asset,
      }, err.tmAlert);
    }
    if (public_key) {
      await db.query(
        `INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, memo, tx_hash, status, request_id, is_encrypted, encrypted_memo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'failed',$8,$9,$10)`,
        [txId, public_key, recipient_address || "", source_amount || "0", source_asset || "XLM", null, null, req.requestId, false, null],
      ).catch(() => {});
    }
    if (err.status === 400 || err.status === 500) return res.status(err.status).json({ error: err.message });
    if (err.response?.data) return res.status(400).json({ error: "Path payment failed", details: err.response.data?.extras });
    next(err);
  }
}

async function findReceivePathHandler(req, res, next) {
  try {
    const { source_asset, destination_asset, destination_amount, recipient_address } = req.body;
    const result = await findReceivePath(source_asset, destination_asset, destination_amount, recipient_address);
    if (!result) return res.status(404).json({ error: "No conversion path found between these assets" });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

async function sendStrictReceivePath(req, res, next) {
  const txId = uuidv4();
  let public_key, recipient_address, source_max_amount, source_asset;
  try {
    ({
      recipient_address, source_asset = "XLM", source_max_amount,
      destination_asset, destination_amount, path = [], memo, encrypt_memo = false,
    } = req.body);

    let memoStr = typeof memo === "string" ? memo.trim() : "";
    let is_encrypted = false;
    let encrypted_memo = null;
    const recipientAccountAddress = baseAccountAddress(recipient_address);

    if (encrypt_memo && memoStr) {
      // Issue #1163: Validate encrypted memo length
      const { encryptMemo } = require("../utils/encryption");
      encrypted_memo = encryptMemo(memoStr, recipientAccountAddress);
      const encryptedBytes = Buffer.byteLength(encrypted_memo, 'utf8');
      if (encryptedBytes > 28) {
        return res.status(400).json({
          error: `Encrypted memo is too long (${encryptedBytes} bytes). Stellar text memos are limited to 28 bytes. ` +
                 `Use a shorter memo or disable encryption.`
        });
      }
      memoStr = encrypted_memo;
      is_encrypted = true;
    }

    const { wallet_id: sendWalletId } = req.body;
    const walletQuery = sendWalletId
      ? { text: "SELECT public_key, encrypted_secret_key FROM wallets WHERE id = $1 AND user_id = $2", values: [sendWalletId, req.user.userId] }
      : { text: "SELECT public_key, encrypted_secret_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1", values: [req.user.userId] };
    const walletResult = await db.query(walletQuery.text, walletQuery.values);
    if (!walletResult.rows[0]) return res.status(404).json({ error: "Wallet not found" });

    ({ public_key } = walletResult.rows[0]);
    const { encrypted_secret_key } = walletResult.rows[0];

    if (recipientAccountAddress === public_key) return res.status(400).json({ error: "Cannot send payment to your own wallet" });

    const estimatedUSD = estimateUSDValue(source_max_amount, source_asset);
    const corridor = await loadCorridorForPayment(req.user.userId, recipient_address, source_max_amount, source_asset);
    await ensureKycIfNeeded(req.user.userId, source_max_amount, source_asset, corridor);
    const phoneThreshold = corridor && corridor.phone_verification_threshold_usd != null
      ? Number(corridor.phone_verification_threshold_usd)
      : PHONE_VERIFICATION_THRESHOLD_USD;
    if (estimatedUSD >= phoneThreshold) {
      const { rows } = await db.query("SELECT kyc_status, phone_verified FROM users WHERE id = $1", [req.user.userId]);
      if (!rows[0]?.phone_verified) {
        return res.status(403).json({ error: `Phone verification required for transactions above $${phoneThreshold} USD equivalent.`, code: 'PHONE_VERIFICATION_REQUIRED' });
      }
    }

    const amlResult = await amlRescreenForPayment(req.user.userId, public_key, estimatedUSD, {
      paymentId: txId, senderWallet: public_key, recipientWallet: recipient_address,
      amount: source_max_amount, asset: source_asset,
    });
    if (amlResult?.caseOpened) {
      return res.status(202).json({ code: 'PAYMENT_HELD_FOR_REVIEW', status: 'pending_review', case_id: amlResult.case.id, sla_due_at: amlResult.case.sla_due_at });
    }
    if (!corridor?.allowed_assets?.includes(String(destination_asset).toUpperCase()) && corridor) {
      return res.status(403).json({ error: `Asset ${destination_asset} is not allowed for this payment corridor.`, code: 'CORRIDOR_ASSET_NOT_ALLOWED' });
    }
    await checkPaymentPreflight(public_key, source_max_amount, source_asset, corridor);

    const fee_breakdown = await buildFeeBreakdown(destination_amount, destination_asset);
    const { transactionHash, ledger, successful, maxTime } = await sendStrictReceivePathPayment({
      senderPublicKey: public_key, encryptedSecretKey: encrypted_secret_key,
      recipientPublicKey: recipient_address, sourceAsset: source_asset, sourceMaxAmount: source_max_amount,
      destinationAsset: destination_asset, destinationAmount: fee_breakdown.net_amount, path, memo: memoStr,
    });

    const txStatus = successful === false ? "failed" : "completed";
    const confirmationExpiresAt = maxTime ? new Date(Number(maxTime) * 1000) : null;
    await db.query(
      `INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, memo, tx_hash, status, request_id, is_encrypted, encrypted_memo, confirmed_at, confirmation_expires_at, fee_amount, fee_breakdown)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [txId, public_key, recipient_address, destination_amount, destination_asset, memoStr || null, transactionHash, txStatus, req.requestId, is_encrypted, encrypted_memo, new Date(), confirmationExpiresAt, fee_breakdown.platform_fee_amount, JSON.stringify(fee_breakdown)],
    );
    await persistSnapshots(txId, destination_asset);
    collectPlatformFee(fee_breakdown, public_key);

    const txData = { id: txId, tx_hash: transactionHash, ledger, destination_amount, destination_asset, sender: public_key, recipient: recipient_address };
    webhook.deliver("payment.sent", req.user.userId, txData).catch(() => {});
    webhook.deliver("payment.received", req.user.userId, txData).catch(() => {});

    res.json({
      message: "Strict receive path payment sent successfully",
      transaction: { id: txId, tx_hash: transactionHash, ledger, destination_amount, destination_asset, recipient: recipient_address, status: txStatus },
    });
  } catch (err) {
    if (err.tmAlert && public_key) {
      return openPaymentReviewCase(req, res, {
        paymentId: txId, senderWallet: public_key, recipientWallet: recipient_address,
        amount: source_max_amount, asset: source_asset,
      }, err.tmAlert);
    }
    if (public_key) {
      await db.query(
        `INSERT INTO transactions (id, sender_wallet, recipient_wallet, amount, asset, memo, tx_hash, status, request_id, is_encrypted, encrypted_memo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'failed',$8,$9,$10)`,
        [txId, public_key, recipient_address || "", "0", source_asset || "XLM", null, null, req.requestId, false, null],
      ).catch(() => {});
    }
    if (err.status === 400 || err.status === 500) return res.status(err.status).json({ error: err.message });
    if (err.response?.data) return res.status(400).json({ error: "Strict receive path payment failed", details: err.response.data?.extras });
    next(err);
  }
}

const EXPORT_ROW_LIMIT = parseInt(process.env.EXPORT_ROW_LIMIT || "1000000", 10);
const EXPORT_BATCH_SIZE = 500;

// FE-206: fiat value of an XLM transaction at the rate captured when it was sent.
const SNAPSHOT_CURRENCIES = ["USD", "NGN", "GHS", "KES"];
function snapshotFiatColumns(tx, currency) {
  const rate = Number(tx.fx_snapshot?.rates?.[currency]);
  if (tx.asset !== "XLM" || !Number.isFinite(rate)) {
    return { fiat_currency: currency, fiat_value_at_send_time: "", fx_rate_at_send_time: "" };
  }
  return {
    fiat_currency: currency,
    fiat_value_at_send_time: (parseFloat(tx.amount) * rate).toFixed(2),
    fx_rate_at_send_time: rate,
  };
}

async function exportCSV(req, res, next) {
  let client;
  try {
    const walletResult = await db.query(
      "SELECT public_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1",
      [req.user.userId],
    );
    if (!walletResult.rows[0]) return res.status(404).json({ error: "Wallet not found" });

    const { public_key } = walletResult.rows[0];

    const statusFilter = parseStatusFilter(req.query.status);
    if (statusFilter === false) {
      return res.status(400).json({ error: `Invalid status value. Must be one of: ${HISTORY_STATUSES.join(", ")}` });
    }

    const sanitize = (s) => s.replace(/[^0-9a-zA-Z_\-]/g, "");
    let filename;
    if (req.query.from || req.query.to) {
      const from = sanitize((req.query.from || "").slice(0, 10));
      const to = sanitize((req.query.to || "").slice(0, 10));
      filename = `transactions_${from}_to_${to}.csv`;
    } else {
      const today = new Date().toISOString().slice(0, 10);
      filename = `transactions_exported_${today}.csv`;
    }

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

    const fiatCurrency = SNAPSHOT_CURRENCIES.includes(String(req.query.currency || "").toUpperCase())
      ? String(req.query.currency).toUpperCase()
      : "USD";
    const stringifier = stringifyStream({
      header: true,
      columns: ["date", "direction", "amount", "asset", "recipient_or_sender", "memo", "tx_hash", "status", "fiat_currency", "fiat_value_at_send_time", "fx_rate_at_send_time"],
      columns: ["date", "direction", "amount", "asset", "recipient_or_sender", "memo", "tx_hash", "status", "usd_value_at_send", "fx_rate_usd", "platform_fee", "network_fee_xlm"],
    });
    stringifier.pipe(res);

    client = await db.pool.connect();
    const cursorName = `export_cursor_${Date.now()}`;

    const params = [public_key];
    let filters = "";
    if (req.query.from)      { params.push(req.query.from);   filters += ` AND created_at >= $${params.length}`; }
    if (req.query.to)        { params.push(req.query.to);     filters += ` AND created_at <= $${params.length}`; }
    if (statusFilter)        { params.push(statusFilter);     filters += ` AND status = ANY($${params.length})`; }
    if (req.query.direction === "sent")     filters += " AND sender_wallet = $1";
    else if (req.query.direction === "received") filters += " AND recipient_wallet = $1";

    await client.query("BEGIN");
    await client.query(
      `DECLARE ${cursorName} CURSOR FOR
       SELECT created_at, sender_wallet, recipient_wallet, amount, asset, memo, tx_hash, status, fx_snapshot
       SELECT created_at, sender_wallet, recipient_wallet, amount, asset, memo, tx_hash, status, fx_snapshot, fee_snapshot
       FROM transactions
       WHERE (sender_wallet = $1 OR recipient_wallet = $1)${filters}
       ORDER BY created_at DESC
       LIMIT ${EXPORT_ROW_LIMIT}`,
      params,
    );

    while (true) {
      const batch = await client.query(`FETCH ${EXPORT_BATCH_SIZE} FROM ${cursorName}`);
      if (batch.rows.length === 0) break;
      for (const tx of batch.rows) {
        const ok = stringifier.write({
          date: new Date(tx.created_at).toISOString(),
          direction: tx.sender_wallet === public_key ? "sent" : "received",
          amount: tx.amount,
          asset: tx.asset,
          recipient_or_sender: tx.sender_wallet === public_key ? tx.recipient_wallet : tx.sender_wallet,
          memo: tx.memo || "",
          tx_hash: tx.tx_hash || "",
          status: tx.status,
          ...snapshotFiatColumns(tx, fiatCurrency),
          usd_value_at_send: fiatValueAtSend(tx, "USD") ?? "rate unavailable",
          fx_rate_usd: tx.fx_snapshot?.rates?.USD ?? "",
          platform_fee: tx.fee_snapshot?.platform_fee_usdc ?? "",
          network_fee_xlm: tx.fee_snapshot?.stellar_base_fee_xlm ?? "",
        });
        if (!ok) await new Promise((resolve) => stringifier.once("drain", resolve));
      }
    }

    await client.query(`CLOSE ${cursorName}`);
    await client.query("COMMIT");
  } catch (err) {
    logger.error("CSV export cursor error", { error: err.message });
    try { if (client) await client.query("ROLLBACK"); } catch (_) {}
    // Append error sentinel row if headers already sent, otherwise pass to next()
    if (res.headersSent) {
      try {
        // stringifier may already be ended; ignore errors
        res.write('\n"' + new Date().toISOString() + '","ERROR","","","","ERROR: Export interrupted. Please retry.","","error"\n');
        res.end();
      } catch (_) {}
    } else {
      next(err);
    }
  } finally {
    if (client) { client.release(); }
  }
}

/**
 * GET /api/payments/:id
 * Returns a single payment record for the authenticated user, including fee_breakdown.
 */
async function getPaymentById(req, res, next) {
  try {
    const walletResult = await db.query(
      "SELECT public_key FROM wallets WHERE user_id = $1",
      [req.user.userId],
    );
    const publicKeys = walletResult.rows.map((r) => r.public_key);
    if (publicKeys.length === 0) return res.status(404).json({ error: "Wallet not found" });

    const result = await db.query(
      `SELECT id, sender_wallet, recipient_wallet, amount, asset, memo, memo_type,
              tx_hash, status, created_at, ledger_close_time, fee_breakdown, fx_snapshot
              tx_hash, status, created_at, ledger_close_time, fee_breakdown, fx_snapshot, fee_snapshot
       FROM transactions
       WHERE id = $1 AND (sender_wallet = ANY($2) OR recipient_wallet = ANY($2))`,
      [req.params.id, publicKeys],
    );
    if (!result.rows[0]) return res.status(404).json({ error: "Payment not found" });

    const tx = result.rows[0];
    res.json({
      ...tx,
      direction: publicKeys.includes(tx.sender_wallet) ? "sent" : "received",
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/payments/:id/cancel
 *
 * Cancel a pending escrow payment and trigger the on-chain Soroban cancel_escrow
 * function to release funds back to the sender.
 *
 * Acceptance criteria:
 *  - status must be 'pending' and expires_at < NOW() (48-hour lock elapsed).
 *  - Returns 403 CANCEL_TOO_EARLY if the window has not elapsed.
 *  - Calls Soroban cancel_escrow(escrow_id), signed by the backend service account.
 *  - DB is updated to status:'cancelled', cancelled_at:NOW() ONLY after on-chain confirmation.
 *  - If on-chain fails, DB is NOT updated.
 *  - Sender is notified via email.
 *  - Event is written to the audit log.
 */
async function cancelPendingEscrow(req, res, next) {
  try {
    const { id } = req.params;

    // 1. Load the escrow record from agent_escrows
    const escrowResult = await db.query(
      "SELECT * FROM agent_escrows WHERE id = $1",
      [id]
    );
    if (!escrowResult.rows[0]) {
      return res.status(404).json({ error: "Escrow not found" });
    }
    const escrow = escrowResult.rows[0];

    // 2. Validate status
    if (escrow.status !== "pending") {
      return res.status(400).json({ error: "Only pending escrows can be cancelled" });
    }

    // 3. Verify the caller is the sender
    const walletResult = await db.query(
      "SELECT public_key, encrypted_secret_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1",
      [req.user.userId]
    );
    if (!walletResult.rows[0]) {
      return res.status(404).json({ error: "Wallet not found" });
    }
    const { public_key, encrypted_secret_key } = walletResult.rows[0];

    if (escrow.sender_wallet !== public_key) {
      return res.status(403).json({ error: "Only the sender can cancel this escrow" });
    }

    // 4. Enforce 48-hour cancellation window: expires_at must be in the past
    //    If expires_at is null, fall back to created_at + 48h
    const expiresAt = escrow.expires_at
      ? new Date(escrow.expires_at)
      : new Date(new Date(escrow.created_at).getTime() + 48 * 60 * 60 * 1000);

    const now = new Date();
    if (now < expiresAt) {
      return res.status(403).json({
        error: "CANCEL_TOO_EARLY",
        message: "You cannot cancel this payment until 48 hours after creation.",
        cancel_available_at: expiresAt.toISOString(),
      });
    }

    // 5. Call Soroban cancel_escrow on-chain — DB is NOT updated if this fails
    let cancelTxHash;
    try {
      ({ txHash: cancelTxHash } = await cancelEscrow({
        encryptedSecretKey: encrypted_secret_key,
        escrowId: escrow.contract_escrow_id,
      }));
    } catch (stellarErr) {
      logger.error("On-chain cancel_escrow failed", {
        escrowId: escrow.contract_escrow_id,
        error: stellarErr.message,
      });
      return res.status(502).json({
        error: "On-chain cancellation failed. DB record has NOT been updated.",
        detail: stellarErr.message,
      });
    }

    // 6. On-chain confirmed — now update the database record
    await db.query(
      "UPDATE agent_escrows SET status = 'cancelled', cancelled_at = NOW(), confirm_tx_hash = $1 WHERE id = $2",
      [cancelTxHash, id]
    );

    // 7. Notify sender via email (fire-and-forget)
    db.query(
      "SELECT u.id, u.email, u.full_name FROM users u JOIN wallets w ON w.user_id = u.id WHERE w.public_key = $1 LIMIT 1",
      [escrow.sender_wallet]
    )
      .then(({ rows }) => {
        if (!rows[0]) return;
        const { id, email, full_name } = rows[0];
        notify(id, 'escrow_update', {
          email: () => sendEscrowCancelledEmail(email, full_name, escrow.amount, escrow.asset, cancelTxHash),
        }).catch(() => {});
      })
      .catch(() => {});

    // 8. Write cancellation event to audit log
    await audit.auditLog(req, "escrow_cancelled", {
      type: "agent_escrow",
      id,
      newValue: {
        escrow_id: id,
        contract_escrow_id: escrow.contract_escrow_id,
        stellar_tx_hash: cancelTxHash,
        cancelled_at: new Date().toISOString(),
      },
    });

    // 9. Fire webhook event (non-blocking)
    webhook.deliver("escrow.cancelled", req.user.userId, {
      escrow_id: id,
      contract_escrow_id: escrow.contract_escrow_id,
      tx_hash: cancelTxHash,
      amount: escrow.amount,
      asset: escrow.asset,
      sender: escrow.sender_wallet,
    }).catch(() => {});

    return res.json({
      message: "Escrow cancelled and funds refunded to your wallet",
      escrow_id: id,
      contract_escrow_id: escrow.contract_escrow_id,
      tx_hash: cancelTxHash,
      status: "cancelled",
    });
  } catch (err) {
    next(err);
  }
  // BE-179: single canonical implementation lives in agentEscrowController.
  // Required lazily to avoid a circular import.
  return require("./agentEscrowController").cancel(req, res, next);
}

/**
 * GET /api/payments/:id/receipt?format=pdf|png|json  (BE-226)
 * Sender or recipient only; everyone else gets 404.
 */
async function getReceipt(req, res, next) {
  try {
    const walletResult = await db.query("SELECT public_key FROM wallets WHERE user_id = $1", [req.user.userId]);
    const publicKeys = walletResult.rows.map((r) => r.public_key);
    if (publicKeys.length === 0) return res.status(404).json({ error: "Payment not found" });

    const result = await db.query(
      `SELECT t.id, t.sender_wallet, t.recipient_wallet, t.amount, t.asset, t.memo, t.tx_hash, t.status,
              t.created_at, t.ledger_close_time, t.fee_breakdown, t.fx_snapshot, t.fee_snapshot,
              su.full_name AS sender_name, ru.full_name AS recipient_name
       FROM transactions t
       LEFT JOIN wallets sw ON sw.public_key = t.sender_wallet
       LEFT JOIN users su ON su.id = sw.user_id
       LEFT JOIN wallets rw ON rw.public_key = t.recipient_wallet
       LEFT JOIN users ru ON ru.id = rw.user_id
       WHERE t.id = $1 AND (t.sender_wallet = ANY($2) OR t.recipient_wallet = ANY($2))
       LIMIT 1`,
      [req.params.id, publicKeys],
    );
    const tx = result.rows[0];
    if (!tx) return res.status(404).json({ error: "Payment not found" });

    const { toDisplayName } = require("./paymentRequestController");
    const receiptSvc = require("../services/receipt");
    const receipt = receiptSvc.buildReceipt(tx, {
      fiat: req.query.fiat || "USD",
      senderName: tx.sender_name ? toDisplayName(tx.sender_name) : null,
      recipientName: tx.recipient_name ? toDisplayName(tx.recipient_name) : null,
    });

    const format = req.query.format || "pdf";
    if (format === "json") return res.json(receipt);

    const filename = `afripay-receipt-${receipt.reference}.${format}`;
    const body = format === "png"
      ? await receiptSvc.renderPng(receipt)
      : await receiptSvc.renderPdf(receipt, receiptSvc.pickLocale(req.headers["accept-language"]));
    res.setHeader("Content-Type", format === "png" ? "image/png" : "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(body);
  } catch (err) {
    next(err);
  }
}

module.exports = { send, sendBatch, previewBatchPayment, history, findPath, sendPath, exportCSV, estimateFee, estimateFees, getFeeStats, getFeeRate, findReceivePathHandler, sendStrictReceivePath, getPaymentById, cancelPendingEscrow, checkSufficientBalance, getReceipt };
