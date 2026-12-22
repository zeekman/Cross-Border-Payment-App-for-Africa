#!/usr/bin/env node
/**
 * Translation parity checker
 * Ensures all locales have the same keys as en/translation.json
 * 
 * Exit codes:
 *   0 = all locales have parity
 *   1 = missing or extra keys found
 */

const fs = require('fs');
const path = require('path');

const LOCALES_DIR = path.join(__dirname, '../src/locales');
const BASE_LOCALE = 'en';
const DEFAULT_THRESHOLD = 95;
const TODO_MARKER = '__TODO__';

function log(msg) {
  console.log(`[i18n-parity] ${msg}`);
}

function getThreshold() {
  const raw = process.env.I18N_COVERAGE_THRESHOLD;
  if (raw === undefined || raw === '') return DEFAULT_THRESHOLD;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    console.error(`❌ Invalid I18N_COVERAGE_THRESHOLD: ${raw}`);
    process.exit(1);
  }
  return parsed;
}

/**
 * Load the sidecar TODO file for a locale, e.g. <locale>/translation.todo.json.
 * Supported shapes:
 *   { "some.key": "__TODO__" }
 *   { "some.key": { "status": "__TODO__" } }
 *   ["some.key", ...]
 * Returns a Set of keys that are allowed to be English-copied placeholders.
 */
function loadTodoKeys(localeDir) {
  const candidates = [
    path.join(localeDir, 'translation.todo.json'),
    path.join(localeDir, 'translation.__TODO__.json'),
  ];
  const todoPath = candidates.find(p => fs.existsSync(p));
  if (!todoPath) return new Set();

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(todoPath, 'utf8'));
  } catch (err) {
    console.error(`❌ Failed to parse TODO sidecar ${todoPath}: ${err.message}`);
    process.exit(1);
  }

  const keys = new Set();
  if (Array.isArray(parsed)) {
    parsed.forEach(k => typeof k === 'string' && keys.add(k));
  } else if (parsed && typeof parsed === 'object') {
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') {
        if (value === TODO_MARKER) keys.add(key);
      } else if (value && typeof value === 'object') {
        if (value.status === TODO_MARKER || value.todo === true) keys.add(key);
      }
    }
  }
  return keys;
}

function flattenValues(obj, prefix = '', out = {}) {
  for (const key in obj) {
    if (key === '_meta') continue;
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof obj[key] === 'object' && obj[key] !== null) {
      flattenValues(obj[key], fullKey, out);
    } else {
      out[fullKey] = obj[key];
    }
  }
  return out;
}

function flattenKeys(obj, prefix = '') {
  const keys = [];
  for (const key in obj) {
    // Skip _meta keys as they're not user-facing translations
    if (key === '_meta') continue;
    
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof obj[key] === 'object' && obj[key] !== null) {
      keys.push(...flattenKeys(obj[key], fullKey));
    } else {
      keys.push(fullKey);
    }
  }
  return keys;
}

function checkParity() {
  const basePath = path.join(LOCALES_DIR, BASE_LOCALE, 'translation.json');
  
  if (!fs.existsSync(basePath)) {
    console.error(`❌ Base locale file not found: ${basePath}`);
    process.exit(1);
  }
  
  const baseContent = JSON.parse(fs.readFileSync(basePath, 'utf8'));
  const baseKeys = flattenKeys(baseContent).sort();
  const baseValues = flattenValues(baseContent);
  const threshold = getThreshold();

  log(`Base locale (${BASE_LOCALE}) has ${baseKeys.length} keys`);
  log(`Coverage threshold: ${threshold}%`);

  const localeDirs = fs.readdirSync(LOCALES_DIR, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory() && dirent.name !== BASE_LOCALE)
    .map(dirent => dirent.name)
    .sort();

  if (localeDirs.length === 0) {
    log('No other locales found — parity check skipped');
    return;
  }

  let hasErrors = false;
  const coverageRows = [];

  for (const locale of localeDirs) {
    const localeDir = path.join(LOCALES_DIR, locale);
    const localePath = path.join(localeDir, 'translation.json');

    if (!fs.existsSync(localePath)) {
      console.error(`❌ ${locale}: translation.json not found`);
      coverageRows.push({ locale, coverage: 0, missing: baseKeys.length, todo: 0 });
      hasErrors = true;
      continue;
    }

    const localeContent = JSON.parse(fs.readFileSync(localePath, 'utf8'));
    const localeValues = flattenValues(localeContent);
    const localeKeys = Object.keys(localeValues).sort();
    const localeKeySet = new Set(localeKeys);

    const todoKeys = loadTodoKeys(localeDir);

    const missingKeys = baseKeys.filter(k => !localeKeySet.has(k));
    const extraKeys = localeKeys.filter(k => !baseKeys.includes(k));

    // Keys that are present but still copy the English text and are marked __TODO__
    const todoPlaceholders = baseKeys.filter(k =>
      localeKeySet.has(k) &&
      todoKeys.has(k) &&
      localeValues[k] === baseValues[k]
    );

    const presentCount = baseKeys.length - missingKeys.length;
    const coverage = baseKeys.length === 0
      ? 100
      : (presentCount / baseKeys.length) * 100;

    coverageRows.push({
      locale,
      coverage,
      missing: missingKeys.length,
      todo: todoPlaceholders.length,
    });

    const coverageStr = coverage.toFixed(1);
    const belowThreshold = coverage < threshold;

    if (missingKeys.length > 0 || extraKeys.length > 0 || belowThreshold) {
      console.error(`\n❌ ${locale} has translation parity issues (coverage ${coverageStr}%):`);

      if (belowThreshold) {
        console.error(`  Coverage ${coverageStr}% is below threshold ${threshold}%`);
      }

      if (missingKeys.length > 0) {
        console.error(`  Missing ${missingKeys.length} keys:`);
        missingKeys.slice(0, 10).forEach(k => console.error(`    - ${k}`));
        if (missingKeys.length > 10) {
          console.error(`    ... and ${missingKeys.length - 10} more`);
        }
      }

      if (extraKeys.length > 0) {
        console.error(`  Extra ${extraKeys.length} keys (not in ${BASE_LOCALE}):`);
        extraKeys.slice(0, 10).forEach(k => console.error(`    - ${k}`));
        if (extraKeys.length > 10) {
          console.error(`    ... and ${extraKeys.length - 10} more`);
        }
      }

      hasErrors = true;
    } else {
      const todoNote = todoPlaceholders.length > 0
        ? `, ${todoPlaceholders.length} marked __TODO__`
        : '';
      log(`✅ ${locale}: ${localeKeys.length} keys, coverage ${coverageStr}%${todoNote} (parity OK)`);
    }
  }

  log('\nCoverage summary:');
  for (const row of coverageRows) {
    const status = row.coverage >= threshold ? '✅' : '❌';
    const todoNote = row.todo > 0 ? ` (${row.todo} __TODO__)` : '';
    log(`  ${status} ${row.locale}: ${row.coverage.toFixed(1)}% (${row.missing} missing)${todoNote}`);
  }

  if (hasErrors) {
    console.error('\n❌ Translation parity check failed');
    process.exit(1);
  } else {
    log('\n✅ All locales have translation parity');
  }
}

checkParity();
