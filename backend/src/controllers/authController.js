const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { createWallet, encryptPrivateKey, addTrustline } = require('../services/stellar');
const audit = require('../services/audit');
const logger = require('../utils/logger');
const { hashPIN, comparePIN, validatePIN, checkPINStrength } = require('../services/pin');
const { sendVerificationEmail, sendPasswordResetEmail, sendBackupCodeWarningEmail, sendEmailChangeRequestedNotice, sendPasswordResetNotificationEmail } = require('../services/email');
const { validatePassword, checkBreachedPassword } = require('../utils/passwordPolicy');
const { generateSecret, verifyToken, getTokenCounter, generateBackupCodes, useBackupCode, hashBackupCode, verifyBackupCode } = require('../services/twofa');
const {
  COOKIE_NAME,
  COOKIE_OPTIONS,
  DEVICE_COOKIE_NAME,
  DEVICE_COOKIE_OPTIONS,
  signAccessToken,
  generateRefreshToken,
  refreshTokenExpiresAt,
  signDeviceToken,
  verifyDeviceToken,
  signPhoneVerificationToken,
  PHONE_VERIFICATION_TOKEN_TTL_SECONDS,
} = require('../utils/tokens');
const { setCsrfCookie } = require('../middleware/csrf');
const { issueStepUpToken } = require('../middleware/requireStepUp');
const cache = require('../utils/cache');
const { encryptSecret, decryptSecret } = require('../utils/symmetricEncryption');
const {
  getRpConfig,
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('../services/webauthn');
const { scheduleTrustlineRetry } = require('../jobs/trustlineRetry');

const { sendOTP } = require('../services/sms');
const { notify } = require('../services/notify');
const { recordSession, invalidateOtherSessions } = require('./sessionController');
const { recordSession, invalidateOtherSessions, revokeAllUserSessions } = require('./sessionController');
const { disconnectJti, disconnectUser } = require('../services/socketRegistry');

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours — email verification tokens
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes — password reset tokens
// Minimum time the forgot-password response takes, so existing and
// non-existing emails are indistinguishable by timing.
const FORGOT_PASSWORD_MIN_RESPONSE_MS = 150;
const PHONE_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const PHONE_OTP_MAX_ATTEMPTS = 5;
const PHONE_OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const PHONE_OTP_DAILY_LIMIT_PER_USER = 5;
const PHONE_OTP_DAILY_LIMIT_PER_PHONE = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEBAUTHN_CHALLENGE_TTL_SECONDS = 5 * 60; // 5 minutes
const LOCKOUT_DURATION_MINUTES = 15;
const MAX_FAILED_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MINUTES = 15;

const FORGOT_PASSWORD_MESSAGE = {
  message:
    'If an account exists for this email, you will receive password reset instructions shortly.',
};

async function recordFailedAuthAttempt(userId, req, reason = 'invalid_2fa') {
  const attemptWindowMs = ATTEMPT_WINDOW_MINUTES * 60 * 1000;
  const lockoutDurationMs = LOCKOUT_DURATION_MINUTES * 60 * 1000;
  const result = await db.query(
    `UPDATE users
     SET failed_login_attempts = CASE
       WHEN last_failed_attempt_at IS NULL
            OR (EXTRACT(EPOCH FROM (NOW() - last_failed_attempt_at)) * 1000) > $1
       THEN 1 ELSE failed_login_attempts + 1 END,
       last_failed_attempt_at = NOW(),
       locked_until = CASE
         WHEN (CASE
           WHEN last_failed_attempt_at IS NULL
                OR (EXTRACT(EPOCH FROM (NOW() - last_failed_attempt_at)) * 1000) > $1
           THEN 1 ELSE failed_login_attempts + 1 END) >= $2
         THEN NOW() + ($3 * INTERVAL '1 millisecond')
         ELSE locked_until END
     WHERE id = $4
     RETURNING failed_login_attempts, locked_until`,
    [attemptWindowMs, MAX_FAILED_ATTEMPTS, lockoutDurationMs, userId]
  );
  const updated = result.rows[0];
  if (!updated) return null;
  audit.log(userId, 'login_failure', req.ip, req.headers['user-agent'], {
    failed_attempts: updated.failed_login_attempts,
    attempts_remaining: Math.max(0, MAX_FAILED_ATTEMPTS - updated.failed_login_attempts),
    reason,
  });
  return updated;
}

function generateVerificationToken() {
  const raw = crypto.randomBytes(32).toString('hex');
  const hashed = crypto.createHash('sha256').update(raw).digest('hex');
  return { raw, hashed };
}

// Phone OTPs are keyed HMACs bound to the user, so a DB dump alone can't be
// reversed with a 10^6-entry lookup table (BE-193).
function getPhoneOtpSecret() {
  const secret = process.env.PHONE_OTP_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('PHONE_OTP_SECRET or JWT_SECRET must be set');
  return secret;
}

function hashPhoneOTP(userId, otp) {
  return crypto.createHmac('sha256', getPhoneOtpSecret()).update(`${userId}:${otp}`).digest('hex');
}

function phoneOtpMatches(storedHash, userId, otp) {
  if (typeof storedHash !== 'string' || typeof otp !== 'string') return false;
  const expected = Buffer.from(hashPhoneOTP(userId, otp), 'hex');
  const actual = Buffer.from(storedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function generatePhoneOTP(userId) {
  const raw = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0'); // 6 digits, CSPRNG
  const hashed = hashPhoneOTP(userId, raw);
  return { raw, hashed };
}

// Send log for the per-phone daily cap across accounts (BE-195).
function recordPhoneOtpSend(userId, phone) {
  return db.query('INSERT INTO phone_otp_sends (user_id, phone) VALUES ($1, $2)', [userId, phone]);
}

/** Strip HTML tags and limit length for safe storage */
function sanitizeFullName(value) {
  if (typeof value !== 'string') return '';
  // Remove any HTML/script tags
  return value.replace(/<[^>]*>/g, '').trim().slice(0, 100);
}

/** Validate E.164 phone format: +[country code][number], 8–15 digits total */
function isValidE164(phone) {
  return /^\+[1-9]\d{7,14}$/.test(phone);
}

async function register(req, res, next) {
  try {
    const { full_name: rawFullName, email, password, phone, secret_key: importedSecretKey, referral_code: referredBy } = req.body;

    // Sanitize and validate inputs
    const full_name = sanitizeFullName(rawFullName);
    if (!full_name) {
      return res.status(400).json({ error: 'full_name is required', field: 'full_name' });
    }
    if (phone && !isValidE164(phone)) {
      return res.status(400).json({ error: 'phone must be a valid E.164 number (e.g. +2348012345678)', field: 'phone' });
    }

    const existing = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const userId = uuidv4();
    const { raw, hashed } = generateVerificationToken();
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);

    // Generate unique referral code for this user
    const myReferralCode = crypto.randomBytes(5).toString('hex').toUpperCase(); // 10-char hex

    // Validate referred_by code if provided
    let validReferredBy = null;
    if (referredBy) {
      const ref = await db.query('SELECT id FROM users WHERE referral_code = $1', [referredBy]);
      if (ref.rows.length > 0) validReferredBy = referredBy;
    }

    let publicKey, encryptedSecretKey;
    if (importedSecretKey) {
      // Validate and import existing Stellar keypair
      const StellarSdk = require('@stellar/stellar-sdk');
      if (!StellarSdk.StrKey.isValidEd25519SecretSeed(importedSecretKey)) {
        return res.status(400).json({ error: 'Invalid Stellar secret key' });
      }
      const keypair = StellarSdk.Keypair.fromSecret(importedSecretKey);
      publicKey = keypair.publicKey();
      encryptedSecretKey = encryptPrivateKey(importedSecretKey);
    } else {
      ({ publicKey, encryptedSecretKey } = await createWallet());
    }

    const { raw: otpRaw, hashed: otpHashed } = phone ? generatePhoneOTP(userId) : { raw: null, hashed: null };
    const otpExpiresAt = phone ? new Date(Date.now() + PHONE_OTP_TTL_MS) : null;

    // Acquire a dedicated client so BEGIN/COMMIT are scoped to a single connection.
    // If the wallet INSERT fails the ROLLBACK will undo the user INSERT too.
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO users (id, full_name, email, password_hash, phone, email_verified, verification_token, token_expires_at, phone_verified, phone_otp_hash, phone_otp_expires_at,
                            phone_otp_attempts, phone_otp_sent_at, phone_otp_send_count, phone_otp_send_window_start)
         VALUES ($1,$2,$3,$4,$5,FALSE,$6,$7,FALSE,$8,$9,
                 0, CASE WHEN $8::varchar IS NULL THEN NULL ELSE NOW() END, CASE WHEN $8::varchar IS NULL THEN 0 ELSE 1 END, CASE WHEN $8::varchar IS NULL THEN NULL ELSE NOW() END)`,
        [userId, full_name, email, passwordHash, phone || null, hashed, expiresAt, otpHashed, otpExpiresAt]
      );
      await client.query(
        `INSERT INTO wallets (id, user_id, public_key, encrypted_secret_key) VALUES ($1,$2,$3,$4)`,
        [uuidv4(), userId, publicKey, encryptedSecretKey]
      );
      await client.query('COMMIT');
    } catch (clientErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw clientErr;
    } finally {
      client.release();
    }

    // Auto-add USDC trustline so new accounts can receive USDC immediately
    let trustline_status = 'skipped';
    if (process.env.USDC_ISSUER) {
      try {
        await addTrustline({ publicKey, encryptedSecretKey, asset: 'USDC' });
        trustline_status = 'active';
        await db.query(`UPDATE wallets SET usdc_trustline_status = 'active' WHERE public_key = $1`, [publicKey]);
      } catch (e) {
        trustline_status = 'pending';
        logger.warn('Auto USDC trustline failed', { userId, error: e.message });
        // BE-200: persisted retry (survives restarts, no secrets in closures)
        await scheduleTrustlineRetry(publicKey).catch(() => {});
      }
    }

    // Auth-critical: essential skips preferences so the user can always verify.
    await notify(userId, 'security_alert', {
      email: () => sendVerificationEmail(email, raw),
    }, { essential: true });

    if (phone && otpRaw) {
      recordPhoneOtpSend(userId, phone).catch(e => logger.warn('Phone OTP send log failed', { error: e.message }));
      notify(userId, 'security_alert', {
        sms: () => sendOTP(phone, otpRaw),
      }, { essential: true }).catch(e => logger.warn('Registration OTP SMS failed', { error: e.message }));
    }
    const body = {
      message: 'Account created. Please verify your email and phone number.',
      trustline_status,
    };
    // BE-197: no session is issued until the email is verified, so hand back a
    // 15-minute token that is valid only for POST /auth/verify-phone.
    if (phone) {
      body.phone_verification_token = signPhoneVerificationToken(userId);
      body.phone_verification_expires_in = PHONE_VERIFICATION_TOKEN_TTL_SECONDS;
    }
    res.status(201).json(body);
  } catch (err) {
    next(err);
  }
}

async function login(req, res, next) {
  try {
    const { email, password, totp_code, rememberDevice } = req.body;
    // Device-trust token now travels as an httpOnly cookie (issue #995), not a
    // client-readable header/localStorage value. Header kept as a legacy fallback
    // for callers that haven't migrated yet.
    const incomingDeviceToken = req.cookies?.[DEVICE_COOKIE_NAME] || req.headers['x-device-token'];

    const result = await db.query(
      `SELECT u.id, u.full_name, u.email, u.password_hash, u.email_verified, u.role,
              u.totp_enabled, u.totp_secret, u.failed_login_attempts, u.locked_until,
              u.last_failed_attempt_at, u.onboarding_completed, u.is_suspended, 
              u.suspension_reason, w.public_key
       FROM users u LEFT JOIN wallets w ON w.user_id = u.id
       WHERE u.email = $1`,
      [email]
    );

    const user = result.rows[0];
    const now = new Date();
    
    // Check if account is suspended
    if (user && user.is_suspended) {
      return res.status(403).json({
        error: 'Account suspended',
        reason: user.suspension_reason || 'Your account has been suspended. Please contact support.',
        code: 'ACCOUNT_SUSPENDED'
      });
    }
    
    // Lockout configuration — single source of truth for threshold and windows
    const LOCKOUT_DURATION_MINUTES = 15;
    const MAX_FAILED_ATTEMPTS = 5;
    const ATTEMPT_WINDOW_MINUTES = 15;

    // Check if account is currently locked
    if (user && user.locked_until) {
      const lockUntil = new Date(user.locked_until);
      if (now < lockUntil) {
        return res.status(423).json({
          error: `Account locked. Try again after ${lockUntil.toISOString()}`,
          locked_until: lockUntil.toISOString(),
        });
      }
      // Lock has expired — reset counters atomically before proceeding
      await db.query(
        `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_failed_attempt_at = NULL WHERE id = $1`,
        [user.id]
      );
      user.failed_login_attempts = 0;
      user.locked_until = null;
      user.last_failed_attempt_at = null;
    }

    // Verify password
    const isValidPassword = user && (await bcrypt.compare(password, user.password_hash));
    if (!user || !isValidPassword) {
      if (user) {
        // Atomic increment: use a single UPDATE...RETURNING so concurrent failed
        // logins on the same account never lose an increment (fixes #954).
        // If the last attempt was outside the window, reset the counter to 1
        // atomically in the same statement.
        const ATTEMPT_WINDOW_MS = ATTEMPT_WINDOW_MINUTES * 60 * 1000;
        const lockoutDurationMs = LOCKOUT_DURATION_MINUTES * 60 * 1000;

        const atomicResult = await db.query(
          `UPDATE users
           SET
             failed_login_attempts = CASE
               WHEN last_failed_attempt_at IS NULL
                    OR (EXTRACT(EPOCH FROM (NOW() - last_failed_attempt_at)) * 1000) > $1
               THEN 1
               ELSE failed_login_attempts + 1
             END,
             last_failed_attempt_at = NOW(),
             locked_until = CASE
               WHEN (
                 CASE
                   WHEN last_failed_attempt_at IS NULL
                        OR (EXTRACT(EPOCH FROM (NOW() - last_failed_attempt_at)) * 1000) > $1
                   THEN 1
                   ELSE failed_login_attempts + 1
                 END
               ) >= $2
               THEN NOW() + ($3 * INTERVAL '1 millisecond')
               ELSE locked_until
             END
           WHERE id = $4
           RETURNING failed_login_attempts, locked_until`,
          [ATTEMPT_WINDOW_MS, MAX_FAILED_ATTEMPTS, lockoutDurationMs, user.id]
        );

        const updated = atomicResult.rows[0];
        const failedAttempts = updated.failed_login_attempts;

        if (updated.locked_until && new Date(updated.locked_until) > now) {
          audit.log(user.id, 'account_locked', req.ip, req.headers['user-agent'], {
            reason: 'excessive_failed_login_attempts',
            attempts: failedAttempts,
            locked_until: new Date(updated.locked_until).toISOString(),
          });
          return res.status(423).json({
            error: `Account locked due to too many failed login attempts. Try again after ${new Date(updated.locked_until).toISOString()}`,
            locked_until: new Date(updated.locked_until).toISOString(),
          });
        }

        audit.log(user.id, 'login_failure', req.ip, req.headers['user-agent'], {
          failed_attempts: failedAttempts,
          attempts_remaining: MAX_FAILED_ATTEMPTS - failedAttempts,
        });
      }
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (!user.email_verified) {
      return res.status(403).json({ error: 'Please verify your email before logging in.' });
    }

    // Check if 2FA is enabled
    if (user.totp_enabled) {
      const { totp_code: totpCode, backup_code } = req.body;

      // Backup codes can be used in place of TOTP
      if (backup_code) {
        const codes = await db.query(
          `SELECT id, code_hash FROM totp_backup_codes WHERE user_id = $1 AND used_at IS NULL`,
          [user.id]
        );
        let matchedId = null;
        for (const row of codes.rows) {
          if (await verifyBackupCode(backup_code, row.code_hash)) {
            matchedId = row.id;
            break;
          }
        }
        if (!matchedId) {
          const failed = await recordFailedAuthAttempt(user.id, req);
          if (failed?.locked_until && new Date(failed.locked_until) > new Date()) {
            return res.status(423).json({
              error: `Account locked due to too many failed login attempts. Try again after ${new Date(failed.locked_until).toISOString()}`,
              locked_until: new Date(failed.locked_until).toISOString(),
            });
          }
          return res.status(401).json({ error: 'Invalid backup code' });
        }
        const consumed = await db.query(
          `UPDATE totp_backup_codes SET used_at = NOW() WHERE id = $1 AND used_at IS NULL RETURNING id`,
          [matchedId]
        );
        if (!consumed.rows.length) {
          const failed = await recordFailedAuthAttempt(user.id, req);
          if (failed?.locked_until && new Date(failed.locked_until) > new Date()) {
            return res.status(423).json({
              error: `Account locked due to too many failed login attempts. Try again after ${new Date(failed.locked_until).toISOString()}`,
              locked_until: new Date(failed.locked_until).toISOString(),
            });
          }
          return res.status(401).json({ error: 'Invalid backup code' });
        }
        const remaining = await db.query(
          `SELECT COUNT(*) AS count FROM totp_backup_codes WHERE user_id = $1 AND used_at IS NULL`,
          [user.id]
        );
        if (parseInt(remaining.rows[0].count, 10) < 3) {
          const emailRow = await db.query('SELECT email FROM users WHERE id = $1', [user.id]);
          notify(user.id, 'security_alert', {
            email: () => sendBackupCodeWarningEmail(emailRow.rows[0].email, parseInt(remaining.rows[0].count, 10)),
          }).catch(() => {});
        }
      } else {
        // Device trust token allows skipping TOTP on a previously trusted device.
        let deviceTrusted = false;
        if (incomingDeviceToken) {
          try {
            const payload = verifyDeviceToken(incomingDeviceToken);
            deviceTrusted = String(payload.userId) === String(user.id);
          } catch { /* expired or invalid — require TOTP */ }
        }
        if (!deviceTrusted && !totpCode) {
          return res.status(401).json({ error: 'TOTP code required', code: 'TOTP_REQUIRED', requires_2fa: true });
        }
        if (!deviceTrusted && !verifyToken(user.totp_secret, totpCode)) {
          return res.status(401).json({ error: 'Invalid TOTP code' });
        }
      }
    }

    // Successful login — reset attempt counters
    await db.query(
      `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_failed_attempt_at = NULL WHERE id = $1`,
      [user.id]
    );

    // Issue short-lived access token
    const token = signAccessToken({ userId: user.id, email: user.email, role: user.role });

    // Issue refresh token — store only the hash in DB, seed a new family
    const { raw, hash } = generateRefreshToken();
    const expiresAt = refreshTokenExpiresAt();
    const familyId = uuidv4();

    await db.query(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, family_id, revoked)
       VALUES ($1, $2, $3, $4, $5, FALSE)`,
      [uuidv4(), user.id, hash, expiresAt, familyId]
    );

    // Record session for remote logout support
    await recordSession(user.id, token, req, familyId).catch(() => {});

    const device_token = rememberDevice ? signDeviceToken({ userId: user.id }) : undefined;

    res.cookie(COOKIE_NAME, raw, COOKIE_OPTIONS);
    setCsrfCookie(res);
    // Set the device-trust token as an httpOnly cookie instead of returning it in the
    // JSON body — the frontend no longer stores it in localStorage (issue #995).
    if (device_token) {
      res.cookie(DEVICE_COOKIE_NAME, device_token, DEVICE_COOKIE_OPTIONS);
    }
    setCsrfCookie(res, familyId);
    audit.log(user.id, 'login_success', req.ip, req.headers['user-agent']);
    res.json({
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        wallet_address: user.public_key,
        phone_verified: user.phone_verified,
        onboarding_completed: user.onboarding_completed,
      },
    });
  } catch (err) {
    next(err);
  }
}

