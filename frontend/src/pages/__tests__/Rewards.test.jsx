import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

const mockApiGet = vi.fn();
const mockApiPost = vi.fn();

vi.mock('../../services/api', () => ({
  default: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
  },
  api: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
  },
}));

const mockUseAuth = vi.fn();
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

const mockUseCountUp = vi.fn((value) => value);
vi.mock('../../hooks/useCountUp', () => ({
  default: (...args) => mockUseCountUp(...args),
  useCountUp: (...args) => mockUseCountUp(...args),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, opts) => {
      if (typeof opts === 'string') return opts;
      if (opts && typeof opts === 'object' && 'defaultValue' in opts) {
        return opts.defaultValue;
      }
      return key;
    },
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
  Trans: ({ children }) => children,
}));

// Confirmation modal stub: renders title/children and confirm/cancel buttons.
vi.mock('../../components/common/ConfirmModal', () => ({
  default: ({ isOpen, title, children, onConfirm, onCancel, confirmLabel }) =>
    isOpen ? (
      <div role="dialog" aria-label={title || 'confirm'}>
        <h2>{title}</h2>
        <div>{children}</div>
        <button type="button" onClick={onCancel}>
          cancel
        </button>
        <button type="button" onClick={onConfirm}>
          {confirmLabel || 'confirm'}
        </button>
      </div>
    ) : null,
}));

// PIN / step-up modal stub.
vi.mock('../../components/common/PinModal', () => ({
  default: ({ isOpen, onSuccess, onCancel }) =>
    isOpen ? (
      <div role="dialog" aria-label="pin">
        <button type="button" onClick={onCancel}>
          pin-cancel
        </button>
        <button type="button" onClick={() => onSuccess('1234')}>
          pin-submit
        </button>
      </div>
    ) : null,
}));

// Lazy import of the page under test (after mocks are registered).
import Rewards from '../Rewards';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TIERS = [
  { id: 'bronze', name: 'Bronze', cost: 100, reward: '5% discount', threshold: 100 },
  { id: 'silver', name: 'Silver', cost: 500, reward: '10% discount', threshold: 500 },
  { id: 'gold', name: 'Gold', cost: 1000, reward: 'Free shipping', threshold: 1000 },
];

const HISTORY = [
  {
    id: 'h1',
    tierId: 'bronze',
    tierName: 'Bronze',
    points: 100,
    reward: '5% discount',
    status: 'completed',
    createdAt: '2024-01-15T10:00:00.000Z',
  },
  {
    id: 'h2',
    tierId: 'silver',
    tierName: 'Silver',
    points: 500,
    reward: '10% discount',
    status: 'pending',
    createdAt: '2024-02-20T12:30:00.000Z',
  },
];

function mockBalance(balance, extra = {}) {
  return {
    balance,
    points: balance,
    kycRequired: false,
    ...extra,
  };
}

