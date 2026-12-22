#!/usr/bin/env node
/**
 * Generate translation stub files for new locales
 * Creates a copy of en/translation.json with placeholder translations
 * 
 * Usage: node scripts/generate-translation-stub.js <locale-code> <locale-name>
 * Example: node scripts/generate-translation-stub.js pt "Português"
 */

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
if (args.length < 2) {
  console.error('Usage: node generate-translation-stub.js <locale-code> <locale-name>');
  console.error('Example: node generate-translation-stub.js pt "Português"');
  process.exit(1);
}

const [localeCode, localeName] = args;
const LOCALES_DIR = path.join(__dirname, '../src/locales');
const EN_PATH = path.join(LOCALES_DIR, 'en/translation.json');
const NEW_LOCALE_DIR = path.join(LOCALES_DIR, localeCode);
const NEW_LOCALE_PATH = path.join(NEW_LOCALE_DIR, 'translation.json');
const TODO_SIDECAR_PATH = path.join(NEW_LOCALE_DIR, 'translation.todo.json');

if (!fs.existsSync(EN_PATH)) {
  console.error(`Error: Base locale file not found: ${EN_PATH}`);
  process.exit(1);
}

if (fs.existsSync(NEW_LOCALE_PATH)) {
  console.error(`Error: ${localeCode}/translation.json already exists`);
  process.exit(1);
}

// Create the directory
if (!fs.existsSync(NEW_LOCALE_DIR)) {
  fs.mkdirSync(NEW_LOCALE_DIR, { recursive: true });
}

// Read the English translation
const enTranslation = JSON.parse(fs.readFileSync(EN_PATH, 'utf8'));

// Add a header comment
const header = `{
  "_meta": {
    "locale": "${localeCode}",
    "name": "${localeName}",
    "note": "Machine-translated placeholders. MUST be reviewed by native speakers before production use."
  },`;

// Write the stub file (copy of English for now)
const content = JSON.stringify(enTranslation, null, 2);
// Insert the meta header after the opening brace
const contentWithMeta = content.replace(/^{/, header);

fs.writeFileSync(NEW_LOCALE_PATH, contentWithMeta, 'utf8');

// Collect every leaf key whose value is still an English placeholder.
// The sidecar file lets the coverage checker distinguish unreviewed
// placeholders from genuinely missing keys, and lets CI track pending
// native-speaker review.
function collectLeafKeys(obj, prefix = '', out = []) {
  for (const [key, value] of Object.entries(obj)) {
    if (key === '_meta') continue;
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      collectLeafKeys(value, fullKey, out);
    } else {
      out.push(fullKey);
    }
  }
  return out;
}

const todoKeys = collectLeafKeys(enTranslation).sort();
const todoSidecar = {
  _meta: {
    locale: localeCode,
    name: localeName,
    status: '__TODO__',
    note: 'Keys listed here still contain English placeholder text and MUST be reviewed by native speakers before production use.'
  },
  keys: todoKeys
};

fs.writeFileSync(TODO_SIDECAR_PATH, JSON.stringify(todoSidecar, null, 2) + '\n', 'utf8');

console.log(`✅ Created ${localeCode}/translation.json`);
console.log(`✅ Created ${localeCode}/translation.todo.json (${todoKeys.length} keys marked "__TODO__")`);
console.log(`⚠️  This file contains English placeholder text.`);
console.log(`    Replace with ${localeName} translations before production use.`);