async function logout(req, res, next) {
  try {
    const raw = req.cookies?.[COOKIE_NAME];
    if (raw) {
      const hash = crypto.createHash('sha256').update(raw).digest('hex');
      // Delete the whole family so all sessions on this device are cleared
      const found = await db.query(
        'SELECT family_id, expires_at FROM refresh_tokens WHERE token_hash = $1',
        [hash]
      );
      if (found.rows[0]) {
        await db.query('DELETE FROM refresh_tokens WHERE family_id = $1', [found.rows[0].family_id]);
        // Blacklist in Redis so in-flight refresh attempts are rejected immediately
        const ttlSeconds = Math.max(0, Math.floor((new Date(found.rows[0].expires_at) - Date.now()) / 1000));
        if (ttlSeconds > 0) {
          await cache.set(`blacklist:rt:${hash}`, '1', ttlSeconds);
        }
      }
    }
    disconnectJti(req.user?.jti);
    res.clearCookie(COOKIE_NAME, { ...COOKIE_OPTIONS, maxAge: undefined });
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
}

async function resendVerification(req, res, next) {
  try {
    const { email } = req.body;
    res.status(200).json({ message: 'If that account exists and is unverified, a new verification email has been sent.' });

    const found = await db.query('SELECT id FROM users WHERE email = $1 AND email_verified = FALSE', [email]);
    if (found.rows.length === 0) return;

    const { raw, hashed } = generateVerificationToken();
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
    Promise.resolve()
      .then(() => db.query(
        'UPDATE users SET verification_token = $1, token_expires_at = $2 WHERE id = $3',
        [hashed, expiresAt, found.rows[0].id]
      ))
      .then(() => notify(found.rows[0].id, 'security_alert', {
        email: () => sendVerificationEmail(email, raw),
      }, { essential: true }))
      .catch((err) => logger.warn('resendVerification background task failed', { error: err.message }));
  } catch (err) {
    next(err);
  }
}

async function verifyEmail(req, res, next) {
  try {
    // Prefer POST body; query-string GET is deprecated (tokens in URLs leak via logs/Referer)
    const token = req.body?.token || req.query.token;
    if (!token) return res.status(400).json({ error: 'Verification token is required' });

    const hashed = crypto.createHash('sha256').update(token).digest('hex');

    const result = await db.query(
      `SELECT id, token_expires_at FROM users WHERE verification_token = $1`,
      [hashed]
    );

    const user = result.rows[0];
    if (!user) return res.status(400).json({ error: 'Invalid verification token' });
    if (new Date(user.token_expires_at) < new Date()) {
      return res.status(400).json({ error: 'Verification token has expired' });
    }

    await db.query(
      `UPDATE users SET email_verified = TRUE, verification_token = NULL, token_expires_at = NULL WHERE id = $1`,
      [user.id]
    );

    res.json({ message: 'Email verified successfully. You can now log in.' });
  } catch (err) {
    next(err);
  }
}

async function verifyPhone(req, res, next) {
  try {
    const { otp } = req.body;
    const userId = req.user.userId;

    if (!otp) return res.status(400).json({ error: 'OTP is required' });

    const result = await db.query(
      `SELECT phone_otp_hash, phone_otp_expires_at, phone_otp_attempts, phone FROM users WHERE id = $1`,
      [userId]
    );

    const user = result.rows[0];
    if (!user || !user.phone_otp_hash || user.phone_otp_hash.length !== hashed.length
      || !crypto.timingSafeEqual(Buffer.from(user.phone_otp_hash, 'hex'), Buffer.from(hashed, 'hex'))) {
      return res.status(400).json({ error: 'Invalid OTP' });
    if (!user) return res.status(400).json({ error: 'Invalid OTP' });

    if (!user.phone_otp_hash) {
      // OTP was invalidated after too many failures (or never issued / already
      // consumed): the user must request a new code.
      if ((user.phone_otp_attempts || 0) >= PHONE_OTP_MAX_ATTEMPTS) {
        return res.status(429).json({
          error: 'Too many invalid attempts. Please request a new code.',
          code: 'OTP_LOCKED',
          attempts_remaining: 0,
        });
      }
      return res.status(400).json({ error: 'No active OTP. Please request a new code.', code: 'OTP_NOT_FOUND' });
    }

    if (new Date(user.phone_otp_expires_at) < new Date()) {
      return res.status(400).json({ error: 'OTP has expired', code: 'OTP_EXPIRED' });
    }

    if (!phoneOtpMatches(user.phone_otp_hash, userId, otp)) {
      // Atomic increment; the OTP is nulled on the final allowed failure so
      // the correct code no longer works until a resend.
      const failed = await db.query(
        `UPDATE users
         SET phone_otp_attempts = phone_otp_attempts + 1,
             phone_otp_hash = CASE WHEN phone_otp_attempts + 1 >= $2 THEN NULL ELSE phone_otp_hash END,
             phone_otp_expires_at = CASE WHEN phone_otp_attempts + 1 >= $2 THEN NULL ELSE phone_otp_expires_at END
         WHERE id = $1 AND phone_otp_hash = $3
         RETURNING phone_otp_attempts`,
        [userId, PHONE_OTP_MAX_ATTEMPTS, user.phone_otp_hash]
      );
      const attempts = failed.rows[0]?.phone_otp_attempts ?? PHONE_OTP_MAX_ATTEMPTS;
      const attemptsRemaining = Math.max(0, PHONE_OTP_MAX_ATTEMPTS - attempts);
      audit.log(userId, 'phone_verify_failed', req.ip, req.headers['user-agent'], {
        attempts_remaining: attemptsRemaining,
      });
      if (attemptsRemaining === 0) {
        return res.status(429).json({
          error: 'Too many invalid attempts. Please request a new code.',
          code: 'OTP_LOCKED',
          attempts_remaining: 0,
        });
      }
      return res.status(400).json({ error: 'Invalid OTP', code: 'OTP_INVALID', attempts_remaining: attemptsRemaining });
    }

    const updated = await db.query(
      `UPDATE users SET phone_verified = TRUE, phone_otp_hash = NULL, phone_otp_expires_at = NULL, phone_otp_attempts = 0
       WHERE id = $1 AND phone_otp_hash = $2`,
      [userId, user.phone_otp_hash]
    );
    if (updated.rowCount === 0) {
      // OTP was replaced or invalidated concurrently.
      return res.status(400).json({ error: 'Invalid OTP', code: 'OTP_INVALID' });
    }

    audit.log(userId, 'phone_verified', req.ip, req.headers['user-agent']);
    res.json({ message: 'Phone number verified successfully.' });
  } catch (err) {
    next(err);
  }
}

// POST /api/auth/phone/resend-otp (BE-195): issue a fresh phone OTP.
// Enforces a 60 s cooldown, 5 sends/day per user and 10 sends/day per phone
// number across accounts. The previous code stops working immediately.
async function resendPhoneOTP(req, res, next) {
  try {
    const userId = req.user.userId;
    const result = await db.query(
      `SELECT phone, phone_verified, phone_otp_sent_at, phone_otp_send_count, phone_otp_send_window_start
       FROM users WHERE id = $1`,
      [userId]
    );
    const user = result.rows[0];
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!user.phone) {
      return res.status(400).json({ error: 'No phone number on file', code: 'PHONE_NOT_SET' });
    }
    if (user.phone_verified) {
      return res.status(400).json({ error: 'Phone number is already verified', code: 'PHONE_ALREADY_VERIFIED' });
    }

    const now = Date.now();

    // Per-send cooldown
    if (user.phone_otp_sent_at) {
      const nextAllowed = new Date(user.phone_otp_sent_at).getTime() + PHONE_OTP_RESEND_COOLDOWN_MS;
      if (nextAllowed > now) {
        return res.status(429).json({
          error: 'Please wait before requesting another code.',
          code: 'OTP_RESEND_COOLDOWN',
          resend_available_at: new Date(nextAllowed).toISOString(),
        });
      }
    }

    // Per-user daily cap
    const windowStart = user.phone_otp_send_window_start
      ? new Date(user.phone_otp_send_window_start).getTime()
      : null;
    const windowActive = windowStart !== null && windowStart + DAY_MS > now;
    if (windowActive && (user.phone_otp_send_count || 0) >= PHONE_OTP_DAILY_LIMIT_PER_USER) {
      return res.status(429).json({
        error: 'Daily verification code limit reached. Please try again later.',
        code: 'OTP_RESEND_LIMIT',
        resend_available_at: new Date(windowStart + DAY_MS).toISOString(),
      });
    }

    // Per-phone daily cap across accounts
    const phoneSends = await db.query(
      `SELECT COUNT(*)::int AS count, MIN(sent_at) AS oldest
       FROM phone_otp_sends WHERE phone = $1 AND sent_at > NOW() - INTERVAL '24 hours'`,
      [user.phone]
    );
    const { count: phoneCount, oldest } = phoneSends.rows[0] || { count: 0, oldest: null };
    if (phoneCount >= PHONE_OTP_DAILY_LIMIT_PER_PHONE) {
      const availableAt = oldest ? new Date(new Date(oldest).getTime() + DAY_MS) : new Date(now + DAY_MS);
      return res.status(429).json({
        error: 'Daily verification code limit reached for this number. Please try again later.',
        code: 'OTP_RESEND_LIMIT',
        resend_available_at: availableAt.toISOString(),
      });
    }

    const { raw: otpRaw, hashed: otpHashed } = generatePhoneOTP(userId);
    const otpExpiresAt = new Date(now + PHONE_OTP_TTL_MS);

    // Conditional on the cooldown so concurrent requests can't both send.
    const updated = await db.query(
      `UPDATE users SET
         phone_otp_hash = $2,
         phone_otp_expires_at = $3,
         phone_otp_attempts = 0,
         phone_otp_sent_at = NOW(),
         phone_otp_send_count = CASE
           WHEN phone_otp_send_window_start IS NULL OR phone_otp_send_window_start <= NOW() - INTERVAL '24 hours'
           THEN 1 ELSE phone_otp_send_count + 1 END,
         phone_otp_send_window_start = CASE
           WHEN phone_otp_send_window_start IS NULL OR phone_otp_send_window_start <= NOW() - INTERVAL '24 hours'
           THEN NOW() ELSE phone_otp_send_window_start END
       WHERE id = $1
         AND (phone_otp_sent_at IS NULL OR phone_otp_sent_at <= NOW() - ($4 * INTERVAL '1 millisecond'))
       RETURNING phone_otp_sent_at`,
      [userId, otpHashed, otpExpiresAt, PHONE_OTP_RESEND_COOLDOWN_MS]
    );
    if (updated.rowCount === 0) {
      return res.status(429).json({
        error: 'Please wait before requesting another code.',
        code: 'OTP_RESEND_COOLDOWN',
        resend_available_at: new Date(now + PHONE_OTP_RESEND_COOLDOWN_MS).toISOString(),
      });
    }

    await recordPhoneOtpSend(userId, user.phone);

    const sentAt = new Date(updated.rows[0].phone_otp_sent_at).getTime();
    const resendAvailableAt = new Date(sentAt + PHONE_OTP_RESEND_COOLDOWN_MS).toISOString();

    try {
      await notify(userId, 'security_alert', {
        sms: () => sendOTP(user.phone, otpRaw),
      }, { essential: true });
    } catch (smsErr) {
      logger.warn('Phone OTP resend SMS failed', { userId, error: smsErr.message });
      return res.status(502).json({
        error: 'We could not deliver the SMS. Please try again shortly.',
        code: 'SMS_DELIVERY_FAILED',
        resend_available_at: resendAvailableAt,
      });
    }

    audit.log(userId, 'phone_otp_resent', req.ip, req.headers['user-agent']);
    res.json({
      message: 'A new verification code has been sent.',
      resend_available_at: resendAvailableAt,
      expires_at: otpExpiresAt.toISOString(),
    });
  } catch (err) {
    next(err);
  }
}

async function getMe(req, res, next) {
  try {
    const result = await db.query(
      `SELECT u.id, u.full_name, u.email, u.email_verified, u.phone, u.phone_verified, u.country_code, u.pin_setup_completed, u.totp_enabled, u.account_type, u.avatar_url, u.onboarding_completed, w.public_key
       FROM users u LEFT JOIN wallets w ON w.user_id = u.id
       WHERE u.id = $1`,
      [req.user.userId]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'User not found' });
    const u = result.rows[0];
    res.json({
      id: u.id,
      full_name: u.full_name,
      email: u.email,
      email_verified: u.email_verified,
      phone: u.phone,
      phone_verified: u.phone_verified,
      country_code: u.country_code,
      wallet_address: u.public_key,
      pin_setup_completed: u.pin_setup_completed,
      totp_enabled: u.totp_enabled,
      account_type: u.account_type,
      avatar_url: u.avatar_url || null,
      onboarding_completed: u.onboarding_completed,
    });
  } catch (err) {
    next(err);
  }
}