function setupApi({
  balance = 250,
  tiers = TIERS,
  history = HISTORY,
  balanceExtra = {},
} = {}) {
  mockApiGet.mockImplementation((url) => {
    if (url.includes('/loyalty/balance')) {
      return Promise.resolve({ data: mockBalance(balance, balanceExtra) });
    }
    if (url.includes('/loyalty/tiers')) {
      return Promise.resolve({ data: tiers });
    }
    if (url.includes('/loyalty/history')) {
      return Promise.resolve({ data: history });
    }
    return Promise.resolve({ data: null });
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/rewards']}>
      <Rewards />
    </MemoryRouter>
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Rewards page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue({
      user: { id: 'u1', kycVerified: true },
      isAuthenticated: true,
    });
    mockUseCountUp.mockImplementation((value) => value);
    setupApi();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('rendering and data loading', () => {
    it('loads balance, tiers and history on mount', async () => {
      renderPage();

      await waitFor(() => {
        expect(mockApiGet).toHaveBeenCalledWith(
          expect.stringContaining('/loyalty/balance')
        );
        expect(mockApiGet).toHaveBeenCalledWith(
          expect.stringContaining('/loyalty/tiers')
        );
        expect(mockApiGet).toHaveBeenCalledWith(
          expect.stringContaining('/loyalty/history')
        );
      });
    });

    it('displays the balance using useCountUp', async () => {
      renderPage();

      await waitFor(() => {
        expect(mockUseCountUp).toHaveBeenCalledWith(250, expect.anything());
      });

      expect(screen.getByText(/250/)).toBeInTheDocument();
    });

    it('respects reduced motion when animating the balance', async () => {
      const matchMediaMock = vi.fn().mockImplementation((query) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      }));
      window.matchMedia = matchMediaMock;

      renderPage();

      await waitFor(() => {
        expect(mockUseCountUp).toHaveBeenCalled();
      });

      const call = mockUseCountUp.mock.calls[0];
      const options = call[1] || {};
      // Reduced motion should disable or shorten the animation.
      expect(
        options.duration === 0 ||
          options.enabled === false ||
          options.reducedMotion === true
      ).toBe(true);
    });

    it('renders the tier list with cost and reward', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      expect(screen.getByText('Silver')).toBeInTheDocument();
      expect(screen.getByText('Gold')).toBeInTheDocument();

      expect(screen.getByText(/5% discount/)).toBeInTheDocument();
      expect(screen.getByText(/10% discount/)).toBeInTheDocument();
      expect(screen.getByText(/Free shipping/)).toBeInTheDocument();

      expect(screen.getByText(/100/)).toBeInTheDocument();
      expect(screen.getByText(/500/)).toBeInTheDocument();
      expect(screen.getByText(/1000/)).toBeInTheDocument();
    });

    it('renders the redemption history', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText(/5% discount/)).toBeInTheDocument();
      });

      expect(screen.getByText(/10% discount/)).toBeInTheDocument();
      expect(screen.getByText(/completed/i)).toBeInTheDocument();
      expect(screen.getByText(/pending/i)).toBeInTheDocument();
    });
  });

  describe('tier progress calculation', () => {
    it('shows progress toward the next tier', async () => {
      // balance 250 -> next tier is Silver at 500 -> 50%
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Silver')).toBeInTheDocument();
      });

      const progress = screen.getByRole('progressbar');
      expect(progress).toHaveAttribute('aria-valuenow', '50');
      expect(progress).toHaveAttribute('aria-valuemin', '0');
      expect(progress).toHaveAttribute('aria-valuemax', '100');
    });

    it('shows 0% progress when balance is below the first tier', async () => {
      setupApi({ balance: 0 });
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('progressbar')).toBeInTheDocument();
      });

      const progress = screen.getByRole('progressbar');
      expect(progress).toHaveAttribute('aria-valuenow', '0');
    });

    it('shows 100% progress when the highest tier is reached', async () => {
      setupApi({ balance: 1500 });
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('progressbar')).toBeInTheDocument();
      });

      const progress = screen.getByRole('progressbar');
      expect(progress).toHaveAttribute('aria-valuenow', '100');
    });

    it('computes progress relative to the previous tier threshold', async () => {
      // balance 750 -> between Silver (500) and Gold (1000) -> 50%
      setupApi({ balance: 750 });
      renderPage();

      await waitFor(() => {
        expect(screen.getByRole('progressbar')).toBeInTheDocument();
      });

      const progress = screen.getByRole('progressbar');
      expect(progress).toHaveAttribute('aria-valuenow', '50');
    });

    it('shows the remaining points to the next tier', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText(/250/)).toBeInTheDocument();
      });

      // 500 - 250 = 250 remaining
      expect(screen.getByText(/250/)).toBeInTheDocument();
    });
  });

  describe('redeem flow', () => {
    it('opens a confirmation modal when redeeming a tier', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      const redeemButtons = screen.getAllByRole('button', {
        name: /redeem/i,
      });
      fireEvent.click(redeemButtons[0]);

      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('requires PIN/step-up before calling the redeem endpoint', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);

      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /confirm/i })
      );

      // PIN modal should appear; redeem endpoint not yet called.
      const pinDialog = await screen.findByRole('dialog', { name: /pin/i });
      expect(pinDialog).toBeInTheDocument();
      expect(mockApiPost).not.toHaveBeenCalled();

      fireEvent.click(
        within(pinDialog).getByRole('button', { name: /pin-submit/i })
      );

      await waitFor(() => {
        expect(mockApiPost).toHaveBeenCalledWith(
          expect.stringContaining('/loyalty/redeem'),
          expect.objectContaining({ tierId: 'bronze' }),
          expect.anything()
        );
      });
    });

    it('sends an idempotency key with the redeem request', async () => {
      mockApiPost.mockResolvedValue({
        data: { success: true, balance: 150 },
      });

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /confirm/i })
      );
      const pinDialog = await screen.findByRole('dialog', { name: /pin/i });
      fireEvent.click(
        within(pinDialog).getByRole('button', { name: /pin-submit/i })
      );

      await waitFor(() => {
        expect(mockApiPost).toHaveBeenCalled();
      });

      const [, body, config] = mockApiPost.mock.calls[0];
      const idempotencyKey =
        (config && config.headers && config.headers['Idempotency-Key']) ||
        (config && config.headers && config.headers['idempotency-key']) ||
        (body && body.idempotencyKey);

      expect(idempotencyKey).toBeTruthy();
      expect(typeof idempotencyKey).toBe('string');
    });

    it('shows a success state after redemption', async () => {
      mockApiPost.mockResolvedValue({
        data: { success: true, balance: 150 },
      });

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /confirm/i })
      );
      const pinDialog = await screen.findByRole('dialog', { name: /pin/i });
      fireEvent.click(
        within(pinDialog).getByRole('button', { name: /pin-submit/i })
      );

      await waitFor(() => {
        expect(screen.getByText(/success/i)).toBeInTheDocument();
      });
    });

    it('updates the balance optimistically and then reconciles it', async () => {
      let resolvePost;
      mockApiPost.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePost = resolve;
          })
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByText(/250/)).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /confirm/i })
      );
      const pinDialog = await screen.findByRole('dialog', { name: /pin/i });
      fireEvent.click(
        within(pinDialog).getByRole('button', { name: /pin-submit/i })
      );

      // Optimistic update: 250 - 100 = 150 before the request resolves.
      await waitFor(() => {
        expect(screen.getByText(/150/)).toBeInTheDocument();
      });

      // Reconcile with the server value.
      resolvePost({ data: { success: true, balance: 140 } });

      await waitFor(() => {
        expect(screen.getByText(/140/)).toBeInTheDocument();
      });
    });

    it('rolls back the optimistic balance on failure', async () => {
      mockApiPost.mockRejectedValue({
        response: { status: 500, data: { message: 'Server error' } },
      });

      renderPage();

      await waitFor(() => {
        expect(screen.getByText(/250/)).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /confirm/i })
      );
      const pinDialog = await screen.findByRole('dialog', { name: /pin/i });
      fireEvent.click(
        within(pinDialog).getByRole('button', { name: /pin-submit/i })
      );

      await waitFor(() => {
        expect(screen.getByText(/250/)).toBeInTheDocument();
      });
    });

    it('cancelling the confirmation modal does not redeem', async () => {
      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /cancel/i })
      );

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(mockApiPost).not.toHaveBeenCalled();
    });
  });

  describe('KYC-required error handling', () => {
    it('shows the verify identity CTA when the backend requires KYC', async () => {
      mockApiPost.mockRejectedValue({
        response: {
          status: 403,
          data: { code: 'KYC_REQUIRED', message: 'KYC verification required' },
        },
      });

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /confirm/i })
      );
      const pinDialog = await screen.findByRole('dialog', { name: /pin/i });
      fireEvent.click(
        within(pinDialog).getByRole('button', { name: /pin-submit/i })
      );

      const cta = await screen.findByRole('link', {
        name: /verify identity to redeem/i,
      });
      expect(cta).toHaveAttribute('href', '/kyc');
    });

    it('shows the verify identity CTA when the balance reports kycRequired', async () => {
      setupApi({ balanceExtra: { kycRequired: true } });
      renderPage();

      const cta = await screen.findByRole('link', {
        name: /verify identity to redeem/i,
      });
      expect(cta).toHaveAttribute('href', '/kyc');
    });

    it('maps the KYC error message from the backend', async () => {
      mockApiPost.mockRejectedValue({
        response: {
          status: 403,
          data: { code: 'KYC_REQUIRED', message: 'KYC verification required' },
        },
      });

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /confirm/i })
      );
      const pinDialog = await screen.findByRole('dialog', { name: /pin/i });
      fireEvent.click(
        within(pinDialog).getByRole('button', { name: /pin-submit/i })
      );

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });
    });

    it('shows a generic error for non-KYC failures', async () => {
      mockApiPost.mockRejectedValue({
        response: { status: 500, data: { message: 'Server error' } },
      });

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Bronze')).toBeInTheDocument();
      });

      fireEvent.click(screen.getAllByRole('button', { name: /redeem/i })[0]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(
        within(confirmDialog).getByRole('button', { name: /confirm/i })
      );
      const pinDialog = await screen.findByRole('dialog', { name: /pin/i });
      fireEvent.click(
        within(pinDialog).getByRole('button', { name: /pin-submit/i })
      );

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });

      expect(
        screen.queryByRole('link', { name: /verify identity to redeem/i })
      ).not.toBeInTheDocument();
    });
  });
});