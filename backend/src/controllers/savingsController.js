const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { PENALTY_BPS, calculateEarlyWithdrawalPenalty } = require('../utils/savingsPenalty');
const savingsVault = require('../services/savingsVault');
const logger = require('../utils/logger');
const { notifyOps } = require('../utils/alerting');

const SUPPORTED_ASSETS = ['XLM', 'USDC'];

// SAVINGS_ONCHAIN_ENABLED governs new deposits only. A vault that already has a
// contract_vault_id is always settled on-chain, whatever the flag says.
function isOnchainEnabled() {
  return process.env.SAVINGS_ONCHAIN_ENABLED === 'true';
}

async function getDefaultWallet(userId) {
  const { rows } = await db.query(
    'SELECT public_key, encrypted_secret_key FROM wallets WHERE user_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1',
    [userId]
  );
  return rows[0] || null;
}

async function create(req, res, next) {
  try {
    const { amount, asset = 'XLM', lock_period_days } = req.body;
    const userId = req.user.userId;

    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ error: 'Amount must be greater than 0' });
    }

    if (!SUPPORTED_ASSETS.includes(asset)) {
      return res.status(400).json({ error: `Asset must be one of ${SUPPORTED_ASSETS.join(', ')}` });
    }

    const onchain = isOnchainEnabled();
    if (onchain && asset !== savingsVault.ONCHAIN_ASSET) {
      return res.status(400).json({ error: `On-chain savings currently support ${savingsVault.ONCHAIN_ASSET} only` });
    }

    const lockPeriodDays = parseInt(lock_period_days, 10);
    if (![7, 30, 90, 180, 365].includes(lockPeriodDays)) {
      return res.status(400).json({ error: 'Invalid lock period' });
    }

    // Vault amount plus funds already locked in other vaults must not exceed the wallet balance.
    const wallet = await getDefaultWallet(userId);
    if (!wallet) {
      return res.status(404).json({ error: 'Wallet not found' });
    }
    const locked = await db.query(
      `SELECT COALESCE(SUM(amount), 0) AS total FROM savings_vaults
       WHERE user_id = $1 AND asset = $2 AND status = 'locked'`,
      [userId, asset]
    );
    const { checkSufficientBalance } = require('./paymentController');
    try {
      await checkSufficientBalance(
        wallet.public_key,
        parseFloat(amount) + parseFloat(locked.rows[0].total),
        asset
      );
    } catch (balanceErr) {
      if (balanceErr.status === 400) {
        return res.status(400).json({ error: balanceErr.message, ...balanceErr.payload });
      }
      throw balanceErr;
    }

    const id = uuidv4();
    const now = Math.floor(Date.now() / 1000);
    const unlockTimestamp = now + lockPeriodDays * 24 * 60 * 60;

    // Deposit on-chain first. If the DB insert below fails, the funds are locked
    // in the contract without a DB row; the reconciliation job reports that case.
    let contractVaultId = null;
    let txHash = null;
    if (onchain) {
      const keypair = savingsVault.loadUserKeypair(wallet.encrypted_secret_key);
      const deposited = await savingsVault.deposit(keypair, amount, unlockTimestamp);
      contractVaultId = deposited.vaultId;
      txHash = deposited.txHash;
      logger.info('Savings vault deposited on-chain', { userId, vaultId: contractVaultId, txHash });
    }

    const result = await db.query(
      `INSERT INTO savings_vaults (id, user_id, amount, asset, lock_period_days, unlock_timestamp, status, contract_vault_id, tx_hash)
       VALUES ($1, $2, $3, $4, $5, $6, 'locked', $7, $8)
       RETURNING id, amount, asset, lock_period_days, unlock_timestamp, status, created_at, contract_vault_id, tx_hash`,
      [id, userId, amount, asset, lockPeriodDays, unlockTimestamp, contractVaultId, txHash]
    );

    res.status(201).json({ vault: result.rows[0], message: 'Savings vault created' });
  } catch (err) {
    next(err);
  }
}

