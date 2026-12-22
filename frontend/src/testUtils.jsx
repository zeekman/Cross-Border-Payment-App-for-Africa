import React from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from './i18n';
import { AuthContext } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { CurrencyProvider } from './context/CurrencyContext';

export const defaultAuth = {
  user: { id: 'user-1', email: 'test@example.com', full_name: 'Test User', walletAddress: 'GTESTWALLET' },
  loading: false,
  login: jest.fn(),
  register: jest.fn(),
  logout: jest.fn(),
  updateUser: jest.fn(),
};

/**
 * Auth value for admin-only routes (Issue 108/109).
 */
export const adminAuth = {
  ...defaultAuth,
  user: {
    ...defaultAuth.user,
    id: 'admin-1',
    email: 'admin@example.com',
    full_name: 'Admin User',
    role: 'admin',
    is_admin: true,
  },
};

/**
 * Run `fn` with i18n.language set to `locale`, restoring the previous
 * language afterwards. Supports sync and async callbacks.
 */
export function withLocale(locale, fn) {
  const previous = i18n.language;
  if (typeof i18n.changeLanguage === 'function') {
    i18n.changeLanguage(locale);
  } else {
    i18n.language = locale;
  }
  const restore = () => {
    if (typeof i18n.changeLanguage === 'function') {
      i18n.changeLanguage(previous);
    } else {
      i18n.language = previous;
    }
  };
  let result;
  try {
    result = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(restore);
  }
  restore();
  return result;
}

/**
 * Render a component wrapped in every provider the app needs (FE-127):
 * Router, Auth (mocked value, no network), Theme, Currency and i18n.
 *
 * Pass `locale` to render under a specific language (en, fr, sw) and
 * `admin: true` (or `auth: adminAuth`) for admin-only routes.
 */
export function renderWithProviders(
  ui,
  { route = '/', auth = {}, locale, admin = false, ...options } = {}
) {
  const baseAuth = admin ? adminAuth : defaultAuth;
  const authValue = { ...baseAuth, ...auth };
  const previousLocale = i18n.language;
  if (locale) {
    if (typeof i18n.changeLanguage === 'function') {
      i18n.changeLanguage(locale);
    } else {
      i18n.language = locale;
    }
  }
  function Wrapper({ children }) {
    return (
      <MemoryRouter initialEntries={[route]}>
        <AuthContext.Provider value={authValue}>
          <ThemeProvider>
            <CurrencyProvider>{children}</CurrencyProvider>
          </ThemeProvider>
        </AuthContext.Provider>
      </MemoryRouter>
    );
  }
  const result = render(ui, { wrapper: Wrapper, ...options });
  if (locale) {
    const restore = () => {
      if (typeof i18n.changeLanguage === 'function') {
        i18n.changeLanguage(previousLocale);
      } else {
        i18n.language = previousLocale;
      }
    };
    const originalUnmount = result.unmount;
    result.unmount = (...args) => {
      restore();
      return originalUnmount(...args);
    };
  }
  return { authValue, ...result };
}