async function setup2FA(req, res, next) {
  try {
    const userId = req.user.userId;
    const user = await db.query('SELECT email, totp_enabled FROM users WHERE id = $1', [userId]);
    if (!user.rows[0]) return res.status(404).json({ error: 'User not found' });

    // Issue #1151: Prevent silently replacing an active 2FA secret.
    // If the user already has 2FA enabled, they must first disable it
    // (verify2FADisable) before setting up a new secret.
    if (user.rows[0].totp_enabled) {
      return res.status(400).json({
        error: '2FA is already enabled on this account. Please disable it first if you need to set up a new authenticator.',
        code: 'TOTP_ALREADY_ENABLED',
      });
    }

    const { secret, qrCode, otpauthUri } = await generateSecret(user.rows[0].email);
    const backupCodes = generateBackupCodes();

    // Store temporarily (not enabled yet)
    await db.query(
      `UPDATE users SET totp_secret = $1, backup_codes = $2 WHERE id = $3`,
      [secret, backupCodes, userId]
    );

    res.json({ qrCode, backupCodes, secret, otpauthUri });
  } catch (err) {
    next(err);
  }
}

async function verify2FA(req, res, next) {
  try {
    const { totp_code } = req.body;
    const userId = req.user.userId;

    const user = await db.query('SELECT totp_secret FROM users WHERE id = $1', [userId]);
    if (!user.rows[0] || !user.rows[0].totp_secret) {
      return res.status(400).json({ error: '2FA setup not initiated' });
    }

    const isValid = verifyToken(user.rows[0].totp_secret, totp_code);
    if (!isValid) {
      return res.status(401).json({ error: 'Invalid TOTP code' });
    }

    await db.query(`UPDATE users SET totp_enabled = TRUE WHERE id = $1`, [userId]);

    const rawCodes = generateBackupCodes(10);
    await db.query(`DELETE FROM totp_backup_codes WHERE user_id = $1`, [userId]);
    for (const code of rawCodes) {
      const hash = await hashBackupCode(code);
      await db.query(
        `INSERT INTO totp_backup_codes (user_id, code_hash) VALUES ($1, $2)`,
        [userId, hash]
      );
    }

    audit.log(userId, '2fa_enabled', req.ip, req.headers['user-agent']);
    res.json({ message: '2FA enabled successfully', backup_codes: rawCodes });
  } catch (err) {
    next(err);
  }
}

