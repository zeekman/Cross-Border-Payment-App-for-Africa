// BE-232: data-subject requests (DSAR). Every export and account erasure is
// logged here with its statutory response deadline (30 days under NDPA 2023,
// Kenya DPA 2019, Ghana DPA 2012 and POPIA). users.deleted_at marks accounts
// closed through erasure; their PII is pseudonymized in place.
exports.up = (pgm) => {
  pgm.addColumns('users', {
    deleted_at: { type: 'timestamptz' },
  });

  pgm.createTable('dsar_requests', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    user_id: { type: 'uuid', references: 'users(id)', onDelete: 'SET NULL' },
    type: {
      type: 'varchar(20)',
      notNull: true,
      check: "type IN ('export', 'erasure')",
    },
    status: { type: 'varchar(20)', notNull: true, default: 'completed' },
    requested_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
    due_at: { type: 'timestamptz', notNull: true },
    completed_at: { type: 'timestamptz' },
  });
  pgm.createIndex('dsar_requests', 'user_id');
  pgm.createIndex('dsar_requests', 'due_at');
};

exports.down = (pgm) => {
  pgm.dropTable('dsar_requests');
  pgm.dropColumns('users', ['deleted_at']);
};
