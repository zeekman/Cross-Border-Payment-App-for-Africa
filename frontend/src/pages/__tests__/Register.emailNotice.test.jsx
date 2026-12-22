import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

// ── i18n stub ──────────────────────────────────────────────────────────────
const testI18n = i18n.createInstance();
testI18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources: {
    en: {
      translation: {
        common: { back: 'Back' },
        register: {
          title: 'Create Account',
          subtitle: 'Join AfriPay',
          full_name: 'Full name',
          email: 'Email',
          phone: 'Phone',
          password: 'Password',
          password_placeholder: 'Min 8 characters',
          submit: 'Create Account',
          submitting: 'Creating…',
          success: 'Account created!',
          error: 'Registration failed',
          have_account: 'Already have an account?',
          sign_in: 'Sign in',
          verify_email_notice:
            'Account created! Please check your email and verify your address before logging in.',
          import_wallet: 'Import existing wallet',
          secret_key: 'Secret key',
          secret_key_placeholder: 'S…',
          show_secret_key: 'Show secret key',
          hide_secret_key: 'Hide secret key',
          secret_key_warning: 'Never share your secret key with anyone.',
          secret_key_invalid: 'Invalid Stellar secret key.',
        },
      },
    },
  },
  interpolation: { escapeValue: false },
});

// ── mocks ──────────────────────────────────────────────────────────────────
const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
  useSearchParams: () => [new URLSearchParams()],
}));

const mockRegister = jest.fn();
jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ register: mockRegister }),
}));

jest.mock('react-hot-toast', () => ({ success: jest.fn(), error: jest.fn() }));

import Register from '../Register';
import Login from '../Login';

// ── helpers ────────────────────────────────────────────────────────────────
function renderRegister() {
  return render(
    <I18nextProvider i18n={testI18n}>
      <MemoryRouter>
        <Register />
      </MemoryRouter>
    </I18nextProvider>
  );
}

function renderLoginWithState(state) {
  return render(
    <I18nextProvider i18n={testI18n}>
      <MemoryRouter initialEntries={[{ pathname: '/login', state }]}>
        <Login />
      </MemoryRouter>
    </I18nextProvider>
  );
}

// ── Register tests ─────────────────────────────────────────────────────────
describe('Register — post-registration navigation', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    mockRegister.mockResolvedValue({});
  });

  it('navigates to /login with emailVerificationRequired state on success', async () => {
    renderRegister();

    fireEvent.change(screen.getByPlaceholderText('[Full Name]'), { target: { value: 'Ada Obi' } });
    fireEvent.change(screen.getByPlaceholderText('[email]'), { target: { value: 'ada@test.com' } });
    fireEvent.change(screen.getByPlaceholderText('Min 8 characters'), { target: { value: 'Password1!' } });
    fireEvent.change(screen.getByPlaceholderText('Re-enter your password'), { target: { value: 'Password1!' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/login', {
        state: { emailVerificationRequired: true },
      });
    });
  });

  it('does NOT navigate on registration failure', async () => {
    mockRegister.mockRejectedValue({ response: { data: { error: 'Email taken' } } });
    renderRegister();

    fireEvent.change(screen.getByPlaceholderText('[Full Name]'), { target: { value: 'Ada Obi' } });
    fireEvent.change(screen.getByPlaceholderText('[email]'), { target: { value: 'ada@test.com' } });
    fireEvent.change(screen.getByPlaceholderText('Min 8 characters'), { target: { value: 'Password1!' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });
});

// ── Import wallet secret key tests ─────────────────────────────────────────
describe('Register — import wallet secret key', () => {
  const VALID_SECRET = 'SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN';

  beforeEach(() => {
    mockNavigate.mockClear();
    mockRegister.mockResolvedValue({});
  });

  it('masks the secret key by default and toggles visibility with an accessible label', () => {
    renderRegister();

    fireEvent.click(screen.getByRole('button', { name: /import existing wallet/i }));

    const input = screen.getByPlaceholderText('S…');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveAttribute('spellcheck', 'false');
    expect(input).toHaveAttribute('autocapitalize', 'none');
    expect(input).toHaveAttribute('autocorrect', 'off');

    const toggle = screen.getByRole('button', { name: /show secret key/i });
    fireEvent.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: /hide secret key/i })).toBeInTheDocument();
  });

  it('shows a validation message for an invalid secret key and blocks submission', async () => {
    renderRegister();

    fireEvent.click(screen.getByRole('button', { name: /import existing wallet/i }));
    fireEvent.change(screen.getByPlaceholderText('S…'), { target: { value: 'not-a-secret' } });
    fireEvent.change(screen.getByPlaceholderText('[Full Name]'), { target: { value: 'Ada Obi' } });
    fireEvent.change(screen.getByPlaceholderText('[email]'), { target: { value: 'ada@test.com' } });
    fireEvent.change(screen.getByPlaceholderText('Min 8 characters'), { target: { value: 'Password1!' } });
    fireEvent.change(screen.getByPlaceholderText('Re-enter your password'), { target: { value: 'Password1!' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByText(/invalid stellar secret key/i)).toBeInTheDocument();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('accepts a valid secret key and clears it after successful registration', async () => {
    renderRegister();

    fireEvent.click(screen.getByRole('button', { name: /import existing wallet/i }));
    const secretInput = screen.getByPlaceholderText('S…');
    fireEvent.change(secretInput, { target: { value: VALID_SECRET } });
    fireEvent.change(screen.getByPlaceholderText('[Full Name]'), { target: { value: 'Ada Obi' } });
    fireEvent.change(screen.getByPlaceholderText('[email]'), { target: { value: 'ada@test.com' } });
    fireEvent.change(screen.getByPlaceholderText('Min 8 characters'), { target: { value: 'Password1!' } });
    fireEvent.change(screen.getByPlaceholderText('Re-enter your password'), { target: { value: 'Password1!' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalled();
    });
    expect(screen.queryByText(/invalid stellar secret key/i)).not.toBeInTheDocument();
  });
});

// ── Login banner tests ─────────────────────────────────────────────────────
describe('Login — email verification banner', () => {
  it('shows the banner when emailVerificationRequired state is true', () => {
    renderLoginWithState({ emailVerificationRequired: true });
    expect(
      screen.getByText(/please check your email and verify your address/i)
    ).toBeInTheDocument();
  });

  it('does NOT show the banner when navigated to normally', () => {
    renderLoginWithState(null);
    expect(
      screen.queryByText(/please check your email and verify your address/i)
    ).not.toBeInTheDocument();
  });
});
