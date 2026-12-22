const crypto = require('crypto');
const db = require('../db');
const cache = require('../utils/cache');
const logger = require('../utils/logger');
const { encryptBuffer, decryptBuffer } = require('../utils/symmetricEncryption');
const { enqueueEmail, escapeHtml } = require('./email');

// Columns that must never leave the system, regardless of which table they
// live in. Matched case-insensitively against information_schema columns.
const SECRET_COLUMN_PATTERNS = [
  /password/i,
  /secret/i,
  /totp/i,
  /refresh_token/i,
  /backup_code/i,
  /private_key/i,
  /seed/i,
  /mnemonic/i,
  /api_key/i,
  /token_hash/i,
];

// Tables that are user-linked but intentionally excluded from the export.
const EXCLUDED_TABLES = new Set(['audit_logs', 'data_export_jobs']);

const EXPORT_TTL_SECONDS = 24 * 60 * 60;
const EXPORT_COOLDOWN_SECONDS = 24 * 60 * 60;
const EXPORT_LINK_TTL_SECONDS = 24 * 60 * 60;

function isSecretColumn(columnName) {
  return SECRET_COLUMN_PATTERNS.some((re) => re.test(columnName));
}

/**
 * Enumerate every table that has a user_id foreign key, plus the columns that
 * are safe to export. Used both by the exporter and by the coverage test.
 */
async function listUserLinkedTables() {
  const { rows } = await db.query(
    `SELECT c.table_name, c.column_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_name = c.table_name AND t.table_schema = c.table_schema
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
        AND c.table_name NOT IN ('users')
        AND EXISTS (
          SELECT 1 FROM information_schema.columns uc
           WHERE uc.table_schema = c.table_schema
             AND uc.table_name = c.table_name
             AND uc.column_name = 'user_id'
        )
      ORDER BY c.table_name, c.ordinal_position`
  );

  const tables = new Map();
  for (const row of rows) {
    if (EXCLUDED_TABLES.has(row.table_name)) continue;
    if (!tables.has(row.table_name)) tables.set(row.table_name, []);
    if (!isSecretColumn(row.column_name)) {
      tables.get(row.table_name).push(row.column_name);
    }
  }
  return tables;
}

async function buildExportPayload(userId) {
  const tables = await listUserLinkedTables();
  const payload = {};

  for (const [table, columns] of tables.entries()) {
    if (columns.length === 0) {
      payload[table] = [];
      continue;
    }
    const cols = columns.map((c) => `"${c}"`).join(', ');
    const { rows } = await db.query(
      `SELECT ${cols} FROM "${table}" WHERE user_id = $1`,
      [userId]
    );
    payload[table] = rows;
  }

  const { rows: userRows } = await db.query(
    `SELECT id, email, full_name, phone_number, created_at, updated_at
       FROM users WHERE id = $1`,
    [userId]
  );
  payload.users = userRows;

  return payload;
}

/**
 * Build a minimal, dependency-free ZIP archive (stored, no compression) from
 * a map of filename -> Buffer. Keeps the export self-contained without adding
 * a new runtime dependency.
 */
function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, data);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, end]);
}

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function runExportJob(jobId, userId) {
  try {
    const payload = await buildExportPayload(userId);
    const files = Object.entries(payload).map(([table, rows]) => [
      `${table}.json`,
      JSON.stringify(rows, null, 2),
    ]);
    const zip = buildZip(files);
    const encrypted = encryptBuffer(zip);

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    await cache.set(
      `dataexport:file:${tokenHash}`,
      { userId, encrypted: encrypted.toString('base64') },
      EXPORT_LINK_TTL_SECONDS
    );

    const downloadUrl = `${process.env.FRONTEND_URL || ''}/api/me/data-export/download?token=${token}`;

    await db.query(
      `UPDATE data_export_jobs
          SET status = 'completed', download_token_hash = $1, completed_at = NOW()
        WHERE id = $2`,
      [tokenHash, jobId]
    );

    const { rows } = await db.query('SELECT email FROM users WHERE id = $1', [userId]);
    const email = rows[0]?.email;
    if (email) {
      await enqueueEmail({
        to: email,
        subject: 'Your AfriPay data export is ready',
        html: `<p>Your personal data export is ready.</p>
               <p><a href="${escapeHtml(downloadUrl)}">Download your export</a></p>
               <p>This link expires in 24 hours and can only be used once.</p>`,
      });
    }
  } catch (err) {
    logger.error('Data export job failed', { jobId, error: err.message });
    await db.query(
      `UPDATE data_export_jobs SET status = 'failed', completed_at = NOW() WHERE id = $1`,
      [jobId]
    );
  }
}

async function startExport(userId) {
  const { rows } = await db.query(
    `INSERT INTO data_export_jobs (user_id, status)
     VALUES ($1, 'pending')
     RETURNING id, status, created_at`,
    [userId]
  );
  const job = rows[0];
  setImmediate(() => runExportJob(job.id, userId));
  return job;
}

async function getExportStatus(userId, jobId) {
  const { rows } = await db.query(
    `SELECT id, status, created_at, completed_at, download_token_hash
       FROM data_export_jobs
      WHERE id = $1 AND user_id = $2`,
    [jobId, userId]
  );
  const job = rows[0];
  if (!job) return null;

  let downloadUrl = null;
  if (job.status === 'completed' && job.download_token_hash) {
    const cached = await cache.get(`dataexport:file:${job.download_token_hash}`);
    if (cached) {
      downloadUrl = `/api/me/data-export/download?token=${job.download_token_hash}`;
    }
  }
  return {
    id: job.id,
    status: job.status,
    createdAt: job.created_at,
    completedAt: job.completed_at,
    downloadUrl,
  };
}

async function consumeDownload(token, userId) {
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const key = `dataexport:file:${tokenHash}`;
  const entry = await cache.get(key);
  if (!entry || entry.userId !== userId) return null;
  await cache.del(key);
  return decryptBuffer(Buffer.from(entry.encrypted, 'base64'));
}

module.exports = {
  listUserLinkedTables,
  buildExportPayload,
  buildZip,
  startExport,
  getExportStatus,
  consumeDownload,
  isSecretColumn,
  EXPORT_COOLDOWN_SECONDS,
  EXPORT_LINK_TTL_SECONDS,
};
