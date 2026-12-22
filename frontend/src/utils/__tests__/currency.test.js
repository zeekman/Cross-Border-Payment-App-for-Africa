import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The formatters are expected to be exposed from utils/currency.js.
// They accept an explicit locale so tests do not depend on the host environment.
import {
  formatFiat,
  formatCrypto,
  formatCompact,
  formatDate,
  formatRelativeTime,
  parseAmount,
} from '../currency';

// Normalize non-breaking / narrow no-break spaces so assertions are stable
// across ICU versions and Node builds.
const normalize = (value) =>
  String(value)
    .replace(/\u00a0/g, ' ')
    .replace(/\u202f/g, ' ')
    .replace(/\u2009/g, ' ')
    .trim();

describe('formatFiat', () => {
  const locales = ['en', 'fr', 'sw'];
  const currencies = ['NGN', 'KES', 'GHS', 'USD'];

  it('formats every currency in every locale with 2 decimals', () => {
    for (const locale of locales) {
      for (const currency of currencies) {
        const out = normalize(formatFiat(1234.56, currency, locale));
        // Always exactly two decimal digits.
        expect(out).toMatch(/[.,]56$/);
        // The integer part must contain the digits 1, 2, 3, 4 in order.
        expect(out.replace(/[^\d]/g, '')).toBe('123456');
      }
    }
  });

  it('uses the locale decimal separator', () => {
    expect(normalize(formatFiat(1234.56, 'USD', 'en'))).toContain('.56');
    expect(normalize(formatFiat(1234.56, 'USD', 'fr'))).toContain(',56');
    expect(normalize(formatFiat(1234.56, 'USD', 'sw'))).toContain('.56');
  });

  it('uses the locale grouping separator', () => {
    const en = normalize(formatFiat(1234.56, 'USD', 'en'));
    const fr = normalize(formatFiat(1234.56, 'USD', 'fr'));

    // en groups with a comma: 1,234.56
    expect(en).toMatch(/1,234[.,]56/);
    // fr groups with a space (or narrow no-break space): 1 234,56
    expect(fr).toMatch(/1 234,56/);
  });

  it('places the currency symbol according to the locale', () => {
    const enUsd = normalize(formatFiat(1234.56, 'USD', 'en'));
    const frUsd = normalize(formatFiat(1234.56, 'USD', 'fr'));

    // en: symbol before the amount ($1,234.56)
    expect(enUsd.startsWith('$') || enUsd.startsWith('US$')).toBe(true);
    // fr: symbol after the amount (1 234,56 $US or 1 234,56 $)
    expect(frUsd).toMatch(/^1 234,56 .*\$.*$/);
  });

  it('formats NGN, KES and GHS with their currency codes/symbols', () => {
    const ngn = normalize(formatFiat(1234.56, 'NGN', 'en'));
    const kes = normalize(formatFiat(1234.56, 'KES', 'en'));
    const ghs = normalize(formatFiat(1234.56, 'GHS', 'en'));

    expect(ngn).toMatch(/₦|NGN/);
    expect(kes).toMatch(/KSh|KES/);
    expect(ghs).toMatch(/GH₵|GHS/);
  });

  it('handles zero and negative amounts', () => {
    expect(normalize(formatFiat(0, 'USD', 'en'))).toMatch(/0\.00$/);
    expect(normalize(formatFiat(-1234.56, 'USD', 'en'))).toMatch(/-.*1,234\.56$/);
  });

  it('falls back gracefully for unknown currency codes', () => {
    expect(() => formatFiat(10, 'ZZZ', 'en')).not.toThrow();
  });
});

