const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const {
  MIME_EXTENSIONS,
  matchesMagicBytes,
  tryClamScan,
  cleanupFiles,
} = require('../utils/fileValidation');
const { scanUpload } = require('../utils/scanUpload');

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'application/pdf'];
const BLOCKED_MIME_TYPES = [
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
];
const BLOCKED_EXTENSIONS = ['.svg', '.svgz', '.html', '.htm', '.xhtml', '.xml'];
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB
const MAX_FILES = 3;
const MAX_TOTAL_SIZE = 10 * 1024 * 1024; // 10 MB per ticket

function isBlockedUpload(file) {
  const mime = (file.mimetype || '').toLowerCase().split(';')[0].trim();
  if (BLOCKED_MIME_TYPES.includes(mime)) return true;
  const ext = path.extname(file.originalname || '').toLowerCase();
  return BLOCKED_EXTENSIONS.includes(ext);
}

const uploadDir = path.resolve(__dirname, '../../../uploads/support');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (_req, file, cb) => {
    const ext = MIME_EXTENSIONS[file.mimetype] || path.extname(file.originalname).toLowerCase();
    cb(null, `${uuidv4()}${ext}`);
  },
});

const fileFilter = (_req, file, cb) => {
  if (isBlockedUpload(file)) {
    return cb(Object.assign(
      new Error('SVG and HTML uploads are not allowed'),
      { status: 400 }
    ));
  }
  const mime = (file.mimetype || '').toLowerCase().split(';')[0].trim();
  if (ALLOWED_MIME_TYPES.includes(mime)) {
    cb(null, true);
  } else {
    cb(Object.assign(
      new Error('Only JPEG, PNG, GIF, and PDF files are allowed'),
      { status: 400 }
    ));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES },
}).array('attachments', MAX_FILES);

async function supportUploadMiddleware(req, res, next) {
  upload(req, res, async (err) => {
    if (err) {
      cleanupFiles(req.files);
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Each file must be 5 MB or smaller' });
      }
      if (err.code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({ error: 'Maximum 3 attachments allowed per ticket' });
      }
      return res.status(400).json({ error: err.message || 'File upload error' });
    }

    if (!req.files || req.files.length === 0) {
      return next();
    }

    if (req.files.length > MAX_FILES) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'Maximum 3 attachments allowed per ticket' });
    }

    const totalSize = req.files.reduce((sum, f) => sum + (f.size || 0), 0);
    if (totalSize > MAX_TOTAL_SIZE) {
      cleanupFiles(req.files);
      return res.status(400).json({ error: 'Total attachment size must be 10 MB or smaller per ticket' });
    }

    for (const file of req.files) {
      if (isBlockedUpload(file)) {
        cleanupFiles(req.files);
        return res.status(400).json({
          error: `File "${file.originalname}" is not allowed — SVG and HTML uploads are rejected`,
        });
      }

      if (!matchesMagicBytes(file.path, file.mimetype)) {
        cleanupFiles(req.files);
        return res.status(400).json({
          error: `File "${file.originalname}" failed content validation — file content does not match declared type`,
        });
      }

      const isInfected = await tryClamScan(file.path);
      if (isInfected) {
        cleanupFiles(req.files);
        return res.status(400).json({
          error: `File "${file.originalname}" was rejected by the malware scanner`,
        });
      }

      const scanResult = await scanUpload(file.path);
      if (scanResult && scanResult.infected) {
        cleanupFiles(req.files);
        return res.status(400).json({
          error: `File "${file.originalname}" was rejected by the malware scanner`,
        });
      }
    }

    next();
  });
}

module.exports = supportUploadMiddleware;
