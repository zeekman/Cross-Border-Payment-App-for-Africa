const db = require('../db');
const logger = require('../utils/logger');
const { withFallback } = require('../services/stellar');
const { TransactionRecordSchema, validateHorizonResponse } = require('../utils/horizonSchemas');

const BATCH_SIZE = 100;

// Rows claimed into 'confirming' whose lease is older than this are considered
// abandoned (crash/deploy) and become reclaimable by the next run.
const LEASE_MINUTES = parseInt(process.env.TX_CONFIRMATION_LEASE_MINUTES || '5', 10);

const WORKER_ID = process.env.HOSTNAME || `worker-${process.pid}`;

// Atomically claim a bounded batch of rows. `FOR UPDATE SKIP LOCKED` means two
// concurrent workers never claim the same row, and the lease on `claimed_at`
// lets a crashed worker's rows be reclaimed after LEASE_MINUTES.
async function claimConfirmingTransactions() {
  const { rows } = await db.query(
    `UPDATE transactions
     SET status = 'confirming',
         claimed_by = $2,
         claimed_at = NOW()
     WHERE id IN (
       SELECT id FROM transactions
       WHERE status = 'confirming'
         AND tx_hash IS NOT NULL
         AND (claimed_at IS NULL OR claimed_at < NOW() - ($1 || ' minutes')::interval)
       ORDER BY created_at ASC
       LIMIT $3
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, tx_hash, confirmation_expires_at`,
    [String(LEASE_MINUTES), WORKER_ID, BATCH_SIZE],
  );
  return rows;
}

async function setFinalStatus(transactionId, status) {
  await db.query(
    `UPDATE transactions
     SET status = $2, confirmed_at = NOW(), claimed_by = NULL, claimed_at = NULL
     WHERE id = $1 AND status = 'confirming'`,
    [transactionId, status],
  );
}

async function reconcileTransactionConfirmations() {
  const rows = await claimConfirmingTransactions();

  for (const transaction of rows) {
    try {
      const raw = await withFallback(
        server => server.transactions().transaction(transaction.tx_hash).call(),
        'transactions.transaction(confirmation)',
      );
      const record = validateHorizonResponse(TransactionRecordSchema, raw, 'transactions.transaction(confirmation)');
      await setFinalStatus(transaction.id, record.successful ? 'completed' : 'failed');
    } catch (err) {
      const isNotFound = err.response?.status === 404;
      const expired = transaction.confirmation_expires_at
        && new Date(transaction.confirmation_expires_at).getTime() <= Date.now();

      if (isNotFound && expired) {
        await setFinalStatus(transaction.id, 'failed');
      } else if (!isNotFound) {
        logger.warn('Transaction confirmation lookup failed; leaving payment confirming', {
          transactionId: transaction.id,
          txHash: transaction.tx_hash,
          error: err.message,
        });
      }
      // Release the claim so the row is retried on the next run rather than
      // waiting out the full lease.
      await db.query(
        `UPDATE transactions SET claimed_by = NULL, claimed_at = NULL
         WHERE id = $1 AND status = 'confirming'`,
        [transaction.id],
      );
    }
  }
}

module.exports = { reconcileTransactionConfirmations, claimConfirmingTransactions };