async function regenerateBackupCodes(req, res, next) {
  try {
    const { totp_code } = req.body;
    const userId = req.user.userId;

    const user = await db.query('SELECT totp_secret, totp_enabled FROM users WHERE id = $1', [userId]);
    if (!user.rows[0]?.totp_enabled) {
      return res.status(400).json({ error: '2FA is not enabled' });
    }
    if (!verifyToken(user.rows[0].totp_secret, totp_code)) {
      return res.status(401).json({ error: 'Invalid TOTP code' });
    }

    const rawCodes = generateBackupCodes(10);
    await db.query(`DELETE FROM totp_backup_codes WHERE user_id = $1`, [userId]);
    for (const code of rawCodes) {
      const hash = await hashBackupCode(code);
      await db.query(
        `INSERT INTO totp_backup_codes (user_id, code_hash) VALUES ($1, $2)`,
        [userId, hash]
      );
    }

    audit.log(userId, '2fa_backup_codes_regenerated', req.ip, req.headers['user-agent']);
    res.json({ backup_codes: rawCodes });
  } catch (err) {
    next(err);
  }
}

async function getBackupCodeCount(req, res, next) {
  try {
    const userId = req.user.userId;
    const result = await db.query(
      `SELECT COUNT(*) AS count FROM totp_backup_codes WHERE user_id = $1 AND used_at IS NULL`,
      [userId]
    );
    res.json({ remaining: parseInt(result.rows[0].count, 10) });
  } catch (err) {
    next(err);
  }
}

async function disable2FA(req, res, next) {
  try {
    const { password } = req.body;
    const userId = req.user.userId;

    const user = await db.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
    if (!user.rows[0] || !(await bcrypt.compare(password, user.rows[0].password_hash))) {
      return res.status(401).json({ error: 'Invalid password' });
    }

    await db.query(
      `UPDATE users SET totp_enabled = FALSE, totp_secret = NULL, backup_codes = NULL WHERE id = $1`,
      [userId]
    );

    audit.log(userId, '2fa_disabled', req.ip, req.headers['user-agent']);
    res.json({ message: '2FA disabled' });
  } catch (err) {
    next(err);
  }
}

