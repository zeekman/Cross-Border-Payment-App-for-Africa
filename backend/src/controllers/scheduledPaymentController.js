const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const StellarSdk = require('@stellar/stellar-sdk');
const recurringPayments = require('../services/recurringPayments');
const logger = require('../utils/logger');

// #1641: on-chain schedules stay behind a flag until the executor account and contract are deployed.
const ONCHAIN_START_TOLERANCE_MS = 5 * 60 * 1000;

function onchainEnabled() {
  return process.env.RECURRING_ONCHAIN_ENABLED === 'true';
}

async function create(req, res, next) {
  try {
    const { recipient_wallet, amount, asset = 'XLM', frequency, memo, execute_at, mode = 'offchain' } = req.body;
    const userId = req.user.userId;

    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ error: 'Amount must be greater than 0' });
    }
    if (!['daily', 'weekly', 'monthly'].includes(frequency)) {
      return res.status(400).json({ error: 'Invalid frequency' });
    }
    if (!recipient_wallet || !StellarSdk.StrKey.isValidEd25519PublicKey(recipient_wallet)) {
      return res.status(400).json({ error: 'Invalid recipient wallet address' });
    }
    if (!['offchain', 'onchain'].includes(mode)) {
      return res.status(400).json({ error: 'Invalid mode' });
    }

    const id = uuidv4();
    const nextRunAt = execute_at ? new Date(execute_at) : new Date(Date.now() + 3600000);
    if (Number.isNaN(nextRunAt.getTime())) {
      return res.status(400).json({ error: 'Invalid execute_at date' });
    }

    if (mode === 'onchain') {
      return await createOnchain(
        { id, userId, recipient_wallet, amount, asset, frequency, memo, nextRunAt },
        res
      );
    }

    await db.query(
      `INSERT INTO scheduled_payments (id, user_id, recipient_wallet, amount, asset, frequency, next_run_at, memo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, userId, recipient_wallet, amount, asset, frequency, nextRunAt, memo || null]
    );

    res.json({ id, message: 'Scheduled payment created' });
  } catch (err) {
    next(err);
  }
}

// #1641: the contract's first payment is due one interval after creation, so execute_at must match.
async function createOnchain({ id, userId, recipient_wallet, amount, asset, frequency, memo, nextRunAt }, res) {
  if (!onchainEnabled()) {
    return res.status(503).json({ error: 'On-chain scheduled payments are not available yet', code: 'FEATURE_DISABLED' });
  }
  if (asset !== recurringPayments.ONCHAIN_ASSET) {
    return res.status(400).json({ error: `On-chain schedules support ${recurringPayments.ONCHAIN_ASSET} only` });
  }
  if (frequency === 'monthly') {
    return res.status(400).json({ error: 'Monthly schedules are not supported on-chain; use daily or weekly' });
  }
  try {
    recurringPayments.toStroops(amount);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const expectedStart = Date.now() + recurringPayments.intervalSecsFor(frequency) * 1000;
  if (Math.abs(nextRunAt.getTime() - expectedStart) > ONCHAIN_START_TOLERANCE_MS) {
    return res.status(400).json({
      error: 'execute_at must be one interval from now for on-chain schedules (the first payment is due then)',
    });
  }

  const walletResult = await db.query(
    'SELECT public_key, encrypted_secret_key FROM wallets WHERE user_id = $1 LIMIT 1',
    [userId]
  );
  if (!walletResult.rows[0]) {
    return res.status(400).json({ error: 'No wallet found for this account' });
  }
  const { public_key: senderWallet, encrypted_secret_key } = walletResult.rows[0];
  const signer = recurringPayments.signerFor(encrypted_secret_key);

  const { scheduleId, txHash } = await recurringPayments.createSchedule(signer, {
    recipient: recipient_wallet,
    amount,
    frequency,
  });

  try {
    const schedule = await recurringPayments.getSchedule(scheduleId);
    await db.query(
      `INSERT INTO scheduled_payments (id, user_id, sender_wallet, recipient_wallet, amount, asset, frequency, memo, run_at, status, active, mode, onchain_schedule_id, creation_tx_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', true, 'onchain', $10, $11)`,
      [id, userId, senderWallet, recipient_wallet, amount, asset, frequency, memo || null, schedule.nextPaymentAt, scheduleId, txHash]
    );
  } catch (err) {
    // Don't leave an authorised on-chain schedule without a row. Best-effort cancel.
    await recurringPayments.cancelSchedule(signer, scheduleId).catch((cancelErr) => {
      logger.error('Failed to cancel orphaned on-chain schedule', { schedule_id: scheduleId, error: cancelErr.message });
    });
    throw err;
  }

  logger.info('On-chain scheduled payment created', { id, schedule_id: scheduleId, tx_hash: txHash });
  res.json({ id, mode: 'onchain', onchain_schedule_id: scheduleId, message: 'Scheduled payment created' });
}

// Returns the user's row, or null if it does not exist or belongs to someone else.
async function loadOnchainRow(id, userId) {
  const { rows } = await db.query(
    'SELECT * FROM scheduled_payments WHERE id = $1 AND user_id = $2',
    [id, userId]
  );
  return rows[0] || null;
}