describe('formatCrypto', () => {
  const locales = ['en', 'fr', 'sw'];
  const assets = ['XLM', 'USDC'];

  it('formats crypto assets with the asset code suffix', () => {
    for (const locale of locales) {
      for (const asset of assets) {
        const out = normalize(formatCrypto(1234.5, asset, locale));
        expect(out).toContain(asset);
        expect(out.replace(/[^\d]/g, '')).toBe('12345');
      }
    }
  });

  it('supports up to 7 decimal places', () => {
    const out = normalize(formatCrypto(0.1234567, 'XLM', 'en'));
    expect(out).toContain('0.1234567');
  });

  it('trims trailing zeros', () => {
    const out = normalize(formatCrypto(1.5, 'XLM', 'en'));
    expect(out).toMatch(/1\.5(?!0)/);
    expect(out).not.toMatch(/1\.5000000/);
  });

  it('trims trailing zeros for whole numbers', () => {
    const out = normalize(formatCrypto(10, 'USDC', 'en'));
    expect(out).toMatch(/10(?!\.0)/);
  });

  it('rounds to at most 7 decimal places', () => {
    const out = normalize(formatCrypto(0.123456789, 'XLM', 'en'));
    expect(out).toContain('0.1234568');
    expect(out).not.toContain('0.123456789');
  });

  it('uses the locale decimal separator', () => {
    expect(normalize(formatCrypto(1.5, 'XLM', 'en'))).toContain('1.5');
    expect(normalize(formatCrypto(1.5, 'XLM', 'fr'))).toContain('1,5');
    expect(normalize(formatCrypto(1.5, 'XLM', 'sw'))).toContain('1.5');
  });

  it('handles zero', () => {
    const out = normalize(formatCrypto(0, 'XLM', 'en'));
    expect(out).toMatch(/^0 XLM$/);
  });
});

describe('formatCompact', () => {
  it('formats large numbers compactly', () => {
    const out = normalize(formatCompact(1234567, 'en'));
    expect(out).toMatch(/1\.2M|1,2M|1\.23M/);
  });

  it('uses the locale decimal separator', () => {
    const en = normalize(formatCompact(1234567, 'en'));
    const fr = normalize(formatCompact(1234567, 'fr'));

    expect(en).toMatch(/1\.\d+M/);
    expect(fr).toMatch(/1,\d+M/);
  });

  it('formats thousands compactly', () => {
    const out = normalize(formatCompact(12345, 'en'));
    expect(out).toMatch(/12\.3K|12K/);
  });

  it('leaves small numbers readable', () => {
    const out = normalize(formatCompact(42, 'en'));
    expect(out).toContain('42');
  });
});

describe('formatDate', () => {
  it('formats dates according to the locale', () => {
    const date = new Date(Date.UTC(2024, 0, 15, 12, 0, 0));

    const en = normalize(formatDate(date, 'en'));
    const fr = normalize(formatDate(date, 'fr'));
    const sw = normalize(formatDate(date, 'sw'));

    // All locales include the year and the day.
    for (const out of [en, fr, sw]) {
      expect(out).toContain('2024');
      expect(out).toContain('15');
    }

    // en uses month/day ordering with a slash or space, fr uses day/month.
    expect(en).toMatch(/1\/15\/2024|Jan 15, 2024|15 Jan 2024/);
    expect(fr).toMatch(/15\/01\/2024|15 janv\. 2024/);
  });

  it('accepts ISO strings and timestamps', () => {
    const iso = '2024-01-15T12:00:00.000Z';
    const ts = Date.UTC(2024, 0, 15, 12, 0, 0);

    expect(normalize(formatDate(iso, 'en'))).toBe(
      normalize(formatDate(new Date(ts), 'en'))
    );
    expect(normalize(formatDate(ts, 'en'))).toBe(
      normalize(formatDate(new Date(ts), 'en'))
    );
  });

  it('supports date-time formatting when requested', () => {
    const date = new Date(Date.UTC(2024, 0, 15, 12, 30, 0));
    const out = normalize(formatDate(date, 'en', { timeStyle: 'short' }));
    expect(out).toContain('2024');
    expect(out).toMatch(/\d{1,2}:\d{2}/);
  });
});

describe('formatRelativeTime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('formats past times in English', () => {
    const twoHoursAgo = new Date('2024-01-15T10:00:00.000Z');
    const out = normalize(formatRelativeTime(twoHoursAgo, 'en'));
    expect(out).toMatch(/2 hours ago/);
  });

  it('formats past times in French', () => {
    const twoHoursAgo = new Date('2024-01-15T10:00:00.000Z');
    const out = normalize(formatRelativeTime(twoHoursAgo, 'fr'));
    expect(out).toMatch(/il y a 2 heures/);
  });

  it('formats past times in Swahili', () => {
    const twoHoursAgo = new Date('2024-01-15T10:00:00.000Z');
    const out = normalize(formatRelativeTime(twoHoursAgo, 'sw'));
    // Swahili relative time for "2 hours ago" is "saa 2 zilizopita".
    expect(out).toMatch(/saa 2 zilizopita|2 saa zilizopita/i);
  });

  it('formats future times', () => {
    const inThreeDays = new Date('2024-01-18T12:00:00.000Z');
    const en = normalize(formatRelativeTime(inThreeDays, 'en'));
    expect(en).toMatch(/in 3 days/);

    const fr = normalize(formatRelativeTime(inThreeDays, 'fr'));
    expect(fr).toMatch(/dans 3 jours/);
  });

  it('formats minutes and days', () => {
    const fiveMinutesAgo = new Date('2024-01-15T11:55:00.000Z');
    expect(normalize(formatRelativeTime(fiveMinutesAgo, 'en'))).toMatch(
      /5 minutes ago/
    );

    const oneDayAgo = new Date('2024-01-14T12:00:00.000Z');
    expect(normalize(formatRelativeTime(oneDayAgo, 'en'))).toMatch(
      /1 day ago|yesterday/
    );
  });
});

