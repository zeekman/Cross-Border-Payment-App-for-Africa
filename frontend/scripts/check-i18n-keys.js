#!/usr/bin/env node
// Fails when a literal t('key') used in src/ is missing from en/translation.json (FE-194).
// Also validates every src/locales/*/translation.json for JSON syntax errors and duplicate keys.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const localesDir = path.join(root, 'src/locales');

// ---------------------------------------------------------------------------
// Duplicate-aware JSON validation
// ---------------------------------------------------------------------------

/**
 * Minimal duplicate-key-aware JSON validator.
 * Parses the source text and records any duplicate keys within the same object,
 * reporting the JSON path and line/column of the offending key.
 * Returns { ok: true } or { ok: false, errors: [{ message, line, column, path }] }.
 */
function validateJson(text) {
  const errors = [];
  let i = 0;
  let line = 1;
  let column = 1;

  const peek = () => text[i];
  const advance = () => {
    const ch = text[i++];
    if (ch === '\n') {
      line++;
      column = 1;
    } else {
      column++;
    }
    return ch;
  };
  const fail = (message, atLine = line, atColumn = column, atPath = '') => {
    errors.push({ message, line: atLine, column: atColumn, path: atPath });
    throw new SyntaxError(message);
  };
  const skipWhitespace = () => {
    while (i < text.length && /[\s\uFEFF\u00A0]/.test(text[i])) advance();
  };

  function parseString() {
    if (peek() !== '"') fail('Expected string');
    advance();
    let out = '';
    while (i < text.length) {
      const ch = advance();
      if (ch === '"') return out;
      if (ch === '\\') {
        const esc = advance();
        switch (esc) {
          case '"': out += '"'; break;
          case '\\': out += '\\'; break;
          case '/': out += '/'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'u': {
            let hex = '';
            for (let k = 0; k < 4; k++) hex += advance();
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('Invalid unicode escape');
            out += String.fromCharCode(parseInt(hex, 16));
            break;
          }
          default:
            fail(`Invalid escape sequence \\${esc}`);
        }
      } else if (ch === '\n' || ch === '\r') {
        fail('Unterminated string');
      } else {
        out += ch;
      }
    }
    fail('Unterminated string');
  }

  function parseNumber() {
    const start = i;
    if (peek() === '-') advance();
    if (peek() === '0') {
      advance();
    } else if (/[1-9]/.test(peek())) {
      while (/[0-9]/.test(peek())) advance();
    } else {
      fail('Invalid number');
    }
    if (peek() === '.') {
      advance();
      if (!/[0-9]/.test(peek())) fail('Invalid number');
      while (/[0-9]/.test(peek())) advance();
    }
    if (peek() === 'e' || peek() === 'E') {
      advance();
      if (peek() === '+' || peek() === '-') advance();
      if (!/[0-9]/.test(peek())) fail('Invalid number');
      while (/[0-9]/.test(peek())) advance();
    }
    return Number(text.slice(start, i));
  }

  function parseLiteral(word, value) {
    for (const ch of word) {
      if (advance() !== ch) fail(`Invalid literal, expected ${word}`);
    }
    return value;
  }

  function parseValue(jsonPath) {
    skipWhitespace();
    const ch = peek();
    if (ch === '{') return parseObject(jsonPath);
    if (ch === '[') return parseArray(jsonPath);
    if (ch === '"') return parseString();
    if (ch === '-' || /[0-9]/.test(ch)) return parseNumber();
    if (ch === 't') return parseLiteral('true', true);
    if (ch === 'f') return parseLiteral('false', false);
    if (ch === 'n') return parseLiteral('null', null);
    fail(`Unexpected token ${ch === undefined ? 'end of input' : JSON.stringify(ch)}`, line, column, jsonPath);
  }

  function parseObject(jsonPath) {
    advance(); // {
    skipWhitespace();
    const seen = new Map();
    if (peek() === '}') {
      advance();
      return {};
    }
    const obj = {};
    for (;;) {
      skipWhitespace();
      const keyLine = line;
      const keyColumn = column;
      if (peek() !== '"') fail('Expected string key in object', keyLine, keyColumn, jsonPath);
      const key = parseString();
      const childPath = jsonPath ? `${jsonPath}.${key}` : key;
      if (seen.has(key)) {
        errors.push({
          message: `Duplicate key "${key}" (first defined at line ${seen.get(key).line}, column ${seen.get(key).column})`,
          line: keyLine,
          column: keyColumn,
          path: childPath,
        });
      } else {
        seen.set(key, { line: keyLine, column: keyColumn });
      }
      skipWhitespace();
      if (peek() !== ':') fail('Expected ":" after object key', line, column, childPath);
      advance();
      obj[key] = parseValue(childPath);
      skipWhitespace();
      if (peek() === ',') {
        advance();
        skipWhitespace();
        if (peek() === '}') fail('Trailing comma in object', line, column, jsonPath);
        continue;
      }
      if (peek() === '}') {
        advance();
        return obj;
      }
      fail('Expected "," or "}" in object', line, column, jsonPath);
    }
  }

  function parseArray(jsonPath) {
    advance(); // [
    skipWhitespace();
    if (peek() === ']') {
      advance();
      return [];
    }
    const arr = [];
    let idx = 0;
    for (;;) {
      arr.push(parseValue(`${jsonPath}[${idx++}]`));
      skipWhitespace();
      if (peek() === ',') {
        advance();
        skipWhitespace();
        if (peek() === ']') fail('Trailing comma in array', line, column, jsonPath);
        continue;
      }
      if (peek() === ']') {
        advance();
        return arr;
      }
      fail('Expected "," or "]" in array', line, column, jsonPath);
    }
  }

  try {
    parseValue('');
    skipWhitespace();
    if (i < text.length) {
      fail(`Unexpected trailing content ${JSON.stringify(peek())}`, line, column, '');
    }
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }

  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Validate all locale files
// ---------------------------------------------------------------------------

const localeFiles = [];
if (fs.existsSync(localesDir)) {
  for (const entry of fs.readdirSync(localesDir)) {
    const file = path.join(localesDir, entry, 'translation.json');
    if (fs.existsSync(file)) localeFiles.push(file);
  }
}

let invalid = 0;
for (const file of localeFiles) {
  const rel = path.relative(root, file);
  const text = fs.readFileSync(file, 'utf8');
  const result = validateJson(text);
  if (!result.ok) {
    invalid++;
    console.error(`Invalid JSON in ${rel}:`);
    for (const e of result.errors) {
      const where = e.path ? ` (at "${e.path}")` : '';
      console.error(`  line ${e.line}, column ${e.column}: ${e.message}${where}`);
    }
    continue;
  }
  // Double-check with the native parser as a safety net.
  try {
    JSON.parse(text);
  } catch (err) {
    invalid++;
    console.error(`Invalid JSON in ${rel}: ${err.message}`);
  }
}

if (invalid) {
  console.error(`\n${invalid} locale file(s) failed JSON validation.`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Missing-key scan against en/translation.json
// ---------------------------------------------------------------------------

const en = JSON.parse(fs.readFileSync(path.join(root, 'src/locales/en/translation.json'), 'utf8'));
const lookup = (key) => key.split('.').reduce((o, part) => (o == null ? undefined : o[part]), en);
const exists = (key) => ['', '_zero', '_one', '_two', '_few', '_many', '_other'].some((s) => lookup(key + s) !== undefined);

const missing = new Map();
function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) {
      if (name !== '__tests__' && name !== '__mocks__') walk(file);
    } else if (/\.jsx?$/.test(name) && !/\.test\.jsx?$/.test(name)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?<![\w$])t\(\s*(['"`])([\w.-]+)\1/g)) {
        if (!exists(m[2])) missing.set(m[2], path.relative(root, file));
      }
    }
  }
}
walk(path.join(root, 'src'));

if (missing.size) {
  console.error(`${missing.size} translation key(s) missing from en/translation.json:`);
  for (const [key, file] of missing) console.error(`  ${key}  (${file})`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Per-locale coverage, placeholder parity and unused-key reporting
// ---------------------------------------------------------------------------

const COVERAGE_THRESHOLD = (() => {
  const raw = process.env.I18N_COVERAGE_THRESHOLD;
  if (raw === undefined || raw === '') return 95;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    console.error(`Invalid I18N_COVERAGE_THRESHOLD "${raw}" (expected a number between 0 and 100).`);
    process.exit(1);
  }
  return n;
})();

// Flatten a nested translation object into a map of dotted key -> string value.
// Plural suffixes (_zero, _one, ...) are kept as part of the key.
function flatten(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flatten(v, key, out);
    } else {
      out.set(key, v);
    }
  }
  return out;
}

