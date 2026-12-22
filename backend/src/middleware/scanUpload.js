'use strict';
/**
 * Runs an uploaded file (req.file, populated by a prior multer middleware)
 * through the malware scanner before the request is allowed to continue.
 *
 * On a hit, the file is quarantined (moved, not deleted) so support/admin
 * can investigate, and the request is rejected with a generic error.
 * Apply this after any upload middleware built on fileValidation-style
 * MIME/size checks — currently kycUpload.js; wire in future upload
 * pipelines (support attachments, dispute evidence) the same way once they
 * accept raw files.
 */
const fs = require('fs/promises');
const path = require('path');
const { scanBuffer } = require('../utils/malwareScan');
const logger = require('../utils/logger');

async function quarantineFile(file, reason, userId) {
  const quarantineDir = path.resolve(path.dirname(file.path), '../quarantine');
  await fs.mkdir(quarantineDir, { recursive: true });
  const quarantinePath = path.join(quarantineDir, path.basename(file.path));
  await fs.rename(file.path, quarantinePath);

  logger.warn('Uploaded file quarantined: failed malware scan', {
    originalName: file.originalname,
    quarantinePath,
    reason,
    userId,
  });
}

async function scanUpload(req, res, next) {
  // Support both single-file (req.file) and multi-file (req.files) uploads.
  let files = [];
  if (req.file) {
    files = [req.file];
  } else if (Array.isArray(req.files)) {
    files = req.files;
  } else if (req.files && typeof req.files === 'object') {
    files = Object.values(req.files).flat();
  }

  if (files.length === 0) return next();

  try {
    for (const file of files) {
      const buffer = await fs.readFile(file.path);
      const result = await scanBuffer(buffer);

      if (!result.clean) {
        await quarantineFile(file, result.reason, req.user?.userId);
        return res.status(422).json({ error: 'File failed a security scan and was rejected' });
      }
    }

    return next();
  } catch (err) {
    next(err);
  }
}

module.exports = scanUpload;