async function setPIN(req, res, next) {
  try {
    const { pin } = req.body;
    const userId = req.user.userId;

    if (!validatePIN(pin)) {
      return res.status(400).json({ error: 'PIN must be 4-6 digits' });
    }

    let dateOfBirth = null;
    try {
      const kyc = await db.query('SELECT date_of_birth FROM users WHERE id = $1', [userId]);
      dateOfBirth = kyc.rows[0]?.date_of_birth || null;
    } catch {
      // KYC date of birth not available in this schema
    }
    const weakReason = checkPINStrength(pin, { dateOfBirth });
    if (weakReason) {
      return res.status(400).json({ error: 'PIN is too easy to guess', code: 'WEAK_PIN', reason: weakReason });
    }

    const pinHash = await hashPIN(pin);
    await db.query(
      `UPDATE users SET pin_hash = $1, pin_setup_completed = true WHERE id = $2`,
      [pinHash, userId]
    );

    res.json({ message: 'PIN set successfully' });
  } catch (err) {
    next(err);
  }
}

async function verifyPIN(req, res, next) {
  try {
    const { pin } = req.body;
    const userId = req.user.userId;

    const result = await db.query(`SELECT pin_hash, locked_until FROM users WHERE id = $1`, [userId]);
    if (!result.rows[0]) return res.status(404).json({ error: 'User not found' });

    const { pin_hash, locked_until } = result.rows[0];
    if (locked_until && new Date(locked_until) > new Date()) {
      return res.status(423).json({ error: 'Account locked. Try again later.', locked_until: new Date(locked_until).toISOString() });
    }

    if (!pin_hash) {
      return res.status(400).json({ error: 'PIN not configured. Please set up a PIN first.' });
    }

    const isPINValid = await comparePIN(pin, pin_hash);
    if (!isPINValid) {
      const failed = await recordFailedAuthAttempt(userId, req, 'invalid_pin');
      if (failed?.locked_until && new Date(failed.locked_until) > new Date()) {
        return res.status(423).json({ error: 'Account locked. Try again later.', locked_until: new Date(failed.locked_until).toISOString() });
      }
      return res.status(401).json({ error: 'Invalid PIN' });
    }

    await db.query(
      'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_failed_attempt_at = NULL WHERE id = $1',
      [userId],
    );
    const stepUp = issueStepUpToken(userId);
    res.json({ message: 'PIN verified successfully', ...stepUp });
  } catch (err) {
    next(err);
  }
}

async function registerBiometric(req, res, next) {
  try {
    const { credential_id, device_label } = req.body;
    const userId = req.user.userId;

    if (!credential_id || typeof credential_id !== 'string') {
      return res.status(400).json({ error: 'credential_id is required' });
    }

    await db.query(
      `INSERT INTO webauthn_credentials (user_id, credential_id, device_label)
       VALUES ($1, $2, $3)
       ON CONFLICT (credential_id) DO NOTHING`,
      [userId, credential_id, device_label || null]
    );

    res.json({ message: 'Biometric credential registered successfully' });
  } catch (err) {
    next(err);
  }
}

async function getBiometricStatus(req, res, next) {
  try {
    const userId = req.user.userId;
    const result = await db.query(
      `SELECT id, credential_id, device_label, created_at, last_used_at
       FROM webauthn_credentials
       WHERE user_id = $1 AND revoked_at IS NULL
       ORDER BY created_at DESC`,
      [userId]
    );

    res.json({ registered: result.rows.length > 0, credentials: result.rows });
  } catch (err) {
    next(err);
  }
}

async function disableBiometric(req, res, next) {
  try {
    const userId = req.user.userId;
    const { credential_id } = req.body;

    await db.query(
      `UPDATE webauthn_credentials
       SET revoked_at = NOW()
       WHERE user_id = $1 AND revoked_at IS NULL
       ${credential_id ? 'AND credential_id = $2' : ''}`,
      credential_id ? [userId, credential_id] : [userId]
    );

    res.json({ message: 'Biometric credential(s) disabled' });
  } catch (err) {
    next(err);
  }
}

// BE-137: a token rotated within this window (e.g. two tabs refreshing at
// once) returns the already-issued successor instead of counting as reuse.
const REFRESH_GRACE_MS = 20_000;

async function revokeFamilyForReuse(res, record) {
  await db.query(
    `UPDATE refresh_tokens SET revoked = TRUE, revoked_at = COALESCE(revoked_at, NOW()), replaced_by_enc = NULL
     WHERE family_id = $1`,
    [record.family_id]
  );
  logger.warn('refresh_token_reuse detected — family revoked', {
    event: 'refresh_token_reuse',
    family_id: record.family_id,
    user_id: record.user_id,
  });
  res.clearCookie(COOKIE_NAME, { ...COOKIE_OPTIONS, maxAge: undefined });
  return res.status(401).json({ error: 'Refresh token reuse detected. Please log in again.' });
}

function issueRefreshResponse(res, record, rawToken) {
  const token = signAccessToken({
    userId: record.user_id,
    email: record.email,
    role: record.role,
  });
  res.cookie(COOKIE_NAME, rawToken, COOKIE_OPTIONS);
  setCsrfCookie(res, record.family_id);
  return res.json({ token });
}

function withinGrace(record) {
  return (
    record.revoked_at &&
    record.replaced_by_enc &&
    Date.now() - new Date(record.revoked_at).getTime() <= REFRESH_GRACE_MS
  );
}

async function refresh(req, res, next) {
  try {
    const raw = req.cookies?.[COOKIE_NAME];
    if (!raw) return res.status(401).json({ error: 'No refresh token' });

    const hash = crypto.createHash('sha256').update(raw).digest('hex');

    // Fast-path: check Redis blacklist (set on logout) before hitting the database
    const blacklisted = await cache.get(`blacklist:rt:${hash}`);
    if (blacklisted) {
      logger.warn('refresh_token_blacklisted — Redis fast-reject', { event: 'refresh_token_blacklisted' });
      res.clearCookie(COOKIE_NAME, { ...COOKIE_OPTIONS, maxAge: undefined });
      return res.status(401).json({ error: 'Refresh token has been revoked. Please log in again.' });
    }

    const lookup = () => db.query(
      `SELECT rt.id, rt.user_id, rt.expires_at, rt.family_id, rt.revoked,
              rt.revoked_at, rt.replaced_by_enc, u.email, u.role
              u.email, u.role, u.is_suspended, u.suspension_reason
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1`,
      [hash]
    );

    const record = (await lookup()).rows[0];
    if (!record) return res.status(401).json({ error: 'Invalid refresh token' });

    if (record.revoked) {
      if (withinGrace(record)) return issueRefreshResponse(res, record, decryptSecret(record.replaced_by_enc));
      return revokeFamilyForReuse(res, record);
    }
    
    // Check if user account is suspended
    if (record.is_suspended) {
      res.clearCookie(COOKIE_NAME, { ...COOKIE_OPTIONS, maxAge: undefined });
      return res.status(403).json({
        error: 'Account suspended',
        reason: record.suspension_reason || 'Your account has been suspended. Please contact support.',
        code: 'ACCOUNT_SUSPENDED'
      });
    }

    if (new Date(record.expires_at) < new Date()) {
      // Expired — clean up this token only (family may have other valid tokens)
      await db.query('DELETE FROM refresh_tokens WHERE id = $1', [record.id]);
      res.clearCookie(COOKIE_NAME, { ...COOKIE_OPTIONS, maxAge: undefined });
      return res.status(401).json({ error: 'Refresh token expired' });
    }

    // Valid — rotate. Insert the successor first, then atomically claim the
    // old token; if a concurrent request won the race, hand back its successor.
    const { raw: newRaw, hash: newHash } = generateRefreshToken();
    const successorId = uuidv4();
    await db.query(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, family_id, revoked)
       VALUES ($1, $2, $3, $4, $5, FALSE)`,
      [successorId, record.user_id, newHash, refreshTokenExpiresAt(), record.family_id]
    );
    const claimed = await db.query(
      `UPDATE refresh_tokens SET revoked = TRUE, revoked_at = NOW(), replaced_by_enc = $2
       WHERE id = $1 AND revoked = FALSE
       RETURNING id`,
      [record.id, encryptSecret(newRaw)]
    );

    if (!claimed.rows.length) {
      await db.query('DELETE FROM refresh_tokens WHERE id = $1', [successorId]);
      const winner = (await lookup()).rows[0];
      if (winner && withinGrace(winner)) return issueRefreshResponse(res, winner, decryptSecret(winner.replaced_by_enc));
      return revokeFamilyForReuse(res, record);
    }

    return issueRefreshResponse(res, record, newRaw);
  } catch (err) {
    next(err);
  }
}


async function forgotPassword(req, res, next) {
  try {
    const email = req.body.email;
    const startedAt = Date.now();
    const found = await db.query('SELECT id, phone FROM users WHERE email = $1', [email]);

    // Always return the same body and take at least the same amount of time,
    // whether or not the account exists (no enumeration via body or timing).
    const respond = () => {
      const elapsed = Date.now() - startedAt;
      const delay = Math.max(0, FORGOT_PASSWORD_MIN_RESPONSE_MS - elapsed);
      setTimeout(() => res.status(200).json(FORGOT_PASSWORD_MESSAGE), delay);
    };

    if (found.rows.length === 0) {
      respond();
      return;
    }

    const { id: userId, phone } = found.rows[0];
    const raw = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

    // Invalidate any previously issued unused tokens before storing the new hash.
    // Only the SHA-256 hash is persisted — the raw token never touches the DB.
    await db.query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [userId]);
    await db.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
      [userId, tokenHash, expiresAt]
    );

    audit.log(userId, 'password_reset_requested', req.ip, req.headers['user-agent']);

    // Email delivery happens in the background so it cannot skew response timing.
    Promise.resolve()
      .then(() => db.query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [userId]))
      .then(() => db.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
        [userId, tokenHash, expiresAt]
      ))
      .then(() => notify(userId, 'security_alert', {
        email: () => sendPasswordResetEmail(email, raw),
      }, { essential: true }))
      .catch((err) => logger.warn('forgotPassword background task failed', { error: err.message }));
      .then(() => sendPasswordResetEmail(email, raw))
      .catch((err) => logger.warn('forgotPassword email task failed', { error: err.message }));

    respond();
  } catch (err) {
    next(err);
  }
}

async function resetPassword(req, res, next) {
  try {
    const { token, password } = req.body;
    if (!token) {
      return res.status(400).json({ error: 'Reset token is required' });
    }

    // Validate the new password against the shared policy (including breached
    // password checks when configured) before consuming the token.
    const policy = validatePassword(password);
    if (!policy.valid) {
      return res.status(400).json({
        error: policy.errors?.[0] || 'Password does not meet policy requirements',
        code: 'WEAK_PASSWORD',
        errors: policy.errors,
      });
    }
    const breached = await checkBreachedPassword(password);
    if (breached) {
      return res.status(400).json({
        error: 'This password has appeared in a data breach. Please choose a different one.',
        code: 'BREACHED_PASSWORD',
      });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const passwordHash = await bcrypt.hash(password, 12);

    let userId = null;
    let userEmail = null;
    let userPhone = null;

    // Acquire a dedicated client so token consumption, password update and
    // session revocation are atomic. The token row is claimed with a
    // conditional UPDATE so a token can only ever be used once.
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');

      const claimed = await client.query(
        `UPDATE password_reset_tokens
         SET used_at = NOW()
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
         RETURNING user_id`,
        [tokenHash]
      );

      if (claimed.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Invalid or expired reset token' });
      }

      userId = claimed.rows[0].user_id;

      const userRow = await client.query('SELECT email, phone FROM users WHERE id = $1', [userId]);
      userEmail = userRow.rows[0]?.email || null;
      userPhone = userRow.rows[0]?.phone || null;

      await client.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [passwordHash, userId]);

      // Invalidate every other outstanding reset token for this user.
      await client.query(
        `UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
        [userId]
      );

      // Revoke all refresh-token families for the user.
      await client.query('DELETE FROM refresh_tokens WHERE user_id = $1', [userId]);

      // Revoke all session families (sessions.family_id) so existing access
      // tokens and WebAuthn-bound sessions can no longer be used.
      await client.query(
        `UPDATE sessions SET revoked = TRUE, revoked_at = COALESCE(revoked_at, NOW())
         WHERE user_id = $1 AND revoked = FALSE`,
        [userId]
      );

      await client.query('COMMIT');
    } catch (clientErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw clientErr;
    } finally {
      client.release();
    }

    disconnectUser(userId);
    res.clearCookie(COOKIE_NAME, { ...COOKIE_OPTIONS, maxAge: undefined });

    audit.log(userId, 'password_change', req.ip, req.headers['user-agent'], { via: 'password_reset' });
    audit.log(userId, 'password_reset_sessions_invalidated', req.ip, req.headers['user-agent']);

    // Notify the user on every configured channel that a reset happened.
    if (userEmail) {
      Promise.resolve()
        .then(() => sendPasswordResetNotificationEmail(userEmail, req.ip, req.headers['user-agent']))
        .catch((err) => logger.warn('password reset notification email failed', { error: err.message }));
    }
    if (userPhone) {
      Promise.resolve()
        .then(() => sendOTP(userPhone, 'Your password was reset. If this was not you, contact support immediately.'))
        .catch((err) => logger.warn('password reset notification SMS failed', { error: err.message }));
    }
    Promise.resolve()
      .then(() => {
        const { sendPushToUser } = require('../services/webPush');
        return sendPushToUser(userId, {
          title: 'Password reset',
          body: 'Your password was just reset. If this was not you, contact support immediately.',
        });
      })
      .catch((err) => logger.warn('password reset notification push failed', { error: err.message }));

    res.json({ message: 'Password has been reset. You can now log in.' });
  } catch (err) {
    next(err);
  }
}

