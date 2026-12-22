/**
 * SEP-10 web-auth challenge/response.
 *
 * home_domain matching rule (see BE-014):
 * The challenge transaction's manage_data operation name MUST be exactly
 * `${HOME_DOMAIN} auth` — an EXACT, CASE-SENSITIVE string comparison against
 * the server's configured home domain. No substring, prefix, or suffix match
 * is permitted, and the domain is never normalized (no case-folding, no
 * trailing-dot stripping) before comparison, because doing so would let a
 * client authenticate a transaction whose operation name reads e.g.
 * `afripay.app.attacker.com auth`, `AfriPay.App auth`, or `afripay.app. auth`
 * as if it were `afripay.app auth`. Any deviation is rejected.
 */
'use strict';

const StellarSDK = require('@stellar/stellar-sdk');
const crypto = require('crypto');
const db = require('../db');
const cache = require('../utils/cache');
const logger = require('../utils/logger');

const SEP10_SIGNING_SECRET = process.env.SEP10_SIGNING_SECRET;
let SERVER_KEYPAIR;

if (SEP10_SIGNING_SECRET) {
  SERVER_KEYPAIR = StellarSDK.Keypair.fromSecret(SEP10_SIGNING_SECRET);
} else if (process.env.NODE_ENV === 'production') {
  throw new Error(
    'SEP10_SIGNING_SECRET must be set in production. ' +
    'Set it to a Stellar secret key (starting with S) to enable deterministic SEP-10 signing.'
  );
} else {
  SERVER_KEYPAIR = StellarSDK.Keypair.random();
}
const CHALLENGE_TIMEOUT = 15 * 60 * 1000; // 15 minutes
const HOME_DOMAIN = process.env.SEP10_HOME_DOMAIN || 'afripay.app';
const EXPIRY_BUFFER_SECONDS = 60; // refresh if token expires within 60s
const SEP10_TOKEN_TTL = 24 * 60 * 60; // 24h default anchor token lifetime

// In-memory mutex map to prevent concurrent re-auth for the same user
const _refreshLocks = new Map();

function networkPassphrase() {
  return process.env.STELLAR_NETWORK === 'mainnet'
    ? StellarSDK.Networks.PUBLIC
    : StellarSDK.Networks.TESTNET;
}

// ---------------------------------------------------------------------------
// Challenge / Verify (existing behaviour, unchanged)
// ---------------------------------------------------------------------------

function generateChallenge(clientPublicKey) {
  const transaction = new StellarSDK.TransactionBuilder(
    new StellarSDK.Account(SERVER_KEYPAIR.publicKey(), '0'),
    { fee: StellarSDK.BASE_FEE, networkPassphrase: networkPassphrase() }
  )
    .addOperation(
      StellarSDK.Operation.manageData({
        name: `${HOME_DOMAIN} auth`,
        value: crypto.randomBytes(32).toString('hex'),
      })
    )
    .setTimeout(CHALLENGE_TIMEOUT / 1000)
    .build();

  transaction.sign(SERVER_KEYPAIR);
  return transaction.toEnvelope().toXDR('base64');
}

/**
 * SEP-10 compliant error body (see SEP-10 §"Error responses").
 */
function sep10Error(code, message) {
  const err = new Error(message || code);
  err.sep10 = true;
  err.code = code;
  return err;
}

/**
 * Extract the base account (G…) from a SEP-10 subject, which may be a plain
 * G… key, a muxed M… address, or a G…:memo form.
 */
