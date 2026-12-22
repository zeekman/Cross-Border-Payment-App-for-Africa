/**
 * Password policy — the single source of truth for password-strength rules.
 *
 * Used by:
 *   - routes/auth.js to enforce the policy on /register, /reset-password and
 *     /password (change password), and
 *   - GET /auth/password-policy so the frontend can derive its validation
 *     checks from the exact same rules instead of maintaining its own copy.
 *
 * If a rule changes here, every endpoint that enforces passwords and the
 * published policy response change together — there is no second copy to
 * forget to update.
 */

const DEFAULT_MIN_LENGTH = 8;

// Human-readable fragments used in validation error messages. Keyed by the
// same rule identifiers exposed in the policy response so they cannot drift
// from the published rules.
const RULE_LABELS = {
  uppercase: 'at least one uppercase letter',
  lowercase: 'at least one lowercase letter',
  number: 'at least one digit',
  special: 'at least one special character',
};

const RULE_REGEXES = {
  uppercase: /[A-Z]/,
  lowercase: /[a-z]/,
  number: /[0-9]/,
  special: /[^A-Za-z0-9]/,
};

/**
 * The current policy as a serializable object (also served verbatim by
 * GET /auth/password-policy).
 *
 *   {
 *     min_length: 8,
 *     rules: { uppercase: true, lowercase: true, number: true, special: true }
 *   }
 *
 * Only rules whose value is `true` are enforced/required.
 */
function getPolicy() {
  const minLength = parseInt(process.env.PASSWORD_MIN_LENGTH, 10) || DEFAULT_MIN_LENGTH;
  return {
    min_length: minLength,
    rules: {
      uppercase: true,
      lowercase: true,
      number: true,
      special: true,
    },
  };
}

/**
 * Returns an array of human-readable unmet requirements (empty when the
 * password satisfies the policy). Mirrors the policy returned by getPolicy().
 */
function checkPasswordStrength(password) {
  const policy = getPolicy();
  const unmet = [];

  if (password.length < policy.min_length) {
    unmet.push(`at least ${policy.min_length} characters`);
  }

  Object.entries(policy.rules).forEach(([rule, required]) => {
    if (required && !RULE_REGEXES[rule].test(password)) {
      unmet.push(RULE_LABELS[rule]);
    }
  });

  return unmet;
}

const DEFAULT_HIBP_API_URL = 'https://api.pwnedpasswords.com/range/';
const DEFAULT_HIBP_TIMEOUT_MS = 3000;

/**
 * Whether breached-password checking is configured. Enabled when
 * BREACHED_PASSWORD_CHECK is truthy (default: enabled unless explicitly
 * disabled) and a HIBP API URL is available.
 */
function isBreachedPasswordCheckEnabled() {
  const flag = process.env.BREACHED_PASSWORD_CHECK;
  if (flag !== undefined && flag !== '') {
    return !['0', 'false', 'off', 'no'].includes(String(flag).toLowerCase());
  }
  return true;
}

function getHibpApiUrl() {
  const base = process.env.HIBP_API_URL || DEFAULT_HIBP_API_URL;
  return base.endsWith('/') ? base : `${base}/`;
}

function getHibpTimeoutMs() {
  return parseInt(process.env.HIBP_TIMEOUT_MS, 10) || DEFAULT_HIBP_TIMEOUT_MS;
}

/**
 * Checks a password against the Have I Been Pwned "Pwned Passwords" range API
 * using k-anonymity: only the first 5 characters of the SHA-1 hash are sent,
 * the full password never leaves the process.
 *
 * Resolves to `true` when the password appears in a breach corpus, `false`
 * otherwise. Network/configuration failures resolve to `false` (fail-open) so
 * a third-party outage cannot lock users out of password changes.
 */
async function isPasswordBreached(password) {
  if (!isBreachedPasswordCheckEnabled()) {
    return false;
  }

  const crypto = require('crypto');
  const sha1 = crypto.createHash('sha1').update(String(password)).digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), getHibpTimeoutMs());

  try {
    const response = await fetch(`${getHibpApiUrl()}${prefix}`, {
      method: 'GET',
      headers: { 'Add-Padding': 'true', 'User-Agent': 'password-policy-check' },
      signal: controller.signal,
    });

    if (!response.ok) {
      return false;
    }

    const body = await response.text();
    const lines = body.split(/\r?\n/);
    for (const line of lines) {
      const [hashSuffix, countStr] = line.split(':');
      if (hashSuffix && hashSuffix.trim().toUpperCase() === suffix) {
        const count = parseInt(countStr, 10);
        return Number.isNaN(count) ? true : count > 0;
      }
    }
    return false;
  } catch (err) {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Full password validation used by reset-password and change-password:
 * enforces the strength policy and, when configured, rejects breached
 * passwords. Returns an array of human-readable unmet requirements.
 */
async function validatePassword(password) {
  const unmet = checkPasswordStrength(password);
  if (unmet.length > 0) {
    return unmet;
  }

  if (await isPasswordBreached(password)) {
    unmet.push('not be a known breached password');
  }

  return unmet;
}

module.exports = {
  getPolicy,
  checkPasswordStrength,
  validatePassword,
  isPasswordBreached,
  isBreachedPasswordCheckEnabled,
  DEFAULT_MIN_LENGTH,
  RULE_LABELS,
};
