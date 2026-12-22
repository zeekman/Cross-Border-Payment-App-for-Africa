'use strict';

/**
 * Issue #1654: locale support for transactional emails and SMS.
 * Seven supported locales, English fallback with logging, and
 * locale-aware amount/date formatting.
 */

const logger = require('./logger');

const SUPPORTED_LOCALES = ['en', 'sw', 'fr', 'ha', 'yo', 'pt', 'am'];
const DEFAULT_LOCALE = 'en';

/** Normalise a locale tag ("fr-CA", "AM_ET") to a supported locale, or null. */
function normalizeLocale(value) {
  if (!value) return null;
  const base = String(value).trim().toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LOCALES.includes(base) ? base : null;
}

/** Pick a locale from an Accept-Language header, falling back to English. */
function pickLocale(acceptLanguage) {
  const parts = String(acceptLanguage || '')
    .split(',')
    .map((part) => part.split(';')[0].trim())
    .filter(Boolean);
  for (const part of parts) {
    const locale = normalizeLocale(part);
    if (locale) return locale;
  }
  return DEFAULT_LOCALE;
}

/**
 * Resolve the locale for a user: explicit preference, then Accept-Language,
 * then English. Unknown values fall back to English and are logged.
 */
function resolveLocale(preferred, acceptLanguage) {
  if (preferred) {
    const locale = normalizeLocale(preferred);
    if (locale) return locale;
    logger.warn('Unsupported preferred_language, falling back to English', { preferred });
  }
  if (acceptLanguage) return pickLocale(acceptLanguage);
  return DEFAULT_LOCALE;
}

/**
 * Look up a template string for a locale. Missing keys/locales fall back to
 * English and log the fallback so gaps are visible in production.
 */
function translate(catalog, locale, key, params = {}) {
  const resolved = normalizeLocale(locale) || DEFAULT_LOCALE;
  let template = catalog[resolved] && catalog[resolved][key];
  if (template === undefined) {
    if (resolved !== DEFAULT_LOCALE) {
      logger.warn('Missing translation, falling back to English', { locale: resolved, key });
    }
    template = catalog[DEFAULT_LOCALE] && catalog[DEFAULT_LOCALE][key];
  }
  if (template === undefined) {
    logger.error('Missing translation key in English catalog', { key });
    return key;
  }
  return String(template).replace(/\{(\w+)\}/g, (match, name) =>
    params[name] === undefined || params[name] === null ? match : String(params[name])
  );
}

/** Format an amount per locale (e.g. "1,234.50" vs "1 234,50"). */
function formatAmount(amount, locale, asset) {
  const resolved = normalizeLocale(locale) || DEFAULT_LOCALE;
  const numeric = Number(amount);
  const formatted = Number.isFinite(numeric)
    ? new Intl.NumberFormat(resolved, { minimumFractionDigits: 2, maximumFractionDigits: 7 }).format(numeric)
    : String(amount);
  return asset ? `${formatted} ${asset}` : formatted;
}

/** Format a date per locale. */
function formatDate(date, locale) {
  const resolved = normalizeLocale(locale) || DEFAULT_LOCALE;
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return String(date);
  return new Intl.DateTimeFormat(resolved, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(value);
}

module.exports = {
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  normalizeLocale,
  pickLocale,
  resolveLocale,
  translate,
  formatAmount,
  formatDate,
};
