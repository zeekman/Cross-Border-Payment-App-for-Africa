const router = require('express').Router();
const generateStellarToml = require('../config/stellar.toml');

// SEP-1 requires this file at the root path `/.well-known/stellar.toml`.
// It is intentionally excluded from API versioning (see docs/api-versioning.md)
// and must never be mounted under `/api/v1` or `/api`.
router.get('/.well-known/stellar.toml', (req, res) => {
  const toml = generateStellarToml();
  res.set('Content-Type', 'text/plain');
  res.set('Access-Control-Allow-Origin', '*');
  res.send(toml);
});

module.exports = router;