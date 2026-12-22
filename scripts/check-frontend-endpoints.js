#!/usr/bin/env node
/**
 * Fails if the frontend calls an API endpoint that the backend OpenAPI spec
 * does not document (BE-233 / FE-109..FE-115).
 *
 * Scans frontend/src for `api.get|post|put|patch|delete('...')` calls, maps
 * template params (`${id}`) to {param}, and checks each "METHOD /api/..." pair
 * against the spec built in backend/src/utils/openApiSpec.js.
 *
 * Run from the repo root or backend/: node scripts/check-frontend-endpoints.js
 *
 * Calls the spec does not cover must be listed below with a reason or a
 * tracking issue. Nothing else is exempt.
 */
const fs = require('fs');
const path = require('path');
const specs = require('../backend/src/utils/openApiSpec');

const FRONTEND_SRC = path.join(__dirname, '..', 'frontend', 'src');
// The frontend client's base URL points at the backend's /api mount, so
// `api.get('/auth/me')` hits `/api/auth/me`.
const API_PREFIX = '/api';
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const CALL_RE = /\bapi\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g;

// Calls that are not backend API routes. Format: 'METHOD /api/...': 'reason'
const EXTERNAL_ALLOWLIST = new Map([]);

// Calls to endpoints the backend does not serve or document yet.
// Format: 'METHOD /api/...': 'tracking issue'
const KNOWN_MISSING = new Map([
  ['GET /api/escrow', 'FE-109'],
  ['POST /api/escrow/{}/confirm', 'FE-109'],
  ['POST /api/escrow/{}/cancel', 'FE-109'],
  ['POST /api/contracts/escrow/{}/partial-release', 'FE-109'],
  ['GET /api/payments/batch/{}/status', 'FE-110'],
  ['POST /api/analytics/refresh', 'FE-111'],
  ['GET /api/contracts/{}/state', 'FE-112'],
  ['GET /api/wallet/check-trustline', 'FE-114'],
  ['POST /api/payments/build', 'FE-115'],
  ['POST /api/contracts/simulate', 'FE-115'],
]);

// Matches the param-agnostic shape of a path so `:id`, `{id}` and `{}` compare equal.
function shape(p) {
  return p.replace(/\{[^}]*\}|:[A-Za-z_]\w*/g, '{}').replace(/\/+$/, '') || '/';
}

function documentedShapes() {
  const out = new Set();
  for (const [p, item] of Object.entries(specs.paths || {})) {
    for (const method of METHODS) {
      if (item[method]) out.add(`${method.toUpperCase()} ${shape(p)}`);
    }
  }
  return out;
}

function listSourceFiles(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__' && entry.name !== '__mocks__') listSourceFiles(full, files);
    } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function frontendCalls() {
  const calls = new Map(); // "METHOD shape" -> [file:line]
  for (const file of listSourceFiles(FRONTEND_SRC)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(CALL_RE)) {
      const url = match[3].split('?')[0].replace(/\$\{[^}]*\}/g, '{param}');
      const key = `${match[1].toUpperCase()} ${shape(API_PREFIX + url)}`;
      const line = source.slice(0, match.index).split('\n').length;
      if (!calls.has(key)) calls.set(key, []);
      calls.get(key).push(`${path.relative(process.cwd(), file)}:${line}`);
    }
  }
  return calls;
}

function main() {
  const documented = documentedShapes();
  const allowed = new Set([...EXTERNAL_ALLOWLIST.keys(), ...KNOWN_MISSING.keys()].map(shape));
  const calls = frontendCalls();
  const problems = [];

  for (const [key, locations] of calls) {
    if (documented.has(key) || allowed.has(key)) continue;
    problems.push(`${key} (called at ${locations.join(', ')})`);
  }

  if (problems.length) {
    console.error('Frontend calls endpoints missing from the OpenAPI spec:');
    for (const p of problems) console.error(`  - ${p}`);
    console.error(
      'Document the route in its JSDoc @openapi block, fix the frontend call, or add it to ' +
        'EXTERNAL_ALLOWLIST / KNOWN_MISSING in scripts/check-frontend-endpoints.js with a reason or tracking issue.'
    );
    process.exit(1);
  }
  console.log(`check-frontend-endpoints: OK (${calls.size} distinct frontend endpoints checked)`);
}

main();
