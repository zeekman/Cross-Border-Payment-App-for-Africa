// BE-204: support_tickets.transaction_id / user_id must be UUIDs to match
// transactions.id and users.id.
// BE-205: support_messages thread + assignment / lifecycle columns.
exports.up = (pgm) => {
  pgm.sql(`
DO $$
BEGIN
  IF (SELECT data_type FROM information_schema.columns
      WHERE table_name = 'support_tickets' AND column_name = 'transaction_id') <> 'uuid' THEN
    ALTER TABLE support_tickets DROP CONSTRAINT IF EXISTS support_tickets_transaction_id_fkey;
    ALTER TABLE support_tickets ALTER COLUMN transaction_id TYPE uuid USING NULL;
    ALTER TABLE support_tickets
      ADD CONSTRAINT support_tickets_transaction_id_fkey
      FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL;
  END IF;
  IF (SELECT data_type FROM information_schema.columns
      WHERE table_name = 'support_tickets' AND column_name = 'user_id') <> 'uuid' THEN
    -- Integer user ids can never have matched users.id (UUID); such rows are orphans.
    DELETE FROM support_tickets;
    ALTER TABLE support_tickets DROP CONSTRAINT IF EXISTS support_tickets_user_id_fkey;
    ALTER TABLE support_tickets ALTER COLUMN user_id TYPE uuid USING NULL;
    ALTER TABLE support_tickets
      ADD CONSTRAINT support_tickets_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
  END IF;
END $$;
  `);

  pgm.addColumns('support_tickets', {
    assigned_to: { type: 'uuid', references: '"users"', onDelete: 'SET NULL' },
    updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    resolved_at: { type: 'timestamptz' },
    closed_at: { type: 'timestamptz' },
  }, { ifNotExists: true });

  pgm.createTable('support_messages', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('uuid_generate_v4()') },
    ticket_id: { type: 'integer', notNull: true, references: '"support_tickets"', onDelete: 'CASCADE' },
    author_id: { type: 'uuid', references: '"users"', onDelete: 'SET NULL' },
    author_role: { type: 'varchar(10)', notNull: true, check: "author_role IN ('user', 'admin')" },
    body: { type: 'text', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  }, { ifNotExists: true });
  pgm.createIndex('support_messages', ['ticket_id', 'created_at'], { ifNotExists: true });
  pgm.createIndex('support_tickets', ['status', 'created_at'], { ifNotExists: true });

  // #1679: message bodies are plain text, capped at 5,000 characters.
  // Strip any HTML tags/entities from existing rows, then enforce the cap.
  pgm.sql(`
    UPDATE support_messages
       SET body = left(
             btrim(
               regexp_replace(
                 regexp_replace(body, '<[^>]*>', '', 'g'),
                 '&(nbsp|amp|lt|gt|quot|#39);', ' ', 'g'
               )
             ),
             5000
           )
     WHERE body ~ '<[^>]*>' OR length(body) > 5000;
  `);
  pgm.addConstraint('support_messages', 'support_messages_body_length_check', {
    check: 'char_length(body) <= 5000',
  });

  // #1679: attachment metadata for safe serving (magic-byte type, size, scan state).
  pgm.addColumns('support_attachments', {
    mime_type: { type: 'varchar(100)' },
    size_bytes: { type: 'bigint' },
    scan_status: { type: 'varchar(20)', notNull: true, default: 'pending' },
    scanned_at: { type: 'timestamptz' },
  }, { ifNotExists: true });
  pgm.sql(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'support_attachments_scan_status_check'
      ) THEN
        ALTER TABLE support_attachments
          ADD CONSTRAINT support_attachments_scan_status_check
          CHECK (scan_status IN ('pending', 'clean', 'infected', 'failed'));
      END IF;
    END $$;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_attachments_scan_status_check') THEN
        ALTER TABLE support_attachments DROP CONSTRAINT support_attachments_scan_status_check;
      END IF;
    END $$;
  `);
  pgm.dropColumns('support_attachments', ['mime_type', 'size_bytes', 'scan_status', 'scanned_at'], { ifExists: true });
  pgm.dropConstraint('support_messages', 'support_messages_body_length_check', { ifExists: true });
  pgm.dropIndex('support_tickets', ['status', 'created_at'], { ifExists: true });
  pgm.dropTable('support_messages', { ifExists: true });
  pgm.dropColumns('support_tickets', ['assigned_to', 'updated_at', 'resolved_at', 'closed_at'], { ifExists: true });
};
