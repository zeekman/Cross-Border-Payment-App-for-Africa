#!/usr/bin/env node
'use strict';

/**
 * Fails if:
 *   1. two migration files share the same numeric prefix (unless every file in
 *      the group is an allow-listed historical collision), or
 *   2. a migration added on this branch (vs. the PR base) has a prefix that is
 *      not strictly greater than the highest prefix already on the base.
 *
 * Migrations run in lexicographic filename order, so a duplicated prefix
 * makes ordering depend on the slug and can differ between machines, and a
 * new migration with a lower prefix than an applied one triggers
 * `Not run migration X is preceding already run migration Y` on deploy.
 *
 * Check 2 needs git history. It uses MIGRATIONS_BASE_REF if set, otherwise
 * `origin/$GITHUB_BASE_REF` when running in a pull request. Without a base it
 * skips check 2 with a warning (local runs).
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MIGRATIONS_REL = path.join('database', 'migrations');
const MIGRATIONS_DIR = path.join(REPO_ROOT, MIGRATIONS_REL);

// Historical duplicate prefixes that already ran on real databases. Renaming
// these files would break the `pgmigrations` history, so they are tolerated.
// Entries are exact file names, so a NEW file that reuses one of these
// prefixes still fails. Do NOT add new entries: create a new migration with a
// fresh timestamp instead (see database/MIGRATIONS.md).
const ALLOWED_DUPLICATE_FILES = new Set([
  '1710000069000_add_escrow_timing_fields.js',
  '1710000069000_add_totp_backup_codes.js',
  '1710000075000_add_reminder_sent_at_to_fee_configs.js',
  '1710000075000_dispute_evidence.js',
  '1710000080000_add_fraud_rule_shadow_mode.js',
  '1710000080000_add_webauthn_credentials.js',
  '1710000084000_add_refresh_token_rotation_grace.js',
  '1710000084000_add_tx_fx_fee_snapshots.js',
  '20261125000000_add_family_id_to_sessions.js',
  '20261125000000_add_usdc_trustline_status.js',
  '20261125000000_contacts_muxed_address.js',
]);

function baseRef() {
  if (process.env.MIGRATIONS_BASE_REF) return process.env.MIGRATIONS_BASE_REF;
  if (process.env.GITHUB_BASE_REF) return `origin/${process.env.GITHUB_BASE_REF}`;
  return null;
}

// Files under database/migrations that were added relative to the base ref.
function addedMigrationFiles(base) {
  const out = execFileSync(
    'git',
    ['diff', '--name-only', '--diff-filter=A', `${base}...HEAD`, '--', MIGRATIONS_REL],
    { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  return new Set(out.split('\n').filter(Boolean).map((p) => path.basename(p)));
}

function main() {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => /\.(js|sql)$/.test(name))
    .sort();

  let failed = false;
  const byPrefix = new Map();
  const prefixOf = new Map();
  for (const file of files) {
    const match = file.match(/^(\d+)_/);
    if (!match) {
      console.error(`Migration file has no numeric prefix: ${file}`);
      failed = true;
      continue;
    }
    const prefix = match[1];
    prefixOf.set(file, prefix);
    // Legacy 3-digit prefixes (001_..023_) predate the convention; anything
    // newer must be a 13-digit ms epoch or a 14-digit YYYYMMDDHHMMSS stamp.
    if (prefix.length > 3 && prefix.length !== 13 && prefix.length !== 14) {
      console.error(`Migration prefix must be 13 or 14 digits: ${file}`);
      failed = true;
    }
    if (/^\s*(BEGIN|COMMIT)\s*;/im.test(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))) {
      console.error(`Migration must not contain its own BEGIN/COMMIT: ${file}`);
      failed = true;
    }
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
    byPrefix.get(prefix).push(file);
  }

  // Check 1: duplicate prefixes. Every member of a group must be allow-listed.
  for (const [prefix, group] of byPrefix) {
    if (group.length < 2) continue;
    const unexpected = group.filter((file) => !ALLOWED_DUPLICATE_FILES.has(file));
    if (unexpected.length === 0) {
      console.warn(
        `Allowing known historical duplicate migration prefix "${prefix}" shared by ${group.length} files: ${group.join(', ')}`
      );
      continue;
    }
    console.error(
      `Duplicate migration prefix "${prefix}" shared by ${group.length} files: ${group.join(', ')}`
    );
    failed = true;
  }

  // Check 2: newly added migrations must sort after everything already on base.
  const base = baseRef();
  if (base) {
    let added;
    try {
      added = addedMigrationFiles(base);
    } catch (err) {
      console.error(`Could not diff migrations against base "${base}": ${err.message}`);
      console.error('Fetch the base branch with full history (actions/checkout fetch-depth: 0).');
      process.exit(1);
    }
    const existing = files.filter((file) => !added.has(file));
    const existingMax = existing.reduce((max, file) => Math.max(max, Number(prefixOf.get(file))), 0);
    for (const file of files.filter((f) => added.has(f))) {
      const prefix = Number(prefixOf.get(file));
      if (!(prefix > existingMax)) {
        console.error(
          `New migration "${file}" has prefix ${prefixOf.get(file)}, which is not greater than the highest existing prefix ${existingMax}. Regenerate it with a current timestamp (see database/MIGRATIONS.md).`
        );
        failed = true;
      }
    }
  } else {
    console.warn('No base ref configured: skipping check for new migrations sorting after existing ones.');
  }

  if (failed || process.exitCode) {
    console.error('\nEach migration must have a unique numeric prefix, and new migrations must sort last. See database/MIGRATIONS.md.');
    process.exit(1);
  }

  console.log(`Checked ${files.length} migration files: no unexpected duplicate prefixes.`);
}

main();