function baseAccountFromSubject(subject) {
  if (typeof subject !== 'string' || !subject) return null;
  const withoutMemo = subject.split(':')[0];
  try {
    if (withoutMemo.startsWith('M')) {
      return StellarSDK.MuxedAccount.fromAddress(withoutMemo, '0').accountId();
    }
    if (withoutMemo.startsWith('G')) {
      StellarSDK.Keypair.fromPublicKey(withoutMemo);
      return withoutMemo;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Verify a SEP-10 challenge transaction.
 *
 * Enforces:
 *  - exact, case-sensitive `${HOME_DOMAIN} auth` manage_data op
 *  - optional `web_auth_domain` manage_data op matching the configured domain
 *  - optional `client_domain` manage_data op verified against the client's
 *    stellar.toml SIGNING_KEY
 *  - ~15 minute timebounds
 *  - server signature
 *  - client signature meeting the account's medium threshold, using the
 *    account's current signers (master weight 0 accounts must sign with a
 *    weighted signer)
 *
 * Returns true/false for backwards compatibility; throws a SEP-10 error
 * (err.sep10 === true, err.code) when `opts.throwOnError` is set.
 */
async function verifyChallenge(clientPublicKey, signedXDR, opts = {}) {
  const fail = (code, message) => {
    if (opts.throwOnError) throw sep10Error(code, message);
    return false;
  };

  try {
    const transaction = StellarSDK.TransactionBuilder.fromXDR(signedXDR, networkPassphrase());

    // Exact, case-sensitive match on the manage_data operation name against
    // the configured home domain. Reject anything that merely contains,
    // starts with, or ends with the expected value (sub-domain spoofing,
    // trailing-dot spoofing, case-mismatch spoofing).
    const expectedName = `${HOME_DOMAIN} auth`;
    const manageDataOps = (transaction.operations || []).filter(op => op.type === 'manageData');
    const manageDataOp = manageDataOps.find(op => op.name === expectedName);
    if (!manageDataOp) return fail('invalid_home_domain', 'Challenge home_domain does not match');

    // web_auth_domain, when present, must match the configured web auth domain.
    const webAuthOp = manageDataOps.find(op => op.name === 'web_auth_domain');
    if (webAuthOp) {
      const expectedWebAuth = process.env.SEP10_WEB_AUTH_DOMAIN || HOME_DOMAIN;
      const value = webAuthOp.value ? webAuthOp.value.toString() : '';
      if (value !== expectedWebAuth) {
        return fail('invalid_web_auth_domain', 'Challenge web_auth_domain does not match');
      }
    }

    // client_domain, when present, must be verified against the client's
    // stellar.toml SIGNING_KEY.
    const clientDomainOp = manageDataOps.find(op => op.name === 'client_domain');
    if (clientDomainOp) {
      const clientDomain = clientDomainOp.value ? clientDomainOp.value.toString() : '';
      const ok = await verifyClientDomain(clientDomain, transaction);
      if (!ok) return fail('invalid_client_domain', 'Challenge client_domain could not be verified');
    }

    // Timebounds: must be present and within ~15 minutes.
    const tb = transaction.timeBounds;
    if (!tb || !tb.maxTime) return fail('invalid_timebounds', 'Challenge missing timebounds');
    const now = Math.floor(Date.now() / 1000);
    const maxTime = Number(tb.maxTime);
    const minTime = Number(tb.minTime || 0);
    if (maxTime - minTime > CHALLENGE_TIMEOUT / 1000 + 60) {
      return fail('invalid_timebounds', 'Challenge timebounds too wide');
    }
    if (now > maxTime || (minTime && now < minTime)) {
      return fail('challenge_expired', 'Challenge has expired');
    }

    // Verify server signed it
    const serverSigned = transaction.signatures.some(sig => {
      try {
        return StellarSDK.Keypair.fromPublicKey(SERVER_KEYPAIR.publicKey()).verify(transaction.hash(), sig.signature());
      } catch { return false; }
    });
    if (!serverSigned) return fail('invalid_signature', 'Challenge not signed by server');

    // Verify client signature against the account's medium threshold using
    // current signers. Master weight 0 accounts must sign with a weighted signer.
    const baseAccount = baseAccountFromSubject(clientPublicKey);
    if (!baseAccount) return fail('invalid_account', 'Invalid account subject');

    let signers;
    let thresholds;
    try {
      const { getAccountSigners } = require('./stellar');
      const info = await getAccountSigners(baseAccount);
      signers = info.signers || [];
      thresholds = info.thresholds || {};
    } catch {
      return fail('invalid_account', 'Unable to load account signers');
    }

    const mediumThreshold = Number(thresholds.med_threshold || 0);
    let weight = 0;
    for (const sig of transaction.signatures) {
      for (const signer of signers) {
        if (signer.weight <= 0) continue;
        try {
          const kp = StellarSDK.Keypair.fromPublicKey(signer.key);
          if (kp.verify(transaction.hash(), sig.signature())) {
            weight += signer.weight;
          }
        } catch { /* non-ed25519 signer types are skipped */ }
      }
    }
    if (weight < mediumThreshold || weight === 0) {
      return fail('invalid_signature', 'Challenge signature does not meet threshold');
    }
    return true;
  } catch (err) {
    if (err && err.sep10) throw err;
    return fail('invalid_challenge', 'Malformed challenge transaction');
  }
}

/**
 * Fetch the client's stellar.toml and verify the challenge was signed by the
 * SIGNING_KEY advertised there.
 */
async function verifyClientDomain(clientDomain, transaction) {
  if (!clientDomain || !/^[a-zA-Z0-9.-]+$/.test(clientDomain)) return false;
  try {
    const res = await fetch(`https://${clientDomain}/.well-known/stellar.toml`);
    if (!res.ok) return false;
    const toml = await res.text();
    const match = toml.match(/^\s*SIGNING_KEY\s*=\s*"([^"]+)"/m);
    if (!match) return false;
    const signingKey = match[1];
    return transaction.signatures.some(sig => {
      try {
        return StellarSDK.Keypair.fromPublicKey(signingKey).verify(transaction.hash(), sig.signature());
      } catch { return false; }
    });
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Session store helpers
// ---------------------------------------------------------------------------

function sep10SessionKey(userId) {
  return `sep10:session:${userId}`;
}

/**
 * Persist a SEP-10 token alongside its expiry in the session store (Redis or DB).
 */
async function storeSession(userId, token, expAt) {
  const ttl = Math.max(1, expAt - Math.floor(Date.now() / 1000));
  await cache.set(sep10SessionKey(userId), { token, exp: expAt }, ttl);
}

/**
 * Retrieve the current SEP-10 session for a user.
 * Returns { token, exp } or null.
 */
async function getSession(userId) {
  return cache.get(sep10SessionKey(userId));
}

async function deleteSession(userId) {
  await cache.del(sep10SessionKey(userId));
}

// ---------------------------------------------------------------------------
// Near-expiry detection & silent refresh
// ---------------------------------------------------------------------------

/**
 * Return a valid SEP-10 token for the user, transparently refreshing if near expiry.
 *
 * @param {string} userId
 * @param {Function} reauthFn - async (userId) => { token, exp } — called to get fresh token.
 *   If null (e.g. hardware wallet), throws SEP10_REAUTH_REQUIRED.
 */
async function getValidToken(userId, reauthFn = null) {
  const session = await getSession(userId);
  const now = Math.floor(Date.now() / 1000);

  if (session && session.exp - now > EXPIRY_BUFFER_SECONDS) {
    return session.token; // still fresh
  }

  // Near expiry or no session — attempt silent refresh
  return _withLock(userId, async () => {
    // Re-check inside lock (another concurrent call may have refreshed already)
    const fresh = await getSession(userId);
    if (fresh && fresh.exp - Math.floor(Date.now() / 1000) > EXPIRY_BUFFER_SECONDS) {
      return fresh.token;
    }

    if (!reauthFn) {
      const err = new Error('SEP-10 re-authentication required');
      err.code = 'SEP10_REAUTH_REQUIRED';
      throw err;
    }

    logger.info('SEP-10 token near expiry — silent refresh', { userId });
    let result;
    try {
      result = await reauthFn(userId);
    } catch (e) {
      logger.error('SEP-10 silent refresh failed', { userId, error: e.message });
      const err = new Error('SEP10_REAUTH_REQUIRED');
      err.code = 'SEP10_REAUTH_REQUIRED';
      throw err;
    }

    await storeSession(userId, result.token, result.exp || Math.floor(Date.now() / 1000) + SEP10_TOKEN_TTL);
    return result.token;
  });
}

// Simple per-key async mutex
function _withLock(key, fn) {
  const existing = _refreshLocks.get(key);
  const promise = (existing || Promise.resolve()).then(() => fn()).finally(() => {
    if (_refreshLocks.get(key) === promise) _refreshLocks.delete(key);
  });
  _refreshLocks.set(key, promise);
  return promise;
}

module.exports = {
  generateChallenge,
  verifyChallenge,
  baseAccountFromSubject,
  sep10Error,
  HOME_DOMAIN,
  storeSession,
  getSession,
  deleteSession,
  getValidToken,
  SERVER_KEYPAIR,
  EXPIRY_BUFFER_SECONDS,
};
