/* eslint-disable camelcase */

// NOTE: This migration is a duplicate of the earlier SQL migration
// `1710000009000_password_reset_tokens.sql`, which already creates the
// `password_reset_tokens` table. Both files are kept so that node-pg-migrate's
// ordering check stays valid on databases that recorded either one, but this
// port is made idempotent so the full chain runs cleanly on a fresh database.
// See database/MIGRATIONS.md for guidance on porting `.sql` migrations.

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createTable(
    'password_reset_tokens',
    {
      id: 'id',
      user_id: {
        type: 'integer',
        notNull: true,
        references: 'users',
        onDelete: 'CASCADE',
      },
      token_hash: { type: 'varchar(255)', notNull: true, unique: true },
      expires_at: { type: 'timestamptz', notNull: true },
      used_at: { type: 'timestamptz' },
      created_at: {
        type: 'timestamptz',
        notNull: true,
        default: pgm.func('current_timestamp'),
      },
    },
    { ifNotExists: true }
  );

  pgm.createIndex('password_reset_tokens', 'user_id', {
    name: 'idx_password_reset_tokens_user_id',
    ifNotExists: true,
  });

  pgm.createIndex('password_reset_tokens', 'token_hash', {
    name: 'idx_password_reset_tokens_token_hash',
    ifNotExists: true,
  });

  // Strengthen password reset (#1677): the DB must never hold plain-text reset
  // tokens. Any legacy row whose `token_hash` is not a 64-character lowercase
  // hex SHA-256 digest is invalidated (marked used and expired) rather than
  // hashed in place, because hashing a plain-text token would keep it usable
  // and we cannot know whether it was already delivered to a user.
  pgm.sql(`
    UPDATE password_reset_tokens
       SET used_at = COALESCE(used_at, current_timestamp),
           expires_at = LEAST(expires_at, current_timestamp)
     WHERE token_hash !~ '^[0-9a-f]{64}$';
  `);

  // Enforce that only hashed, single-use tokens can be stored:
  //  - token_hash must be a 64-char lowercase hex SHA-256 digest;
  //  - a token that has been used must have been used at or after creation;
  //  - a token cannot expire before it was created.
  pgm.addConstraint('password_reset_tokens', 'password_reset_tokens_token_hash_sha256_check', {
    check: "token_hash ~ '^[0-9a-f]{64}$'",
  });

  pgm.addConstraint('password_reset_tokens', 'password_reset_tokens_used_at_after_created_at_check', {
    check: 'used_at IS NULL OR used_at >= created_at',
  });

  pgm.addConstraint('password_reset_tokens', 'password_reset_tokens_expires_at_after_created_at_check', {
    check: 'expires_at >= created_at',
  });
};

exports.down = (pgm) => {
  pgm.dropConstraint('password_reset_tokens', 'password_reset_tokens_expires_at_after_created_at_check', {
    ifExists: true,
  });
  pgm.dropConstraint('password_reset_tokens', 'password_reset_tokens_used_at_after_created_at_check', {
    ifExists: true,
  });
  pgm.dropConstraint('password_reset_tokens', 'password_reset_tokens_token_hash_sha256_check', {
    ifExists: true,
  });
  pgm.dropTable('password_reset_tokens', { ifExists: true });
};