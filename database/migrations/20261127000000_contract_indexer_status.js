exports.up = (pgm) => {
  pgm.addColumns('contract_event_indexer_state', {
    indexer_status: { type: 'VARCHAR(20)', notNull: true, default: 'ok' }, // ok | gap
  });
};

exports.down = (pgm) => {
  pgm.dropColumns('contract_event_indexer_state', ['indexer_status']);
};