describe('parseAmount', () => {
  it('parses plain dot-decimal amounts', () => {
    expect(parseAmount('1234.56', 'en')).toBe(1234.56);
    expect(parseAmount('0.5', 'en')).toBe(0.5);
    expect(parseAmount('100', 'en')).toBe(100);
  });

  it('parses comma-decimal amounts in locales that use a comma', () => {
    expect(parseAmount('1234,56', 'fr')).toBe(1234.56);
    expect(parseAmount('0,5', 'fr')).toBe(0.5);
  });

  it('accepts a dot decimal separator in every locale', () => {
    expect(parseAmount('1234.56', 'fr')).toBe(1234.56);
    expect(parseAmount('1234.56', 'sw')).toBe(1234.56);
  });

  it('accepts a comma decimal separator in every locale', () => {
    expect(parseAmount('1234,56', 'en')).toBe(1234.56);
    expect(parseAmount('1234,56', 'sw')).toBe(1234.56);
  });

  it('handles grouped input without corrupting the amount', () => {
    // en: comma is a grouping separator, dot is decimal.
    expect(parseAmount('1,234.56', 'en')).toBe(1234.56);
    // fr: space is a grouping separator, comma is decimal.
    expect(parseAmount('1 234,56', 'fr')).toBe(1234.56);
    expect(parseAmount('1\u00a0234,56', 'fr')).toBe(1234.56);
    expect(parseAmount('1\u202f234,56', 'fr')).toBe(1234.56);
  });

  it('does not corrupt amounts when a single comma is present', () => {
    // A single comma with 1-2 trailing digits is treated as a decimal separator.
    expect(parseAmount('12,5', 'en')).toBe(12.5);
    expect(parseAmount('12,50', 'en')).toBe(12.5);
    // A single comma with 3 trailing digits is treated as grouping.
    expect(parseAmount('1,234', 'en')).toBe(1234);
  });

  it('does not corrupt amounts when a single dot is present', () => {
    expect(parseAmount('12.5', 'fr')).toBe(12.5);
    expect(parseAmount('12.50', 'fr')).toBe(12.5);
    expect(parseAmount('1.234', 'fr')).toBe(1234);
  });

  it('handles both separators present', () => {
    // Whichever separator appears last is the decimal separator.
    expect(parseAmount('1,234.56', 'en')).toBe(1234.56);
    expect(parseAmount('1.234,56', 'fr')).toBe(1234.56);
    expect(parseAmount('1,234.56', 'fr')).toBe(1234.56);
    expect(parseAmount('1.234,56', 'en')).toBe(1234.56);
  });

  it('handles whitespace and currency symbols', () => {
    expect(parseAmount(' 1234.56 ', 'en')).toBe(1234.56);
    expect(parseAmount('1 234,56', 'fr')).toBe(1234.56);
  });

  it('handles negative amounts', () => {
    expect(parseAmount('-1234.56', 'en')).toBe(-1234.56);
    expect(parseAmount('-1234,56', 'fr')).toBe(-1234.56);
  });

  it('returns NaN for invalid input', () => {
    expect(Number.isNaN(parseAmount('', 'en'))).toBe(true);
    expect(Number.isNaN(parseAmount('abc', 'en'))).toBe(true);
    expect(Number.isNaN(parseAmount('12.34.56', 'en'))).toBe(true);
  });

  it('does not lose precision for crypto amounts', () => {
    expect(parseAmount('0.1234567', 'en')).toBe(0.1234567);
    expect(parseAmount('0,1234567', 'fr')).toBe(0.1234567);
  });
});