async function list(req, res, next) {
  try {
    const userId = req.user.userId;

    const result = await db.query(
      `SELECT id, amount, asset, lock_period_days, unlock_timestamp, status, created_at, contract_vault_id, tx_hash
       FROM savings_vaults
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [userId]
    );

    res.json({ vaults: result.rows });
  } catch (err) {
    next(err);
  }
}

/**
 * Penalty and payout for a vault. On-chain vaults use the contract's simulated
 * penalty; legacy DB-only vaults use the shared formula in utils/savingsPenalty.
 */
async function quoteVault(v, userId) {
  if (v.contract_vault_id != null) {
    const wallet = await getDefaultWallet(userId);
    if (!wallet) {
      throw Object.assign(new Error('Wallet not found'), { status: 404 });
    }
    return savingsVault.quoteWithdraw(wallet.public_key, v.contract_vault_id, v.amount);
  }

  const now = Math.floor(Date.now() / 1000);
  const isEarly = now < v.unlock_timestamp;
  const penalty = isEarly ? calculateEarlyWithdrawalPenalty(v.amount) : 0;
  return {
    penalty: penalty.toFixed(7),
    payout: (parseFloat(v.amount) - penalty).toFixed(7),
    penalty_bps: PENALTY_BPS,
  };
}

/**
 * GET /api/savings/:id/withdraw-quote
 * Pre-flight quote: the early-withdrawal penalty for a vault without executing
 * the withdrawal.
 */
async function getWithdrawQuote(req, res, next) {
  try {
    const { id } = req.params;
    const userId = req.user.userId;

    const vault = await db.query(
      `SELECT * FROM savings_vaults WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );

    if (!vault.rows.length) {
      return res.status(404).json({ error: 'Vault not found' });
    }

    const v = vault.rows[0];
    if (v.status === 'withdrawn') {
      return res.status(400).json({ error: 'Vault already withdrawn' });
    }

    const now = Math.floor(Date.now() / 1000);
    const isEarly = now < v.unlock_timestamp;
    const quote = await quoteVault(v, userId);

    res.json({
      vault_id: v.id,
      amount: v.amount,
      early_withdrawal: isEarly,
      penalty_bps: quote.penalty_bps,
      penalty: quote.penalty,
      payout: quote.payout,
      unlock_timestamp: v.unlock_timestamp,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * On-chain withdrawal: the contract moves the funds and applies its own penalty,
 * then the DB row is marked withdrawn with the contract's penalty and tx hash.
 */
async function withdrawOnchain(v, userId, res) {
  const wallet = await getDefaultWallet(userId);
  if (!wallet) {
    return res.status(404).json({ error: 'Wallet not found' });
  }

  const keypair = savingsVault.loadUserKeypair(wallet.encrypted_secret_key);
  const withdrawn = await savingsVault.withdraw(keypair, v.contract_vault_id, v.amount);
  const isEarly = Number(withdrawn.penalty) > 0;

  // Funds have already left the contract, so a failed or stale DB update must be
  // alerted on rather than failing the request.
  const updated = await db.query(
    `UPDATE savings_vaults SET status = 'withdrawn', withdrawn_at = NOW(), early_withdrawal = $1, penalty_amount = $2, withdraw_tx_hash = $3
     WHERE id = $4 AND status = 'locked' RETURNING id`,
    [isEarly, withdrawn.penalty, withdrawn.txHash, v.id]
  );
  if (!updated.rows.length) {
    logger.error('On-chain savings withdrawal confirmed but DB row was not locked', { vaultId: v.id, txHash: withdrawn.txHash });
    await notifyOps('Savings withdrawal confirmed on-chain but DB update matched no locked row', { vaultId: v.id, txHash: withdrawn.txHash });
  }

  logger.info('Savings vault withdrawn on-chain', { userId, vaultId: v.contract_vault_id, txHash: withdrawn.txHash });

  res.json({
    message: isEarly
      ? `Early withdrawal processed with ${withdrawn.penalty_bps / 100}% penalty`
      : 'Vault withdrawn successfully',
    vault: {
      id: v.id,
      amount: v.amount,
      payout: withdrawn.payout,
      penalty: withdrawn.penalty,
      early_withdrawal: isEarly,
      tx_hash: withdrawn.txHash,
    },
  });
}

async function withdraw(req, res, next) {
  try {
    const { id } = req.params;
    const userId = req.user.userId;

    const vault = await db.query(
      `SELECT * FROM savings_vaults WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );

    if (!vault.rows.length) {
      return res.status(404).json({ error: 'Vault not found' });
    }

    const v = vault.rows[0];

    if (v.status === 'withdrawn') {
      return res.status(400).json({ error: 'Vault already withdrawn' });
    }

    if (v.contract_vault_id != null) {
      return await withdrawOnchain(v, userId, res);
    }

    const now = Math.floor(Date.now() / 1000);
    const isEarly = now < v.unlock_timestamp;
    const penalty = isEarly ? calculateEarlyWithdrawalPenalty(v.amount) : 0;
    const payout = parseFloat(v.amount) - penalty;

    // Conditional update so concurrent withdrawals can't both succeed.
    const updated = await db.query(
      `UPDATE savings_vaults SET status = 'withdrawn', withdrawn_at = NOW(), early_withdrawal = $1, penalty_amount = $2
       WHERE id = $3 AND status = 'locked' RETURNING id`,
      [isEarly, penalty, id]
    );
    if (!updated.rows.length) {
      return res.status(400).json({ error: 'Vault already withdrawn' });
    }

    res.json({
      message: isEarly
        ? `Early withdrawal processed with ${PENALTY_BPS / 100}% penalty`
        : 'Vault withdrawn successfully',
      vault: {
        id: v.id,
        amount: v.amount,
        payout: payout.toFixed(7),
        penalty: penalty.toFixed(7),
        early_withdrawal: isEarly,
      },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { create, list, withdraw, getWithdrawQuote };