async function validateResetToken(req, res, next) {
  try {
    const { token } = req.query;
    if (!token) {
      return res.status(400).json({ error: 'Token is required' });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const found = await db.query(
      `SELECT expires_at FROM password_reset_tokens
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()`,
      [tokenHash]
    );

    if (found.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired reset token' });
    }

    res.json({ expires_at: found.rows[0].expires_at });
  } catch (err) {
    next(err);
  }
}

async function updateProfile(req, res, next) {
  try {
    const { full_name, phone, preferred_language, country_code } = req.body;
    const userId = req.user.userId;
    if (country_code !== undefined && !/^[A-Z]{2}$/i.test(country_code)) {
      return res.status(400).json({ error: 'country_code must be an ISO alpha-2 code' });
    }

    const oldUserResult = await db.query('SELECT phone FROM users WHERE id = $1', [userId]);
    const oldPhone = oldUserResult.rows[0]?.phone;

    let phoneVerified = undefined;
    let otpHashed = undefined;
    let otpExpiresAt = undefined;
    let otpRaw = undefined;

    if (phone && phone !== oldPhone) {
      ({ raw: otpRaw, hashed: otpHashed } = generatePhoneOTP(userId));
      otpExpiresAt = new Date(Date.now() + PHONE_OTP_TTL_MS);
      phoneVerified = false;
    }

    // Validate preferred_language if provided
    const ALLOWED_LOCALES = ['en', 'sw', 'fr', 'ha', 'yo'];
    const sanitizedLocale =
      preferred_language && ALLOWED_LOCALES.includes(preferred_language)
        ? preferred_language
        : null;

    await db.query(
      `UPDATE users SET
        full_name = COALESCE($1, full_name),
        phone = COALESCE($2, phone),
        phone_verified = COALESCE($3, phone_verified),
        phone_otp_hash = COALESCE($4, phone_otp_hash),
        phone_otp_expires_at = COALESCE($5, phone_otp_expires_at),
        preferred_language = COALESCE($6, preferred_language),
        country_code = COALESCE($7, country_code)
      WHERE id = $8`,
      [full_name || null, phone || null, phoneVerified, otpHashed, otpExpiresAt, sanitizedLocale,
        country_code ? country_code.toUpperCase() : null, userId]
        phone_otp_attempts = CASE WHEN $8 THEN 0 ELSE phone_otp_attempts END,
        phone_otp_sent_at = CASE WHEN $8 THEN NOW() ELSE phone_otp_sent_at END,
        phone_otp_send_count = CASE WHEN $8 THEN
          (CASE WHEN phone_otp_send_window_start IS NULL OR phone_otp_send_window_start <= NOW() - INTERVAL '24 hours'
                THEN 1 ELSE phone_otp_send_count + 1 END)
          ELSE phone_otp_send_count END,
        phone_otp_send_window_start = CASE WHEN $8 THEN
          (CASE WHEN phone_otp_send_window_start IS NULL OR phone_otp_send_window_start <= NOW() - INTERVAL '24 hours'
                THEN NOW() ELSE phone_otp_send_window_start END)
          ELSE phone_otp_send_window_start END
      WHERE id = $7`,
      [full_name || null, phone || null, phoneVerified, otpHashed, otpExpiresAt, sanitizedLocale, userId, !!otpRaw]
    );

    if (otpRaw && phone) {
      recordPhoneOtpSend(userId, phone).catch(e => logger.warn('Phone OTP send log failed', { error: e.message }));
      notify(userId, 'security_alert', {
        sms: () => sendOTP(phone, otpRaw),
      }, { essential: true }).catch(e => logger.warn('Profile update OTP SMS failed', { error: e.message }));
    }

    audit.log(userId, 'profile_update', req.ip, req.headers['user-agent']);
    res.json({
      message: 'Profile updated',
      phone_verification_required: !!otpRaw
    });
  } catch (err) {
    next(err);
  }
}

async function changeEmail(req, res, next) {
  try {
    const { new_email, password } = req.body;
    const userId = req.user.userId;

    const result = await db.query('SELECT password_hash, email FROM users WHERE id = $1', [userId]);
    const user = result.rows[0];
    if (!user) return res.status(404).json({ error: 'User not found' });

    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) return res.status(401).json({ error: 'Invalid password' });

    const existing = await db.query('SELECT id FROM users WHERE email = $1 AND id != $2', [new_email, userId]);
    if (existing.rows.length > 0) return res.status(409).json({ error: 'Email already in use' });

    const { raw, hashed } = generateVerificationToken();
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);

    await db.query(
      `UPDATE users SET pending_email = $1, pending_email_token = $2, pending_email_token_expires_at = $3 WHERE id = $4`,
      [new_email, hashed, expiresAt, userId]
    );

    await notify(userId, 'security_alert', {
      email: () => sendVerificationEmail(new_email, raw),
    }, { essential: true });
    await notify(userId, 'security_alert', {
      email: () => sendEmailChangeRequestedNotice(user.email, new_email, req.ip, req.headers['user-agent']),
    });

    audit.log(userId, 'email_change_requested', req.ip, req.headers['user-agent'], { new_email });
    res.json({ message: 'Verification email sent to new address. Check your inbox to confirm the change.' });
  } catch (err) {
    next(err);
  }
}

async function verifyEmailChange(req, res, next) {
  try {
    const token = req.body?.token || req.query.token;
    if (!token) return res.status(400).json({ error: 'Token is required' });

    const hashed = crypto.createHash('sha256').update(token).digest('hex');
    const result = await db.query(
      `SELECT id, pending_email, pending_email_token_expires_at FROM users WHERE pending_email_token = $1`,
      [hashed]
    );

    const user = result.rows[0];
    if (!user) return res.status(400).json({ error: 'Invalid or expired token' });
    if (new Date(user.pending_email_token_expires_at) < new Date()) {
      return res.status(400).json({ error: 'Token has expired' });
    }

    await db.query(
      `UPDATE users SET email = pending_email, pending_email = NULL, pending_email_token = NULL, pending_email_token_expires_at = NULL WHERE id = $1`,
      [user.id]
    );

    audit.log(user.id, 'email_changed', req.ip, req.headers['user-agent'], { new_email: user.pending_email });
    res.json({ message: 'Email address updated successfully.' });
  } catch (err) {
    next(err);
  }
}

async function getActivity(req, res, next) {
  try {
    const result = await db.query(
      `SELECT action, ip_address, user_agent, metadata, created_at
       FROM audit_logs WHERE user_id = $1
       ORDER BY created_at DESC LIMIT 50`,
      [req.user.userId]
    );
    res.json({ activity: result.rows });
  } catch (err) {
    next(err);
  }
}

async function completeOnboarding(req, res, next) {
  try {
    const userId = req.user.userId;
    await db.query('UPDATE users SET onboarding_completed = TRUE WHERE id = $1', [userId]);
    audit.log(userId, 'onboarding_completed', req.ip, req.headers['user-agent']);
    res.json({ message: 'Onboarding completed' });
  } catch (err) {
    next(err);
  }
}

async function changePassword(req, res, next) {
  try {
    const { current_password, new_password } = req.body;
    const userId = req.user.userId;

    const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
    if (!rows[0] || !(await bcrypt.compare(current_password, rows[0].password_hash))) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const newHash = await bcrypt.hash(new_password, 12);
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [newHash, userId]);

    // Invalidate all other sessions
    const currentHash = req.headers.authorization
      ? require('crypto').createHash('sha256').update(req.headers.authorization.replace('Bearer ', '')).digest('hex')
      : null;
    if (currentHash) {
      await invalidateOtherSessions(userId, currentHash).catch(() => {});
    }

    audit.log(userId, 'password_change', req.ip, req.headers['user-agent']);
    res.json({ message: 'Password changed successfully' });
  } catch (err) {
    next(err);
  }
}

// Magic-bytes signatures for allowed image types
const IMAGE_MAGIC = [
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/png',  bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/webp', bytes: null, check: (b) => b[0]===0x52&&b[1]===0x49&&b[2]===0x46&&b[3]===0x46&&b[8]===0x57&&b[9]===0x45&&b[10]===0x42&&b[11]===0x50 },
];

function detectMime(buffer) {
  for (const sig of IMAGE_MAGIC) {
    if (sig.check) { if (buffer.length >= 12 && sig.check(buffer)) return sig.mime; }
    else if (buffer.slice(0, sig.bytes.length).every((b, i) => b === sig.bytes[i])) return sig.mime;
  }
  return null;
}

async function uploadAvatar(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const mime = detectMime(req.file.buffer);
    if (!mime) {
      return res.status(400).json({ error: 'Invalid file type. Only JPEG, PNG, and WebP are accepted.' });
    }

    // Re-encode (strips EXIF/GPS, neutralises polyglots) and store under a random name.
    const { saveAvatar, deleteAvatar } = require('../services/avatarStorage');
    let avatarUrl;
    try {
      avatarUrl = await saveAvatar(req.file.buffer);
    } catch (_) {
      return res.status(400).json({ error: 'Invalid or corrupt image file' });
    }

    const old = await db.query('SELECT avatar_url FROM users WHERE id = $1', [req.user.userId]);
    await db.query('UPDATE users SET avatar_url = $1 WHERE id = $2', [avatarUrl, req.user.userId]);
    await deleteAvatar(old.rows[0]?.avatar_url);

    res.json({ avatar_url: avatarUrl });
  } catch (err) {
    next(err);
  }
}

/**
 * Clear the httpOnly device-trust cookie (issue #995). Replaces the old
 * client-side `localStorage.removeItem('afripay_device_token')` flow.
 */
async function revokeDeviceTrust(req, res, next) {
  try {
    res.clearCookie(DEVICE_COOKIE_NAME, { ...DEVICE_COOKIE_OPTIONS, maxAge: undefined });
    res.json({ message: 'Device trust revoked' });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// WebAuthn / biometric credentials (#953)
//
// The frontend's PIN setup flow calls navigator.credentials.create() and, until
// now, only stored the resulting credential ID in localStorage — nothing on the
// server verified the attestation or kept the public key, so "biometric login"
// could not actually be cryptographically verified. These four endpoints make
// the server the source of truth: register/verify an attestation at setup time,
// then issue/verify an assertion challenge to log in.
// ---------------------------------------------------------------------------

async function webauthnRegisterOptions(req, res, next) {
  try {
    const userId = req.user.userId;
    const userResult = await db.query('SELECT email, full_name FROM users WHERE id = $1', [userId]);
    if (!userResult.rows[0]) return res.status(404).json({ error: 'User not found' });
    const { email, full_name } = userResult.rows[0];

    const existing = await db.query('SELECT credential_id FROM webauthn_credentials WHERE user_id = $1', [userId]);
    const { rpName, rpID } = getRpConfig();

    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userID: new TextEncoder().encode(userId),
      userName: email,
      userDisplayName: full_name || email,
      attestationType: 'none',
      excludeCredentials: existing.rows.map((r) => ({ id: r.credential_id })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });

    await cache.set(`webauthn:reg:${userId}`, options.challenge, WEBAUTHN_CHALLENGE_TTL_SECONDS);
    res.json(options);
  } catch (err) {
    next(err);
  }
}

async function webauthnRegister(req, res, next) {
  try {
    const userId = req.user.userId;
    const expectedChallenge = await cache.get(`webauthn:reg:${userId}`);
    if (!expectedChallenge) {
      return res.status(400).json({ error: 'Registration challenge expired or not found. Please try again.' });
    }
    const { rpID, origin } = getRpConfig();

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: req.body,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
      });
    } catch (err) {
      logger.warn('WebAuthn registration verification failed', { userId, error: err.message });
      return res.status(400).json({ error: 'WebAuthn registration could not be verified' });
    }

    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ error: 'WebAuthn registration could not be verified' });
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;

    await db.query(
      `INSERT INTO webauthn_credentials
         (id, user_id, credential_id, public_key, counter, device_type, backed_up, transports)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        uuidv4(),
        userId,
        credential.id,
        Buffer.from(credential.publicKey).toString('base64'),
        credential.counter,
        credentialDeviceType,
        credentialBackedUp,
        JSON.stringify(credential.transports || req.body?.response?.transports || []),
      ]
    );
    await cache.del(`webauthn:reg:${userId}`);

    audit.log(userId, 'webauthn_credential_registered', req.ip, req.headers['user-agent'], {
      credential_id: credential.id,
    });

    res.status(201).json({ message: 'Biometric credential registered' });
  } catch (err) {
    next(err);
  }
}

