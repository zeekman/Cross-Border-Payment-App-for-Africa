/* eslint-disable camelcase */
exports.shorthands = undefined;

// #1641: on-chain execution mode for scheduled payments.
// `offchain` (default) keeps the custodial-key send in jobs/scheduledPaymentsJob.js.
// `onchain` rows mirror a schedule in the recurring-payments contract, identified
// by onchain_schedule_id.
exports.up = (pgm) => {
  pgm.addColumns('scheduled_payments', {
    mode: {
      type: 'varchar(10)',
      notNull: true,
      default: "'offchain'",
      check: "mode IN ('offchain','onchain')",
    },
    onchain_schedule_id: { type: 'bigint' },
  });
};

exports.down = (pgm) => {
  pgm.dropColumns('scheduled_payments', ['mode', 'onchain_schedule_id']);
};
