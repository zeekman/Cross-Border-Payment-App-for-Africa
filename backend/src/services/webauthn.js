const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');

/**
 * Relying Party config derived from FRONTEND_URL (same origin used for CORS elsewhere).
 * rpID must be the bare hostname (no scheme/port); origin must be the full URL the
 * browser sent the WebAuthn ceremony from.
 */
function getRpConfig() {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const rpID = new URL(frontendUrl).hostname;
  return { rpName: 'AfriPay', rpID, origin: frontendUrl };
}

/**
 * Revoke all WebAuthn-bound sessions for a user.
 *
 * Sessions that were established via a WebAuthn (passkey) ceremony are marked in the
 * sessions table (e.g. `webauthn_credential_id` / `auth_method = 'webauthn'`). On a
 * password reset we must invalidate those alongside session families and refresh
 * tokens so that a compromised password cannot be used to keep a passkey-bound
 * session alive.
 *
 * The helper is defensive: it tolerates schemas where the WebAuthn columns are absent
 * (older deployments) and never throws on a missing table/column, returning a count of
 * revoked sessions instead.
 *
 * @param {object} db - A pg Pool/Client (or any object exposing `.query`).
 * @param {string|number} userId - The user whose WebAuthn-bound sessions should be revoked.
 * @param {object} [options]
 * @param {string} [options.reason='password_reset'] - Reason recorded on the revocation.
 * @returns {Promise<number>} Number of WebAuthn-bound sessions revoked.
 */
async function revokeWebAuthnSessions(db, userId, options = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('revokeWebAuthnSessions requires a database client with a query method');
  }
  if (userId === undefined || userId === null) {
    throw new Error('revokeWebAuthnSessions requires a userId');
  }

  const reason = options.reason || 'password_reset';

  // Preferred path: sessions carry an explicit WebAuthn marker. We revoke (rather than
  // delete) so that audit trails and "session revoked" events remain queryable.
  const queries = [
    // Schema variant A: dedicated webauthn_credential_id column on sessions.
    `UPDATE sessions
        SET revoked_at = NOW(),
            revoked_reason = $2
      WHERE user_id = $1
        AND revoked_at IS NULL
        AND webauthn_credential_id IS NOT NULL`,
    // Schema variant B: auth_method discriminator.
    `UPDATE sessions
        SET revoked_at = NOW(),
            revoked_reason = $2
      WHERE user_id = $1
        AND revoked_at IS NULL
        AND auth_method = 'webauthn'`,
  ];

  let revoked = 0;

  for (const sql of queries) {
    try {
      const result = await db.query(sql, [userId, reason]);
      revoked += result && typeof result.rowCount === 'number' ? result.rowCount : 0;
    } catch (err) {
      // 42703 = undefined_column, 42P01 = undefined_table. These simply mean this
      // deployment does not use that schema variant; try the next one.
      const code = err && err.code;
      if (code === '42703' || code === '42P01') {
        continue;
      }
      throw err;
    }
  }

  return revoked;
}

module.exports = {
  getRpConfig,
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  revokeWebAuthnSessions,
};