async function webauthnLoginOptions(req, res, next) {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'email is required' });

    const userResult = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    const { rpID } = getRpConfig();

    // Don't reveal whether the account exists or has credentials registered —
    // an empty allowCredentials list still yields a valid (but unusable) challenge.
    let allowCredentials = [];
    if (userResult.rows[0]) {
      const creds = await db.query(
        'SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = $1',
        [userResult.rows[0].id]
      );
      allowCredentials = creds.rows.map((r) => ({
        id: r.credential_id,
        transports: r.transports || undefined,
      }));
    }

    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      allowCredentials,
    });

    await cache.set(`webauthn:auth:${email}`, options.challenge, WEBAUTHN_CHALLENGE_TTL_SECONDS);
    res.json(options);
  } catch (err) {
    next(err);
  }
}

async function webauthnVerify(req, res, next) {
  try {
    const { email, response } = req.body;
    if (!email || !response) return res.status(400).json({ error: 'email and response are required' });

    const expectedChallenge = await cache.get(`webauthn:auth:${email}`);
    if (!expectedChallenge) {
      return res.status(400).json({ error: 'Authentication challenge expired or not found. Please try again.' });
    }

    const userResult = await db.query(
      `SELECT u.id, u.full_name, u.email, u.role, w.public_key
       FROM users u LEFT JOIN wallets w ON w.user_id = u.id
       WHERE u.email = $1`,
      [email]
    );
    const user = userResult.rows[0];
    if (!user) {
      return res.status(401).json({ error: 'WebAuthn verification failed' });
    }

    const credRow = await db.query(
      'SELECT id, credential_id, public_key, counter FROM webauthn_credentials WHERE user_id = $1 AND credential_id = $2',
      [user.id, response.id]
    );
    if (!credRow.rows[0]) {
      audit.log(user.id, 'webauthn_login_failure', req.ip, req.headers['user-agent'], { reason: 'unknown_credential' });
      return res.status(401).json({ error: 'WebAuthn verification failed' });
    }
    const credential = credRow.rows[0];
    const storedCounter = Number(credential.counter);

    const { rpID, origin } = getRpConfig();
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        credential: {
          id: credential.credential_id,
          publicKey: Uint8Array.from(Buffer.from(credential.public_key, 'base64')),
          counter: storedCounter,
        },
      });
    } catch (err) {
      audit.log(user.id, 'webauthn_login_failure', req.ip, req.headers['user-agent'], { reason: err.message });
      return res.status(401).json({ error: 'WebAuthn verification failed' });
    }

    // Reject a replayed/cloned authenticator — the signature counter must strictly
    // increase (authenticators reporting 0 for both sides don't support counters).
    const newCounter = verification.authenticationInfo?.newCounter ?? 0;
    if (!verification.verified || (newCounter !== 0 && newCounter <= storedCounter)) {
      audit.log(user.id, 'webauthn_login_failure', req.ip, req.headers['user-agent'], {
        reason: 'counter_replay',
        credential_id: credential.credential_id,
      });
      return res.status(401).json({ error: 'WebAuthn verification failed' });
    }

    await db.query('UPDATE webauthn_credentials SET counter = $1, last_used_at = NOW() WHERE id = $2', [
      newCounter,
      credential.id,
    ]);
    await cache.del(`webauthn:auth:${email}`);

    const token = signAccessToken({ userId: user.id, email: user.email, role: user.role });
    const { raw, hash } = generateRefreshToken();
    const expiresAt = refreshTokenExpiresAt();
    const familyId = uuidv4();
    await db.query(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, family_id, revoked)
       VALUES ($1, $2, $3, $4, $5, FALSE)`,
      [uuidv4(), user.id, hash, expiresAt, familyId]
    );
    await recordSession(user.id, token, req).catch(() => {});
    res.cookie(COOKIE_NAME, raw, COOKIE_OPTIONS);
    setCsrfCookie(res);
    audit.log(user.id, 'webauthn_login_success', req.ip, req.headers['user-agent']);

    res.json({
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        wallet_address: user.public_key,
      },
    });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// Data-subject requests (BE-232): data export and account erasure.
// ---------------------------------------------------------------------------

const DSAR_RESPONSE_DAYS = 30; // statutory response deadline (NDPA / DPA 2019 / POPIA)
// Columns holding credentials or key material are never exported. Deny by name
// so a new secret column is excluded by default.
const DSAR_SECRET_COLUMN = /password|secret|token|otp|pin_hash|totp|backup_codes|private|encrypted|cookie/i;

function stripSecretColumns(row) {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !DSAR_SECRET_COLUMN.test(key)));
}

async function recordDsarRequest(userId, type) {
  const now = new Date();
  await db.query(
    `INSERT INTO dsar_requests (user_id, type, status, due_at, completed_at)
     VALUES ($1, $2, 'completed', $3, $4)`,
    [userId, type, new Date(now.getTime() + DSAR_RESPONSE_DAYS * DAY_MS), now]
  );
}

/**
 * POST /api/account/export (step-up required)
 * Returns every row linked to the caller: the users row, every table with a
 * user_id column (enumerated from the schema, so new tables are included
 * automatically), and transactions on the caller's wallets. Credential and
 * key columns are stripped. Nothing is written to disk.
 */
async function exportMyData(req, res, next) {
  try {
    const userId = req.user.userId;

    const { rows: userRows } = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
    if (userRows.length === 0) return res.status(404).json({ error: 'Account not found' });

    const { rows: userTables } = await db.query(
      `SELECT c.table_name, c.udt_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
       WHERE c.table_schema = current_schema()
         AND c.column_name = 'user_id'
         AND c.table_name <> 'users'
         AND t.table_type = 'BASE TABLE'
       ORDER BY c.table_name`
    );

    const tables = {};
    for (const { table_name: table, udt_name: type } of userTables) {
      // user_id is uuid in the schema; text/varchar are covered for legacy columns.
      if (!['uuid', 'text', 'varchar'].includes(type)) {
        logger.warn('DSAR export skipped table with unexpected user_id type', { table, type });
        continue;
      }
      const { rows } = await db.query(
        `SELECT * FROM "${table}" WHERE "user_id" = $1::${type}`,
        [userId]
      );
      tables[table] = rows.map(stripSecretColumns);
    }

    const walletKeys = (tables.wallets || []).map((w) => w.public_key);
    const { rows: transactions } = await db.query(
      `SELECT * FROM transactions
       WHERE sender_wallet = ANY($1::text[]) OR recipient_wallet = ANY($1::text[])
       ORDER BY created_at`,
      [walletKeys]
    );

    await recordDsarRequest(userId, 'export');
    audit.log(userId, 'dsar_export', req.ip, req.headers['user-agent'], {
      tables: Object.keys(tables).length,
      transactions: transactions.length,
    });

    const exportedAt = new Date().toISOString();
    res.set('Cache-Control', 'no-store');
    res.set('Content-Disposition', `attachment; filename="afripay-data-export-${exportedAt.slice(0, 10)}.json"`);
    res.json({
      exported_at: exportedAt,
      user: stripSecretColumns(userRows[0]),
      transactions: transactions.map(stripSecretColumns),
      tables,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/account/delete (password + step-up required)
 * Closes the account. Refuses while the user still holds wallets: on-chain
 * funds must be moved out with the merge flow first. Then, in one transaction,
 * PII is pseudonymized on users, contacts/webauthn/push/webhooks are deleted,
 * and the account is suspended so no existing token or login can succeed.
 * Transactions are kept for AML record-keeping (5+ years).
 */
async function deleteMyAccount(req, res, next) {
  const userId = req.user.userId;
  const ip = req.ip;
  const userAgent = req.headers['user-agent'];
  const client = await db.pool.connect();
  let avatarUrl = null;
  try {
    const { password } = req.body;
    const { rows } = await client.query(
      'SELECT email, password_hash, avatar_url FROM users WHERE id = $1 AND deleted_at IS NULL',
      [userId]
    );
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'Account not found' });

    const passwordOk = await bcrypt.compare(password, user.password_hash);
    if (!passwordOk) {
      audit.log(userId, 'account_delete_failed', ip, userAgent, { reason: 'invalid_password' });
      return res.status(403).json({ error: 'Invalid password' });
    }

    const { rows: walletRows } = await client.query(
      'SELECT COUNT(*)::int AS count FROM wallets WHERE user_id = $1',
      [userId]
    );
    if (walletRows[0].count > 0) {
      return res.status(409).json({
        error: 'Close all wallets with the account merge flow before deleting your account.',
        code: 'WALLETS_NOT_CLOSED',
      });
    }

    avatarUrl = user.avatar_url;
    // Pseudonymous, unguessable replacements: the hash is salted with the
    // random user id, and the password hash can never match a login.
    const pseudonymEmail = crypto
      .createHash('sha256')
      .update(`${userId}:${user.email}`)
      .digest('hex');
    const unmatchablePasswordHash = crypto.randomBytes(32).toString('hex');

    await client.query('BEGIN');
    await client.query(
      `UPDATE users SET
         email = $2,
         full_name = 'Deleted user',
         phone = NULL,
         password_hash = $3,
         avatar_url = NULL,
         pin_hash = NULL,
         pin_setup_completed = FALSE,
         totp_secret = NULL,
         totp_enabled = FALSE,
         backup_codes = NULL,
         phone_otp_hash = NULL,
         phone_otp_expires_at = NULL,
         verification_token = NULL,
         token_expires_at = NULL,
         pending_email = NULL,
         pending_email_token = NULL,
         pending_email_token_expires_at = NULL,
         push_subscription = NULL,
         kyc_data = jsonb_build_object('document_filename', kyc_data->'document_filename'),
         is_suspended = TRUE,
         suspension_reason = 'Account deleted at user request',
         suspended_at = NOW(),
         deleted_at = NOW(),
         updated_at = NOW()
       WHERE id = $1`,
      [userId, pseudonymEmail, unmatchablePasswordHash]
    );
    await client.query('DELETE FROM contacts WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM webauthn_credentials WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM totp_backup_codes WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM push_subscriptions WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM webhooks WHERE user_id = $1', [userId]);
    await recordDsarRequest(userId, 'erasure');
    await client.query('COMMIT');

    // Post-commit side effects: a failure here must not undo the erasure.
    await revokeAllUserSessions(userId).catch((err) =>
      logger.error('Failed to revoke sessions after account deletion', { userId, error: err.message })
    );
    if (avatarUrl) {
      const { deleteAvatar } = require('../services/avatarStorage');
      await deleteAvatar(avatarUrl).catch((err) =>
        logger.error('Failed to delete avatar after account deletion', { userId, error: err.message })
      );
    }
    audit.log(userId, 'account_deleted', ip, userAgent);
    res.clearCookie(COOKIE_NAME, { ...COOKIE_OPTIONS, maxAge: undefined });

    res.json({
      message: 'Your account has been deleted. Transaction records are retained as required by AML law.',
      deleted_at: new Date().toISOString(),
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
}

module.exports = {
  register,
  login,
  refresh,
  logout,
  revokeDeviceTrust,
  exportMyData,
  deleteMyAccount,
  verifyEmail,
  resendVerification,
  verifyPhone,
  getMe,
  updateProfile,
  changeEmail,
  verifyEmailChange,
  getActivity,
  uploadAvatar,
  setPIN,
  verifyPIN,
  registerBiometric,
  getBiometricStatus,
  disableBiometric,
  setup2FA,
  verify2FA,
  disable2FA,
  forgotPassword,
  resetPassword,
  regenerateBackupCodes,
  getBackupCodeCount,
  changePassword,
  validateResetToken,
  webauthnRegisterOptions,
  webauthnRegister,
  webauthnLoginOptions,
  webauthnVerify,
  completeOnboarding,
  resendPhoneOTP,
  FORGOT_PASSWORD_MESSAGE,
};
