/**
 * Per-corridor, per-KYC-tier transaction limits (issue #1671).
 */
exports.up = async function up(knex) {
  await knex.schema.createTable("corridor_limits", (table) => {
    table.increments("id").primary();
    table.string("corridor", 64).notNullable().defaultTo("default");
    table.string("kyc_tier", 32).notNullable().defaultTo("basic");
    table.string("period", 16).notNullable();
    table.decimal("limit_usd", 20, 2).notNullable();
    table.boolean("is_active").notNullable().defaultTo(true);
    table.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
    table.unique(["corridor", "kyc_tier", "period"]);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("corridor_limits");
};
