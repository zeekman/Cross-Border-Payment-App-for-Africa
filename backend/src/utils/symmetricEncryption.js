'use strict';

/**
 * OWNERSHIP (BE-039): this module owns ALL server-secret-keyed symmetric
 * encryption — anything deriving its key from an env var
 * (ENCRYPTION_KEY, WEBHOOK_SECRET_ENCRYPTION_KEY) rather than from a
 * counterparty's public key. Currently: AES-256-GCM for webhook secrets and
 * AES-256-CBC for Stellar private keys.
 *
 * It does NOT own asymmetric, per-recipient payload encryption (e.g. memo
 * encryption keyed to a Stellar public key) — that lives in
 * utils/encryption.js. The two modules are intentionally separate: this one
 * has a hard dependency on server-held secrets and must never take a
 * recipient-supplied key as input; utils/encryption.js must never read
 * process.env directly. Keep new AES/HMAC helpers here, not in
 * utils/encryption.js.
 */

const crypto = require('crypto');

// ---------------------------------------------------------------------------
// AES-256-GCM — webhook secret encryption (WEBHOOK_SECRET_ENCRYPTION_KEY)
// ---------------------------------------------------------------------------

const GCM_ALGORITHM = 'aes-256-gcm';

function getKey() {
  const hex = process.env.WEBHOOK_SECRET_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error('WEBHOOK_SECRET_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  }
  return Buffer.from(hex, 'hex');
}

function encryptSecret(plaintext) {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(GCM_ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Layout: 12-byte IV | 16-byte GCM tag | ciphertext
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

function decryptSecret(ciphertext) {
  const key = getKey();
  const buf = Buffer.from(ciphertext, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const encrypted = buf.subarray(28);
  const decipher = crypto.createDecipheriv(GCM_ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// AES-256-CBC — Stellar secret-key encryption (ENCRYPTION_KEY)
//
// deriveAesKey() hashes the raw ENCRYPTION_KEY env var through SHA-256 to
// produce a uniform 32-byte key regardless of the input length or character
// set.  This is safer than truncation (.slice(0,32)) because:
//   - Any input length works (UUID, passphrase, base64 string, …)
//   - All entropy in the original secret is mixed into the derived key
//   - The key space remains uniformly distributed
//
// The same approach is used by channelAccountPool.js (getEncryptionKey()).
// ---------------------------------------------------------------------------

/**
 * Derive a 32-byte AES key from ENCRYPTION_KEY via SHA-256.
 *
 * @param {string} [rawKey] - Override; defaults to process.env.ENCRYPTION_KEY.
 *   Pass explicitly in tests to avoid mutating the environment.
 * @returns {Buffer} 32-byte key buffer ready for createCipheriv / createDecipheriv.
 * @throws {Error} if ENCRYPTION_KEY is not set or is shorter than 16 characters.
 */
function deriveAesKey(rawKey) {
  const key = rawKey !== undefined ? rawKey : process.env.ENCRYPTION_KEY;
  if (!key || key.length === 0) {
    throw new Error('ENCRYPTION_KEY is not set. Configure it in your environment.');
  }
  if (key.length < 16) {
    throw new Error(
      `ENCRYPTION_KEY is too short (${key.length} chars). Minimum 16 characters required; 32+ recommended.`,
    );
  }
  return crypto.createHash('sha256').update(key, 'utf8').digest();
}

/**
 * Decrypt an AES-256-CBC ciphertext that was produced with a key derived via
 * deriveAesKey().  The expected ciphertext format is "<iv_hex>:<ciphertext_hex>".
 *
 * @param {string} encryptedValue - "<iv_hex>:<ciphertext_hex>"
 * @param {string} [rawKey]       - Override for ENCRYPTION_KEY (used in tests).
 * @returns {string} Decrypted plaintext.
 */
function decryptAesCbc(encryptedValue, rawKey) {
  const key = deriveAesKey(rawKey);
  const [ivHex, encryptedHex] = encryptedValue.split(':');
  if (!ivHex || !encryptedHex) {
    throw new Error('Invalid encrypted format: expected "<iv_hex>:<ciphertext_hex>"');
  }
  const iv = Buffer.from(ivHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return decipher.update(encryptedHex, 'hex', 'utf8') + decipher.final('utf8');
}

/**
 * Encrypt a plaintext string with AES-256-CBC using a key derived from
 * ENCRYPTION_KEY (or the provided rawKey override).
 * Returns "<iv_hex>:<ciphertext_hex>".
 *
 * Used in tests and tooling — production encryption of wallet keys is
 * handled at registration time by authController.js.
 *
 * @param {string} plaintext  - Value to encrypt.
 * @param {string} [rawKey]   - Override for ENCRYPTION_KEY.
 * @returns {string} "<iv_hex>:<ciphertext_hex>"
 */
function encryptAesCbc(plaintext, rawKey) {
  const key = deriveAesKey(rawKey);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const encrypted = cipher.update(plaintext, 'utf8', 'hex') + cipher.final('hex');
  return iv.toString('hex') + ':' + encrypted;
}

// ---------------------------------------------------------------------------
// BE-225: KYC document envelope encryption (KYC_ENCRYPTION_KEY)
// Each file gets a random 256-bit data key (AES-256-GCM). The data key is
// wrapped with the master key (AES-256-GCM) and stored alongside iv/tag.
// ---------------------------------------------------------------------------

function getKycMasterKey() {
  const hex = process.env.KYC_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error('KYC_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  }
  return Buffer.from(hex, 'hex');
}

function wrapKey(dataKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(GCM_ALGORITHM, getKycMasterKey(), iv);
  const enc = Buffer.concat([cipher.update(dataKey), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

function unwrapKey(wrapped) {
  const [iv, tag, enc] = String(wrapped).split('.').map((p) => Buffer.from(p, 'base64'));
  const decipher = crypto.createDecipheriv(GCM_ALGORITHM, getKycMasterKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

/** Encrypt a document buffer. Returns { ciphertext, iv, tag, wrapped_key }. */
function encryptDocument(plaintext) {
  const dataKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(GCM_ALGORITHM, dataKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ciphertext,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    wrapped_key: wrapKey(dataKey),
  };
}

/** Returns a decipher stream for an encrypted document (auth-tag checked at end). */
function createDocumentDecipher({ iv, tag, wrapped_key }) {
  const decipher = crypto.createDecipheriv(GCM_ALGORITHM, unwrapKey(wrapped_key), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return decipher;
}

function decryptDocument(ciphertext, meta) {
  const decipher = createDocumentDecipher(meta);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

// ---------------------------------------------------------------------------
// Versioned keyring encryption for custodial secret keys (issue #1653)
//
// Ciphertext format: "v{n}:{iv}:{tag}:{data}" (base64 iv/tag/data, AES-256-GCM).
// Legacy records (no "v{n}:" prefix) are treated as v1 and decrypted with the
// legacy AES-256-CBC scheme (deriveAesKey + "<iv_hex>:<ciphertext_hex>").
//
// Keyring env vars:
//   ENCRYPTION_KEYS       - comma-separated "n:<secret>" pairs, e.g. "1:abc,2:def"
//   ENCRYPTION_ACTIVE_KEY - version number used for new encryptions (default: max)
// ---------------------------------------------------------------------------

const VERSIONED_RE = /^v(\d+):([^:]+):([^:]+):([^:]+)$/;

function parseKeyring(env = process.env) {
  const raw = env.ENCRYPTION_KEYS;
  const keys = new Map();
  if (raw && raw.trim()) {
    for (const entry of raw.split(',')) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const idx = trimmed.indexOf(':');
      if (idx <= 0) {
        throw new Error('ENCRYPTION_KEYS entries must be "version:secret" pairs');
      }
      const version = Number(trimmed.slice(0, idx));
      const secret = trimmed.slice(idx + 1);
      if (!Number.isInteger(version) || version < 1) {
        throw new Error('ENCRYPTION_KEYS version must be a positive integer');
      }
      if (!secret || secret.length < 16) {
        throw new Error(`ENCRYPTION_KEYS entry for version ${version} is too short`);
      }
      if (keys.has(version)) {
        throw new Error(`ENCRYPTION_KEYS has duplicate version ${version}`);
      }
      keys.set(version, crypto.createHash('sha256').update(secret, 'utf8').digest());
    }
  }
  // Legacy single-key deployments: ENCRYPTION_KEY is treated as version 1.
  if (!keys.has(1) && env.ENCRYPTION_KEY) {
    keys.set(1, deriveAesKey(env.ENCRYPTION_KEY));
  }
  if (keys.size === 0) {
    throw new Error('No encryption keys configured (set ENCRYPTION_KEYS or ENCRYPTION_KEY)');
  }
  let active = env.ENCRYPTION_ACTIVE_KEY ? Number(env.ENCRYPTION_ACTIVE_KEY) : Math.max(...keys.keys());
  if (!Number.isInteger(active) || !keys.has(active)) {
    throw new Error(`ENCRYPTION_ACTIVE_KEY (${env.ENCRYPTION_ACTIVE_KEY}) is not present in ENCRYPTION_KEYS`);
  }
  return { keys, active };
}

function validateKeyring(env = process.env) {
  return parseKeyring(env);
}

function encryptVersioned(plaintext, env = process.env) {
  const { keys, active } = parseKeyring(env);
  const key = keys.get(active);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(GCM_ALGORITHM, key, iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v${active}:${iv.toString('base64')}:${tag.toString('base64')}:${data.toString('base64')}`;
}

function decryptVersioned(ciphertext, env = process.env) {
  const { keys } = parseKeyring(env);
  const match = VERSIONED_RE.exec(ciphertext);
  if (!match) {
    // Legacy record: AES-256-CBC with ENCRYPTION_KEY (treated as v1).
    return decryptAesCbc(ciphertext, env.ENCRYPTION_KEY);
  }
  const version = Number(match[1]);
  const key = keys.get(version);
  if (!key) {
    throw new Error(`No encryption key configured for ciphertext version ${version}`);
  }
  const iv = Buffer.from(match[2], 'base64');
  const tag = Buffer.from(match[3], 'base64');
  const data = Buffer.from(match[4], 'base64');
  const decipher = crypto.createDecipheriv(GCM_ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function ciphertextVersion(ciphertext) {
  const match = VERSIONED_RE.exec(ciphertext);
  return match ? Number(match[1]) : 1;
}

module.exports = {
  // AES-256-GCM envelope (KYC documents)
  encryptDocument,
  decryptDocument,
  createDocumentDecipher,
  // AES-256-GCM (webhook secrets)
  encryptSecret,
  decryptSecret,
  // AES-256-CBC (Stellar private keys)
  deriveAesKey,
  encryptAesCbc,
  decryptAesCbc,
  // Versioned keyring (custodial secret keys)
  parseKeyring,
  validateKeyring,
  encryptVersioned,
  decryptVersioned,
  ciphertextVersion,
};