// Extract interpolation variable names (e.g. {{amount}}) from a string.
function placeholders(value) {
  if (typeof value !== 'string') return new Set();
  const set = new Set();
  for (const m of value.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) set.add(m[1]);
  return set;
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

const enFlat = flatten(en);
const enKeys = [...enFlat.keys()];

const localeNames = localeFiles
  .map((file) => path.basename(path.dirname(file)))
  .sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));

const coverageRows = [];
const placeholderErrors = [];
const belowThreshold = [];

for (const locale of localeNames) {
  const file = path.join(localesDir, locale, 'translation.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const flat = flatten(data);

  const missingKeys = enKeys.filter((k) => !flat.has(k));
  const present = enKeys.length - missingKeys.length;
  const pct = enKeys.length === 0 ? 100 : (present / enKeys.length) * 100;
  coverageRows.push({ locale, present, total: enKeys.length, pct, missingKeys });

  if (locale !== 'en' && pct < COVERAGE_THRESHOLD) {
    belowThreshold.push({ locale, pct });
  }

  for (const key of enKeys) {
    if (!flat.has(key)) continue;
    const expected = placeholders(enFlat.get(key));
    const actual = placeholders(flat.get(key));
    if (!sameSet(expected, actual)) {
      placeholderErrors.push({
        locale,
        key,
        expected: [...expected].sort().join(', ') || '(none)',
        actual: [...actual].sort().join(', ') || '(none)',
      });
    }
  }
}

console.log('\nLocale coverage (percentage of en keys present):');
for (const row of coverageRows) {
  console.log(`  ${row.locale.padEnd(6)} ${row.pct.toFixed(1).padStart(6)}%  (${row.present}/${row.total})`);
}

for (const row of coverageRows) {
  if (row.missingKeys.length) {
    console.log(`\nMissing keys in ${row.locale} (${row.missingKeys.length}):`);
    for (const key of row.missingKeys) console.log(`  ${key}`);
  }
}

if (placeholderErrors.length) {
  console.error(`\n${placeholderErrors.length} interpolation placeholder mismatch(es):`);
  for (const e of placeholderErrors) {
    console.error(`  [${e.locale}] ${e.key}: expected {${e.expected}}, found {${e.actual}}`);
  }
}

// ---------------------------------------------------------------------------
// Unused-key scan: keys in en/translation.json not referenced in src/
// ---------------------------------------------------------------------------

const referenced = new Set();
function collectReferences(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) {
      if (name !== '__tests__' && name !== '__mocks__') collectReferences(file);
    } else if (/\.jsx?$/.test(name) && !/\.test\.jsx?$/.test(name)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?<![\w$])t\(\s*(['"`])([\w.-]+)\1/g)) {
        referenced.add(m[2]);
      }
    }
  }
}
collectReferences(path.join(root, 'src'));

const PLURAL_SUFFIXES = ['_zero', '_one', '_two', '_few', '_many', '_other'];
const isReferenced = (key) => {
  if (referenced.has(key)) return true;
  for (const suffix of PLURAL_SUFFIXES) {
    if (key.endsWith(suffix) && referenced.has(key.slice(0, -suffix.length))) return true;
  }
  return false;
};

const unusedKeys = enKeys.filter((k) => !isReferenced(k));
if (unusedKeys.length) {
  console.warn(`\n${unusedKeys.length} unused key(s) in en/translation.json (not referenced in src/):`);
  for (const key of unusedKeys) console.warn(`  ${key}`);
}

let failed = false;
if (placeholderErrors.length) failed = true;
if (belowThreshold.length) {
  console.error(`\nLocale(s) below the ${COVERAGE_THRESHOLD}% coverage threshold:`);
  for (const row of belowThreshold) {
    console.error(`  ${row.locale}: ${row.pct.toFixed(1)}%`);
  }
  failed = true;
}

if (failed) process.exit(1);

console.log(
  `\nValidated ${localeFiles.length} locale file(s); all translation keys exist in en/translation.json, ` +
    `placeholders match, and every locale meets the ${COVERAGE_THRESHOLD}% coverage threshold.`
);