/* eslint-disable camelcase */

// Issue #1642: high-value admin operations are proposed on the multisig-approval
// contract and only executed once on-chain quorum is reached.

exports.shorthands = undefined;

exports.up = (pgm) => {
  // Links each admin user to the Stellar ed25519 key they sign proposals with.
  pgm.createTable('admin_signers', {
    user_id: {
      type: 'uuid',
      primaryKey: true,
      references: 'users',
      onDelete: 'CASCADE',
    },
    signer_address: { type: 'varchar(56)', notNull: true, unique: true },
    linked_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
  });

  pgm.createTable('multisig_proposals', {
    id: 'id',
    operation: { type: 'varchar(32)', notNull: true },
    payload: { type: 'jsonb', notNull: true },
    amount: { type: 'numeric(20, 7)', notNull: true },
    // proposing | pending | approved | executing | executed | rejected | expired | failed
    status: { type: 'varchar(20)', notNull: true },
    chain_proposal_id: { type: 'bigint', unique: true },
    proposed_by: { type: 'uuid', references: 'users', onDelete: 'SET NULL' },
    propose_tx_hash: { type: 'varchar(64)' },
    approve_tx_hash: { type: 'varchar(64)' },
    operation_tx_hash: { type: 'varchar(64)' },
    rejected_by: { type: 'uuid', references: 'users', onDelete: 'SET NULL' },
    executed_by: { type: 'uuid', references: 'users', onDelete: 'SET NULL' },
    expires_at: { type: 'timestamptz' },
    last_error: { type: 'text' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
    updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
  });
  pgm.createIndex('multisig_proposals', 'status');

  // One row per approving admin. The primary key enforces "no double approval";
  // the unique signer_address stops one key from counting twice.
  pgm.createTable('multisig_proposal_signatures', {
    proposal_id: {
      type: 'integer',
      notNull: true,
      references: 'multisig_proposals',
      onDelete: 'CASCADE',
    },
    user_id: { type: 'uuid', notNull: true, references: 'users', onDelete: 'CASCADE' },
    signer_address: { type: 'varchar(56)', notNull: true },
    signature: { type: 'varchar(128)', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
  });
  pgm.addConstraint('multisig_proposal_signatures', 'multisig_proposal_signatures_pk', {
    primaryKey: ['proposal_id', 'user_id'],
  });
  pgm.addConstraint('multisig_proposal_signatures', 'multisig_proposal_signatures_signer_unique', {
    unique: ['proposal_id', 'signer_address'],
  });
};

exports.down = (pgm) => {
  pgm.dropTable('multisig_proposal_signatures', { ifExists: true });
  pgm.dropTable('multisig_proposals', { ifExists: true });
  pgm.dropTable('admin_signers', { ifExists: true });
};
