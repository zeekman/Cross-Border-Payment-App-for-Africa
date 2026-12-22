const fs = require('fs');
const path = require('path');
const logger = require('./logger');

/**
 * Magic-byte signatures for supported MIME types.
 * Maps MIME type → array of possible byte-signature arrays.
 */
const MAGIC_SIGNATURES = {
  'image/jpeg': [[0xFF, 0xD8, 0xFF]],
  'image/png':  [[0x89, 0x50, 0x4E, 0x47]],
  'image/gif':  [[0x47, 0x49, 0x46, 0x38, 0x37, 0x61], [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]],
  'application/pdf': [[0x25, 0x50, 0x44, 0x46]],
};

/**
 * MIME types that are never allowed for upload, regardless of declared type
 * or magic bytes (active content that can execute script in a browser).
 */
const BLOCKED_MIME_TYPES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
  'application/x-shockwave-flash',
  'text/javascript',
  'application/javascript',
]);

/**
 * File extensions that are never allowed for upload.
 */
const BLOCKED_EXTENSIONS = new Set([
  '.svg', '.svgz', '.html', '.htm', '.xhtml', '.xht', '.xml', '.js', '.mjs',
  '.swf', '.shtml', '.shtm', '.php', '.phtml', '.jsp', '.asp', '.aspx',
]);

/**
 * Number of leading bytes read when sniffing file content for active markup.
 */
const SNIFF_BYTES = 4096;

/**
 * Strip a UTF-8 BOM and leading whitespace from a buffer's text content.
 *
 * @param {Buffer} buf - Buffer to decode.
 * @returns {string} Lower-cased leading text.
 */
function leadingText(buf) {
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  return text.replace(/^\s+/, '').toLowerCase();
}

/**
 * Detect whether a buffer's leading content looks like SVG or HTML markup.
 * Catches polyglots that declare an image MIME type but contain markup.
 *
 * @param {Buffer} buf - Buffer containing (at least) the first bytes of the file.
 * @returns {boolean} True if the content appears to be SVG or HTML.
 */
function looksLikeSvgOrHtml(buf) {
  if (!buf || buf.length === 0) return false;
  const head = leadingText(buf);
  if (head.startsWith('<svg')) return true;
  if (head.startsWith('<!doctype html')) return true;
  if (head.startsWith('<html')) return true;
  if (head.startsWith('<head')) return true;
  if (head.startsWith('<body')) return true;
  if (head.startsWith('<script')) return true;
  if (head.startsWith('<?xml')) {
    // XML declaration: treat as SVG/HTML if it mentions svg or html.
    const snippet = head.slice(0, SNIFF_BYTES);
    if (snippet.includes('<svg') || snippet.includes('<html')) return true;
  }
  return false;
}

/**
 * Check whether a MIME type is explicitly blocked (SVG, HTML, active content).
 *
 * @param {string} mimeType - Declared MIME type.
 * @returns {boolean} True if the MIME type is blocked.
 */
function isBlockedMimeType(mimeType) {
  if (!mimeType) return false;
  return BLOCKED_MIME_TYPES.has(String(mimeType).toLowerCase().split(';')[0].trim());
}

/**
 * Check whether a filename has a blocked extension.
 *
 * @param {string} filename - Original or stored filename.
 * @returns {boolean} True if the extension is blocked.
 */
function isBlockedExtension(filename) {
  if (!filename) return false;
  const ext = path.extname(String(filename)).toLowerCase();
  return BLOCKED_EXTENSIONS.has(ext);
}

/**
 * Read the first SNIFF_BYTES of a file and check for SVG/HTML markup.
 *
 * @param {string} filePath - Absolute path to the file.
 * @returns {boolean} True if the file content looks like SVG or HTML.
 */
function fileLooksLikeSvgOrHtml(filePath) {
  const buf = Buffer.alloc(SNIFF_BYTES);
  const fd = fs.openSync(filePath, 'r');
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(fd, buf, 0, SNIFF_BYTES, 0);
  } finally {
    fs.closeSync(fd);
  }
  return looksLikeSvgOrHtml(buf.subarray(0, bytesRead));
}

