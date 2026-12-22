/* eslint-disable camelcase */
exports.shorthands = undefined;

// #1705: on-chain schedules link to the transaction that authorised them, for Stellar Explorer.
exports.up = (pgm) => {
  pgm.addColumns('scheduled_payments', {
    creation_tx_hash: { type: 'varchar(64)' },
  });
};

exports.down = (pgm) => {
  pgm.dropColumns('scheduled_payments', ['creation_tx_hash']);
};
