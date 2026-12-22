// Shared amount helpers for money inputs.
// Stellar amounts have at most 7 decimal places.

export const AMOUNT_DECIMALS = 7;

// Digits, optional single decimal separator, up to 7 decimals.
export const AMOUNT_REGEX = /^\d+(\.\d{0,7})?$/;

// Locales that use `,` as the decimal separator (and `.` as grouping).
const COMMA_DECIMAL_LOCALES = new Set([
  'fr', 'de', 'es', 'it', 'pt', 'nl', 'pl', 'ru', 'sv', 'no', 'nb', 'nn',
  'da', 'fi', 'cs', 'sk', 'hu', 'ro', 'bg', 'hr', 'sr', 'tr', 'uk', 'vi',
  'id', 'el', 'ca', 'et', 'lv', 'lt', 'sl',
]);

/**
 * Whether the given locale (e.g. `fr`, `fr-FR`, `sw-KE`) uses `,` as the
 * decimal separator. Defaults to dot-decimal when no locale is given.
 */
export function usesCommaDecimal(locale) {
  if (!locale) return false;
  const base = String(locale).toLowerCase().split(/[-_]/)[0];
  return COMMA_DECIMAL_LOCALES.has(base);
}

/**
 * Normalize a raw input string into a canonical amount string.
 * - Accepts `.` as the decimal separator in every locale.
 * - In comma-decimal locales, `,` is the decimal separator and `.` is
 *   treated as a grouping separator (stripped).
 * - In dot-decimal locales, `,` is treated as a grouping separator (stripped).
 * - Strips exponent/sign characters and any non-digit/non-separator chars
 * - Keeps only the first decimal separator
 * - Truncates to 7 decimals
 * Returns a string (possibly empty).
 */
export function normalizeAmount(raw, locale) {
  if (raw == null) return '';
  let value = String(raw);
  const commaDecimal = usesCommaDecimal(locale);

  if (commaDecimal) {
    // `,` is the decimal separator; `.` is grouping and is dropped.
    value = value.replace(/\./g, '');
    value = value.replace(/,/g, '.');
  } else {
    // `.` is the decimal separator; `,` is grouping and is dropped.
    value = value.replace(/,/g, '');
  }

  // Drop anything that is not a digit or a dot (blocks e, +, -, spaces, etc.)
  value = value.replace(/[^0-9.]/g, '');
  const firstDot = value.indexOf('.');
  if (firstDot !== -1) {
    const intPart = value.slice(0, firstDot);
    const decPart = value.slice(firstDot + 1).replace(/\./g, '');
    value = `${intPart}.${decPart.slice(0, AMOUNT_DECIMALS)}`;
  }
  return value;
}

/**
 * Scale an amount string to a BigInt of the smallest unit (7 decimals).
 * Returns null when the string is not a valid amount.
 */
export function toScaled(amount, locale) {
  if (typeof amount !== 'string') return null;
  const normalized = normalizeAmount(amount, locale);
  if (!normalized || !AMOUNT_REGEX.test(normalized)) return null;
  const [intPart, decPart = ''] = normalized.split('.');
  const padded = decPart.padEnd(AMOUNT_DECIMALS, '0');
  try {
    return BigInt(intPart) * 10n ** BigInt(AMOUNT_DECIMALS) + BigInt(padded || '0');
  } catch {
    return null;
  }
}
