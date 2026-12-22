import '@testing-library/jest-dom';

// Ensure Intl APIs used by the formatters exist in the Jest environment.
// Node's full-icu build provides these, but guard against minimal ICU builds
// and older jsdom environments so locale-dependent tests stay deterministic.
if (typeof Intl === 'undefined') {
  // eslint-disable-next-line no-global-assign
  Intl = {};
}

if (typeof Intl.NumberFormat !== 'function') {
  // Minimal fallback: enough for tests that only assert basic formatting.
  Intl.NumberFormat = function NumberFormat(locale, options = {}) {
    const { style, currency, minimumFractionDigits = 0, maximumFractionDigits = 2 } = options;
    return {
      format(value) {
        const num = Number(value);
        if (style === 'currency') {
          const fraction = Math.min(Math.max(minimumFractionDigits, 2), maximumFractionDigits);
          return `${currency ? `${currency} ` : ''}${num.toFixed(fraction)}`;
        }
        return num.toFixed(Math.min(maximumFractionDigits, 2));
      },
      formatToParts(value) {
        return [{ type: 'literal', value: this.format(value) }];
      },
    };
  };
}

if (typeof Intl.DateTimeFormat !== 'function') {
  Intl.DateTimeFormat = function DateTimeFormat() {
    return {
      format(date) {
        return new Date(date).toISOString();
      },
      formatToParts(date) {
        return [{ type: 'literal', value: new Date(date).toISOString() }];
      },
    };
  };
}

if (typeof Intl.RelativeTimeFormat !== 'function') {
  Intl.RelativeTimeFormat = function RelativeTimeFormat(locale, options = {}) {
    const { numeric = 'always' } = options;
    return {
      format(value, unit) {
        const abs = Math.abs(value);
        const plural = abs === 1 ? unit : `${unit}s`;
        if (numeric === 'auto' && value === 0) {
          return unit === 'day' ? 'today' : `this ${unit}`;
        }
        return value < 0 ? `${abs} ${plural} ago` : `in ${abs} ${plural}`;
      },
      formatToParts(value, unit) {
        return [{ type: 'literal', value: this.format(value, unit) }];
      },
    };
  };
}

// Reset the i18n language between tests so locale-dependent formatter tests
// do not leak state into one another.
afterEach(async () => {
  try {
    // Lazy require avoids circular imports during test setup.
    // eslint-disable-next-line global-require
    const i18nModule = require('./i18n');
    const i18n = i18nModule && (i18nModule.default || i18nModule);
    if (i18n && typeof i18n.changeLanguage === 'function') {
      await i18n.changeLanguage('en');
    }
  } catch (err) {
    // i18n may not be initialised in every test file; ignore.
  }
});