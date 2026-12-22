/* eslint-disable camelcase */
exports.shorthands = undefined;

// Links a DB savings row to its on-chain savings-vault entry. Rows created before
// on-chain mode keep these columns NULL and remain DB-only (legacy).
exports.up = (pgm) => {
  pgm.addColumns('savings_vaults', {
    contract_vault_id: { type: 'bigint' },
    tx_hash: { type: 'varchar(64)' },
    withdraw_tx_hash: { type: 'varchar(64)' },
  });
};

exports.down = (pgm) => {
  pgm.dropColumns('savings_vaults', ['contract_vault_id', 'tx_hash', 'withdraw_tx_hash']);
};
