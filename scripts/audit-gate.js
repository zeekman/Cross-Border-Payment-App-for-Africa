#!/usr/bin/env node
'use strict';

/**
 * npm audit gate (issue #1662).
 *
 * Runs `npm audit --omit=dev --audit-level=high` in the given workspace and
 * fails on any high/critical advisory that is not allow-listed in
 * `.audit-allowlist.json` with a reason and a future expiry date.
 *
 * Usage: node scripts/audit-gate.js <workspace-dir>
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const ALLOWLIST_PATH = path.join(REPO_ROOT, '.audit-allowlist.json');
const SEVERITIES = new Set(['high', 'critical']);

function loadAllowlist() {
  if (!fs.existsSync(ALLOWLIST_PATH)) return [];
  const raw = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  const entries = Array.isArray(raw) ? raw : raw.advisories || [];
  return entries;
}

function runAudit(workspace) {
  const cwd = path.join(REPO_ROOT, workspace);
  let stdout;
  try {
    stdout = execFileSync(
      'npm',
      ['audit', '--omit=dev', '--audit-level=high', '--json'],
      { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
  } catch (err) {
    // npm audit exits non-zero when advisories are found; the JSON report is
    // still written to stdout.
    stdout = err.stdout || '';
    if (!stdout) {
      console.error(`npm audit failed to run in ${workspace}: ${err.message}`);
      process.exit(1);
    }
  }
  try {
    return JSON.parse(stdout);
  } catch (err) {
    console.error(`Could not parse npm audit output for ${workspace}: ${err.message}`);
    process.exit(1);
  }
}

function collectFindings(report) {
  const findings = [];
  const vulnerabilities = report.vulnerabilities || {};
  for (const [name, vuln] of Object.entries(vulnerabilities)) {
    if (!SEVERITIES.has(vuln.severity)) continue;
    const via = Array.isArray(vuln.via) ? vuln.via : [];
    const advisories = via.filter((v) => v && typeof v === 'object');
    if (advisories.length === 0) {
      // Transitive finding without its own advisory record; key on the package.
      findings.push({ package: name, id: null, severity: vuln.severity, title: 'transitive advisory' });
      continue;
    }
    for (const advisory of advisories) {
      findings.push({
        package: name,
        id: String(advisory.source || advisory.url || advisory.name || ''),
        severity: vuln.severity,
        title: advisory.title || 'advisory',
      });
    }
  }
  return findings;
}

function isAllowListed(finding, allowlist, today) {
  return allowlist.some((entry) => {
    if (!entry || !entry.package) return false;
    if (entry.package !== finding.package) return false;
    if (entry.id && finding.id && String(entry.id) !== String(finding.id)) return false;
    if (!entry.reason || !entry.expires) return false;
    const expiry = new Date(entry.expires);
    if (Number.isNaN(expiry.getTime())) return false;
    return expiry >= today;
  });
}

function main() {
  const workspace = process.argv[2];
  if (!workspace) {
    console.error('Usage: node scripts/audit-gate.js <workspace-dir>');
    process.exit(1);
  }

  const allowlist = loadAllowlist();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Expired allow-list entries fail CI even when no advisory is reported.
  const expired = allowlist.filter((entry) => {
    const expiry = new Date(entry && entry.expires);
    return Number.isNaN(expiry.getTime()) || expiry < today;
  });
  if (expired.length > 0) {
    console.error('Expired or invalid .audit-allowlist.json entries:');
    for (const entry of expired) {
      console.error(`  - ${entry && entry.package} (${entry && entry.id}) expired ${entry && entry.expires}`);
    }
    process.exit(1);
  }

  const report = runAudit(workspace);
  const findings = collectFindings(report);
  const unaccepted = findings.filter((f) => !isAllowListed(f, allowlist, today));

  if (unaccepted.length > 0) {
    console.error(`Unaccepted high/critical advisories in ${workspace}:`);
    for (const f of unaccepted) {
      console.error(`  - ${f.package} [${f.severity}] ${f.id || ''} ${f.title}`);
    }
    console.error('Fix the dependency or add an allow-list entry with a reason and expiry date.');
    process.exit(1);
  }

  console.log(`npm audit gate passed for ${workspace} (${findings.length} allow-listed finding(s)).`);
}

main();
