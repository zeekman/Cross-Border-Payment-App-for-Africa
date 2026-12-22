import i18n from '../i18n';

/** Assets that can be sent or requested. These are not display currencies. */
export const CURRENCIES = [
  { code: 'XLM', name: 'Stellar Lumens', flag: '⭐' },
  { code: 'USD', name: 'US Dollar', flag: '🇺🇸' },
  { code: 'NGN', name: 'Nigerian Naira', flag: '🇳🇬' },
  { code: 'GHS', name: 'Ghanaian Cedi', flag: '🇬🇭' },
  { code: 'KES', name: 'Kenyan Shilling', flag: '🇰🇪' },
];

const COUNTRY_CURRENCY = {
  US: 'USD', NG: 'NGN', GH: 'GHS', KE: 'KES', ZA: 'ZAR', UG: 'UGX', TZ: 'TZS', RW: 'RWF', EG: 'EGP',
  SN: 'XOF', CI: 'XOF', BJ: 'XOF', BF: 'XOF', ML: 'XOF', NE: 'XOF', TG: 'XOF', GW: 'XOF',
  CM: 'XAF', GA: 'XAF', TD: 'XAF', CG: 'XAF', CF: 'XAF', GQ: 'XAF',
};

/** Country code from the browser locale (e.g. `en-NG` → `NG`), or null. */
export function localeCountry() {
  const m = /-([A-Z]{2})(?:-|$)/.exec((typeof navigator !== 'undefined' && navigator.language) || '');
  return m ? m[1] : null;
}

/** Default display currency from the KYC country, then the browser locale. */
export function defaultCurrency(country) {
  return COUNTRY_CURRENCY[String(country || '').toUpperCase()] || COUNTRY_CURRENCY[localeCountry()] || 'USD';
}

function flagFor(code) {
  if (code === 'XOF' || code === 'XAF') return '🌍';
  return String.fromCodePoint(...[...code.slice(0, 2)].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

function nameFor(code) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'currency' }).of(code) || code;
  } catch {
    return code;
  }
}

/**
 * Selector entries for XLM plus every fiat currency the API supports.
 * @param {Array<string|{code: string, name?: string, flag?: string}>} supported
 * @param {Record<string, number>} rates - fiat units per 1 XLM
 */
export function buildCurrencies(supported = [], rates = {}) {
  const seen = new Set(['XLM']);
  const list = [{ code: 'XLM', name: 'Stellar Lumens', flag: '⭐', rate: 1 }];
  supported.forEach((entry) => {
    const c = typeof entry === 'string' ? { code: entry } : entry;
    if (!c || !/^[A-Z]{3}$/.test(c.code) || seen.has(c.code)) return;
    seen.add(c.code);
    list.push({
      code: c.code,
      name: c.name || nameFor(c.code),
      flag: c.flag || flagFor(c.code),
      rate: rates[c.code] ?? null,
    });
  });
  return list;
}

/** Converted numeric amount, or null when no rate is available. */
export function convertFromXLM(xlmAmount, targetCurrency, rates = {}) {
  const amount = parseFloat(xlmAmount);
  if (!Number.isFinite(amount)) return null;
  if (targetCurrency === 'XLM') return amount;
  const rate = rates[targetCurrency];
  return Number.isFinite(rate) ? amount * rate : null;
}

/** Active locale, falling back to i18n's language when none is supplied. */
function resolveLocale(locale) {
  return locale || (i18n && i18n.language) || 'en';
}

function toFiniteNumber(amount) {
  const n = typeof amount === 'number' ? amount : parseFloat(amount);
  return Number.isFinite(n) ? n : null;
}

/** Crypto assets that are displayed with a code suffix rather than a currency symbol. */
const CRYPTO_ASSETS = new Set(['XLM', 'USDC']);

/** Fiat currency formatting: ISO code, 2 decimals. "—" when unavailable. */
export function formatFiat(amount, currency = 'USD', locale) {
  const n = toFiniteNumber(amount);
  if (n === null) return '—';
  const code = String(currency || 'USD').toUpperCase();
  try {
    return new Intl.NumberFormat(resolveLocale(locale), {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(n);
  } catch {
    return `${n.toFixed(2)} ${code}`;
  }
}

/** Crypto formatting: up to 7 decimals, trailing zeros trimmed, asset code suffix. */
export function formatCrypto(amount, asset = 'XLM', locale) {
  const n = toFiniteNumber(amount);
  if (n === null) return '—';
  const code = String(asset || 'XLM').toUpperCase();
  const formatted = new Intl.NumberFormat(resolveLocale(locale), {
    minimumFractionDigits: 0,
    maximumFractionDigits: 7,
  }).format(n);
  return `${formatted} ${code}`;
}

/** Compact number formatting for charts (e.g. 1.2K, 3,4 M). */
export function formatCompact(amount, locale) {
  const n = toFiniteNumber(amount);
  if (n === null) return '—';
  return new Intl.NumberFormat(resolveLocale(locale), {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(n);
}

/** Locale-aware date formatting. "—" when the value is invalid. */
export function formatDate(value, locale, options = {}) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(resolveLocale(locale), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...options,
  }).format(date);
}

/** Locale-aware date + time formatting. "—" when the value is invalid. */
export function formatDateTime(value, locale, options = {}) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(resolveLocale(locale), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...options,
  }).format(date);
}