/**
 * Validate an uploaded file against the support-upload policy: reject blocked
 * MIME types/extensions, reject SVG/HTML content (polyglots), and require the
 * bytes to match the declared MIME type's magic signature.
 *
 * @param {string} filePath - Absolute path to the uploaded file.
 * @param {string} mimeType - Declared MIME type.
 * @param {string} [originalName] - Original filename, if available.
 * @returns {{ ok: boolean, reason?: string }} Validation result.
 */
function validateUpload(filePath, mimeType, originalName) {
  if (isBlockedMimeType(mimeType)) {
    return { ok: false, reason: 'blocked_mime_type' };
  }
  if (isBlockedExtension(originalName)) {
    return { ok: false, reason: 'blocked_extension' };
  }
  if (fileLooksLikeSvgOrHtml(filePath)) {
    return { ok: false, reason: 'svg_or_html_content' };
  }
  if (!matchesMagicBytes(filePath, mimeType)) {
    return { ok: false, reason: 'magic_bytes_mismatch' };
  }
  return { ok: true };
}

/**
 * Maps MIME types to standard file extensions.
 */
const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
};

/**
 * Read the first bytes of a file and compare against known magic-byte
 * signatures for the declared MIME type.
 *
 * @param {string} filePath - Absolute path to the uploaded file.
 * @param {string} mimeType - Declared MIME type (e.g. "image/jpeg").
 * @returns {boolean} True if file bytes match at least one signature for the type.
 */
function matchesMagicBytes(filePath, mimeType) {
  const signatures = MAGIC_SIGNATURES[mimeType];
  if (!signatures) return false;

  const maxLen = Math.max(...signatures.map(s => s.length));
  const buf = Buffer.alloc(maxLen);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buf, 0, maxLen, 0);
  } finally {
    fs.closeSync(fd);
  }

  return signatures.some(sig =>
    sig.every((byte, i) => buf[i] === byte)
  );
}

/**
 * Scan a file with ClamAV (clamscan). If ClamAV is not configured
 * or unavailable, log a warning and skip (return false).
 *
 * @param {string} filePath - Absolute path to the file to scan.
 * @returns {Promise<boolean>} True if the file is infected.
 */
async function tryClamScan(filePath) {
  try {
    // eslint-disable-next-line import/no-extraneous-dependencies
    const NodeClam = require('clamscan');
    const scanner = await new NodeClam().init();
    const { isInfected } = await scanner.scanFile(filePath);
    return isInfected;
  } catch {
    logger.warn('ClamAV not configured — skipping malware scan', { filePath });
    return false;
  }
}

/**
 * Compute the SHA-256 hash of a file.
 *
 * @param {string} filePath - Absolute path to the file.
 * @returns {Promise<string>} Hex-encoded SHA-256 digest.
 */
async function computeSha256(filePath) {
  const crypto = require('crypto');
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  return new Promise((resolve, reject) => {
    stream.pipe(hash).on('finish', () => resolve(hash.read().toString('hex')));
    stream.on('error', reject);
  });
}

/**
 * Delete a single file from disk, swallowing errors.
 *
 * @param {string} filePath - Absolute path to delete.
 */
function cleanupFile(filePath) {
  if (!filePath) return;
  try { fs.unlinkSync(filePath); } catch { /* ignore */ }
}

/**
 * Delete an array of files from disk, swallowing errors.
 *
 * @param {Array<{path: string}>|null} files - Array of file objects with a `path` property.
 */
function cleanupFiles(files) {
  if (!files) return;
  for (const f of files) {
    cleanupFile(f.path);
  }
}

module.exports = {
  MAGIC_SIGNATURES,
  MIME_EXTENSIONS,
  BLOCKED_MIME_TYPES,
  BLOCKED_EXTENSIONS,
  matchesMagicBytes,
  looksLikeSvgOrHtml,
  fileLooksLikeSvgOrHtml,
  isBlockedMimeType,
  isBlockedExtension,
  validateUpload,
  tryClamScan,
  computeSha256,
  cleanupFile,
  cleanupFiles,
};

