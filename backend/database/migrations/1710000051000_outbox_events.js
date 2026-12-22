/**
 * Transactional outbox (issue #1673).
 *
 * Business transactions INSERT an outbox row in the same DB transaction as the
 * business change. A dispatcher job polls undispatched rows with SKIP LOCKED
 * and fans them out to webhook / email / push / inbox consumers, deduped by
 * outbox event id.
 */
exports.up = async (knex) => {
  await knex.schema.createTable('outbox_events', (t) => {
    t.uuid('id').primary();
    t.string('event_type', 100).notNullable();
    t.string('aggregate_type', 60).notNullable();
    t.string('aggregate_id', 120).notNullable();
    t.jsonb('payload').notNullable().defaultTo('{}');
    t.string('status', 20).notNullable().defaultTo('pending');
    t.integer('attempts').notNullable().defaultTo(0);
    t.timestamp('available_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('dispatched_at');
    t.text('last_error');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());

    t.index(['status', 'available_at'], 'outbox_events_status_available_idx');
    t.index(['aggregate_type', 'aggregate_id'], 'outbox_events_aggregate_idx');
    t.index(['created_at'], 'outbox_events_created_at_idx');
  });

  // Dedupe: one delivery record per (outbox event, consumer).
  await knex.schema.createTable('outbox_deliveries', (t) => {
    t.uuid('outbox_event_id')
      .notNullable()
      .references('id')
      .inTable('outbox_events')
      .onDelete('CASCADE');
    t.string('consumer', 40).notNullable();
    t.timestamp('delivered_at').notNullable().defaultTo(knex.fn.now());
    t.primary(['outbox_event_id', 'consumer']);
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('outbox_deliveries');
  await knex.schema.dropTableIfExists('outbox_events');
};