/** Locale-aware relative time (e.g. "2 hours ago"). "—" when invalid. */
export function formatRelativeTime(value, unit = 'auto', locale) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const rtf = new Intl.RelativeTimeFormat(resolveLocale(locale), { numeric: 'auto' });
  const diffMs = date.getTime() - Date.now();
  const abs = Math.abs(diffMs);
  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  const MONTH = 30 * DAY;
  const YEAR = 365 * DAY;
  if (unit && unit !== 'auto') {
    const divisors = { second: 1000, minute: MINUTE, hour: HOUR, day: DAY, week: WEEK, month: MONTH, year: YEAR };
    const divisor = divisors[unit] || 1000;
    return rtf.format(Math.round(diffMs / divisor), unit);
  }
  if (abs < MINUTE) return rtf.format(Math.round(diffMs / 1000), 'second');
  if (abs < HOUR) return rtf.format(Math.round(diffMs / MINUTE), 'minute');
  if (abs < DAY) return rtf.format(Math.round(diffMs / HOUR), 'hour');
  if (abs < WEEK) return rtf.format(Math.round(diffMs / DAY), 'day');
  if (abs < MONTH) return rtf.format(Math.round(diffMs / WEEK), 'week');
  if (abs < YEAR) return rtf.format(Math.round(diffMs / MONTH), 'month');
  return rtf.format(Math.round(diffMs / YEAR), 'year');
}

/** Locale-aware currency formatting; "—" when the amount is unavailable. */
export function formatAmount(amount, currency = 'XLM', locale) {
  const n = toFiniteNumber(amount);
  if (n === null) return '—';
  const code = String(currency || 'XLM').toUpperCase();
  if (CRYPTO_ASSETS.has(code) || !/^[A-Z]{3}$/.test(code)) {
    return formatCrypto(n, code, locale);
  }
  return formatFiat(n, code, locale);
}

/** True when the locale uses a comma as the decimal separator. */
export function usesCommaDecimal(locale) {
  try {
    const parts = new Intl.NumberFormat(resolveLocale(locale)).formatToParts(1.5);
    const decimal = parts.find((p) => p.type === 'decimal');
    return !!decimal && decimal.value === ',';
  } catch {
    return false;
  }
}

/**
 * Normalise user-entered amount text to a canonical dot-decimal string.
 * Accepts "." everywhere and "," in comma-decimal locales. Returns '' when
 * the input is not a valid number.
 */
export function parseLocaleAmount(raw, locale) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw).trim();
  if (!s) return '';
  const commaDecimal = usesCommaDecimal(locale);
  // Strip grouping separators (spaces, apostrophes, and the non-decimal mark).
  s = s.replace(/[\s\u00a0\u202f']/g, '');
  if (commaDecimal) {
    // In comma-decimal locales "." is a grouping separator and "," is decimal.
    s = s.replace(/\./g, '').replace(/,/g, '.');
  } else {
    // In dot-decimal locales "," is a grouping separator.
    s = s.replace(/,/g, '');
  }
  if (!/^-?\d*\.?\d*$/.test(s) || s === '.' || s === '-' || s === '-.') return '';
  return s;
}

/** Parse user input into a finite number, or null when invalid. */
export function parseAmount(raw, locale) {
  const normalised = parseLocaleAmount(raw, locale);
  if (!normalised) return null;
  const n = parseFloat(normalised);
  return Number.isFinite(n) ? n : null;
}

/** All formatters bound to a specific locale. */
export function createFormatters(locale) {
  const l = resolveLocale(locale);
  return {
    locale: l,
    formatFiat: (amount, currency = 'USD') => formatFiat(amount, currency, l),
    formatCrypto: (amount, asset = 'XLM') => formatCrypto(amount, asset, l),
    formatCompact: (amount) => formatCompact(amount, l),
    formatAmount: (amount, currency = 'XLM') => formatAmount(amount, currency, l),
    formatDate: (value, options) => formatDate(value, l, options),
    formatDateTime: (value, options) => formatDateTime(value, l, options),
    formatRelativeTime: (value, unit) => formatRelativeTime(value, unit, l),
    parseAmount: (raw) => parseAmount(raw, l),
  };
}

export function truncateAddress(address, chars = 8) {
  if (!address) return '';
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

/**
 * React hook returning all formatters bound to the active i18n locale.
 * Subscribes to i18n language changes so components re-render on switch.
 */
export function useFormatters() {
  // Lazy require keeps this module usable in non-React (test/script) contexts.
  const React = require('react');
  const [locale, setLocale] = React.useState(() => resolveLocale());
  React.useEffect(() => {
    const onChange = (lng) => setLocale(lng || resolveLocale());
    if (i18n && typeof i18n.on === 'function') {
      i18n.on('languageChanged', onChange);
      return () => i18n.off('languageChanged', onChange);
    }
    return undefined;
  }, []);
  return React.useMemo(() => createFormatters(locale), [locale]);
}
