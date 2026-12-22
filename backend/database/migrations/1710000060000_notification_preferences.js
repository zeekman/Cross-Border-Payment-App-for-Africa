/* eslint-disable camelcase */

// Only explicit overrides are stored. Unset (event_type, channel) pairs fall
// back to the defaults defined in src/services/notificationPreferences.js.
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createTable('notification_preferences', {
    user_id: {
      type: 'uuid',
      notNull: true,
      references: 'users',
      onDelete: 'CASCADE',
    },
    event_type: { type: 'varchar(64)', notNull: true },
    channel: { type: 'varchar(16)', notNull: true },
    enabled: { type: 'boolean', notNull: true },
    updated_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('NOW()'),
    },
  }, { ifNotExists: true });

  pgm.addConstraint('notification_preferences', 'notification_preferences_pkey', {
    primaryKey: ['user_id', 'event_type', 'channel'],
  });
};

exports.down = (pgm) => {
  pgm.dropTable('notification_preferences', { ifExists: true, cascade: true });
};
