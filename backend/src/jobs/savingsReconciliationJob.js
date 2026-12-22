/**
 * Savings reconciliation job
 *
 * Compares DB savings rows that carry a contract_vault_id with the open vaults
 * the savings-vault contract reports for each user. Mismatches are written to the
 * audit log, counted in metrics, and sent to ops.
 *
 * Mismatch kinds:
 *   missing_onchain   - DB says locked, contract has no such vault
 *   orphan_onchain    - contract still has a vault the DB marks withdrawn
 *   amount_mismatch   - contract balance differs from the DB amount
 *   unknown_onchain   - contract vault with no DB row
 *   read_error        - contract could not be read for this user
 */

const db = require('../db');
const savingsVault = require('../services/savingsVault');
const audit = require('../services/audit');
const { notifyOps } = require('../utils/alerting');
const logger = require('../utils/logger');
const { savingsReconciliationMismatchesTotal } = require('../utils/metrics');

const PAGE_SIZE = 50;

async function fetchAllOnchainVaults(publicKey) {
  const all = [];
  for (let start = 0; ; start += PAGE_SIZE) {
    const page = await savingsVault.getVaults(publicKey, start, PAGE_SIZE);
    all.push(...page);
    if (page.length < PAGE_SIZE) return all;
  }
}

async function recordMismatch(userId, kind, details) {
  savingsReconciliationMismatchesTotal.inc({ kind });
  logger.warn('Savings reconciliation mismatch', { userId, kind, ...details });
  await audit.log(userId, 'savings_reconciliation_mismatch', null, null, { kind, ...details });
}

async function reconcileUser(userId, publicKey, rows) {
  const onchain = await fetchAllOnchainVaults(publicKey);
  const onchainById = new Map(onchain.map((v) => [v.vaultId, v]));
  const dbById = new Map(rows.map((r) => [Number(r.contract_vault_id), r]));

  for (const row of rows) {
    const vaultId = Number(row.contract_vault_id);
    const chain = onchainById.get(vaultId);
    if (row.status === 'locked' && !chain) {
      await recordMismatch(userId, 'missing_onchain', { savingsVaultId: row.id, contractVaultId: vaultId });
    } else if (row.status === 'withdrawn' && chain) {
      await recordMismatch(userId, 'orphan_onchain', { savingsVaultId: row.id, contractVaultId: vaultId });
    } else if (row.status === 'locked' && chain && chain.balance !== savingsVault.fromStroops(savingsVault.toStroops(row.amount))) {
      // Both sides normalised to 7-decimal strings before comparing.
      await recordMismatch(userId, 'amount_mismatch', {
        savingsVaultId: row.id,
        contractVaultId: vaultId,
        dbAmount: row.amount,
        onchainBalance: chain.balance,
      });
    }
  }

  for (const chain of onchain) {
    if (!dbById.has(chain.vaultId)) {
      await recordMismatch(userId, 'unknown_onchain', { contractVaultId: chain.vaultId });
    }
  }
}

async function reconcileSavingsVaults() {
  if (!process.env.SAVINGS_VAULT_CONTRACT_ID) return { users: 0 };

  const { rows: users } = await db.query(`
    SELECT DISTINCT sv.user_id, w.public_key
      FROM savings_vaults sv
      JOIN LATERAL (
        SELECT public_key FROM wallets
         WHERE user_id = sv.user_id
         ORDER BY is_default DESC, created_at ASC
         LIMIT 1
      ) w ON TRUE
     WHERE sv.contract_vault_id IS NOT NULL
  `);

  for (const { user_id: userId, public_key: publicKey } of users) {
    const { rows } = await db.query(
      `SELECT id, amount, status, contract_vault_id FROM savings_vaults
        WHERE user_id = $1 AND contract_vault_id IS NOT NULL`,
      [userId]
    );
    try {
      await reconcileUser(userId, publicKey, rows);
    } catch (err) {
      await recordMismatch(userId, 'read_error', { error: err.message });
      await notifyOps('Savings reconciliation could not read on-chain vaults', { userId, error: err.message });
    }
  }

  logger.info('Savings reconciliation finished', { users: users.length });
  return { users: users.length };
}

module.exports = { reconcileSavingsVaults };