async function updateOnchain(row, { amount, frequency, active, recipient_wallet, execute_at }, res) {
  if (!onchainEnabled()) {
    return res.status(503).json({ error: 'On-chain scheduled payments are not available yet', code: 'FEATURE_DISABLED' });
  }
  if (frequency !== undefined && frequency !== null && frequency !== row.frequency) {
    return res.status(400).json({ error: 'Frequency cannot be changed on an on-chain schedule; cancel it and create a new one' });
  }
  if (execute_at !== undefined && execute_at !== null) {
    return res.status(400).json({ error: 'execute_at cannot be changed on an on-chain schedule' });
  }

  const signer = await recurringPayments.signerForPublicKey(row.sender_wallet);
  const scheduleId = row.onchain_schedule_id;

  // Each change is written to the DB only after its contract call is confirmed.
  if (amount !== undefined && amount !== null) {
    await recurringPayments.updateAmount(signer, scheduleId, amount);
    await db.query('UPDATE scheduled_payments SET amount = $2, updated_at = NOW() WHERE id = $1', [row.id, amount]);
  }
  if (recipient_wallet !== undefined && recipient_wallet !== null) {
    await recurringPayments.updateRecipient(signer, scheduleId, recipient_wallet);
    await db.query('UPDATE scheduled_payments SET recipient_wallet = $2, updated_at = NOW() WHERE id = $1', [row.id, recipient_wallet]);
  }
  if (active === false && row.active) {
    await recurringPayments.pauseSchedule(signer, scheduleId);
    await recurringPayments.syncScheduleRow(row.id, await recurringPayments.getSchedule(scheduleId));
  } else if (active === true && (!row.active || row.status === 'failed')) {
    if (!row.active) await recurringPayments.resumeSchedule(signer, scheduleId);
    await recurringPayments.syncScheduleRow(row.id, await recurringPayments.getSchedule(scheduleId));
  }

  res.json({ message: 'Scheduled payment updated' });
}

async function cancelOnchain(row, res) {
  if (!onchainEnabled()) {
    return res.status(503).json({ error: 'On-chain scheduled payments are not available yet', code: 'FEATURE_DISABLED' });
  }
  const signer = await recurringPayments.signerForPublicKey(row.sender_wallet);
  const onchain = await recurringPayments.getSchedule(row.onchain_schedule_id);
  if (onchain.status === 'Active' || onchain.status === 'Paused') {
    await recurringPayments.cancelSchedule(signer, row.onchain_schedule_id);
  }
  // Keep the row (with its on-chain id) for audit instead of deleting it.
  await db.query(
    `UPDATE scheduled_payments SET status = 'cancelled', active = false, claimed_at = NULL, claimed_by = NULL, updated_at = NOW()
     WHERE id = $1`,
    [row.id]
  );
  res.json({ message: 'Scheduled payment deleted' });
}

async function list(req, res, next) {
  try {
    const userId = req.user.userId;

    const result = await db.query(
      `SELECT id, recipient_wallet, amount, asset, frequency, next_run_at, active, last_run_at, failed_attempts, mode, onchain_schedule_id, creation_tx_hash
       FROM scheduled_payments
       WHERE user_id = $1
       ORDER BY next_run_at ASC`,
      [userId]
    );

    // Lets the UI show or hide the on-chain option without a separate config call.
    res.json({ payments: result.rows, onchain_enabled: onchainEnabled() });
  } catch (err) {
    next(err);
  }
}

async function update(req, res, next) {
  try {
    const { id } = req.params;
    const { amount, frequency, active, recipient_wallet, execute_at } = req.body;
    const userId = req.user.userId;

    if (frequency !== undefined && frequency !== null && !['daily', 'weekly', 'monthly'].includes(frequency)) {
      return res.status(400).json({ error: 'Invalid frequency' });
    }
    if (recipient_wallet !== undefined && recipient_wallet !== null && !StellarSdk.StrKey.isValidEd25519PublicKey(recipient_wallet)) {
      return res.status(400).json({ error: 'Invalid recipient wallet address' });
    }

    let nextRunAt = null;
    if (execute_at !== undefined && execute_at !== null) {
      nextRunAt = new Date(execute_at);
      if (Number.isNaN(nextRunAt.getTime())) {
        return res.status(400).json({ error: 'Invalid execute_at date' });
      }
    }

    const row = await loadOnchainRow(id, userId);
    if (row && row.mode === 'onchain') {
      return await updateOnchain(row, req.body, res);
    }

    const result = await db.query(
      `UPDATE scheduled_payments
       SET amount = COALESCE($1, amount),
           frequency = COALESCE($2, frequency),
           active = COALESCE($3, active),
           recipient_wallet = COALESCE($4, recipient_wallet),
           next_run_at = COALESCE($7, next_run_at)
       WHERE id = $5 AND user_id = $6`,
      [amount, frequency, active, recipient_wallet, id, userId, nextRunAt]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Scheduled payment not found' });
    }

    res.json({ message: 'Scheduled payment updated' });
  } catch (err) {
    next(err);
  }
}

async function delete_(req, res, next) {
  try {
    const { id } = req.params;
    const userId = req.user.userId;

    const row = await loadOnchainRow(id, userId);
    if (row && row.mode === 'onchain') {
      return await cancelOnchain(row, res);
    }

    const result = await db.query(
      `DELETE FROM scheduled_payments WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Scheduled payment not found' });
    }

    res.json({ message: 'Scheduled payment deleted' });
  } catch (err) {
    next(err);
  }
}

module.exports = { create, list, update, delete: delete_ };
