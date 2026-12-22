import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from 'i18next';
import { initReactI18next, I18nextProvider } from 'react-i18next';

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

const mockToast = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
};

vi.mock('../../components/Toast', () => ({
  useToast: () => mockToast,
  ToastProvider: ({ children }) => children,
}));

vi.mock('../../components/AttachmentInput', () => ({
  default: ({ onChange, maxFiles, maxSizeMb, accept }) => (
    <div data-testid="attachment-input">
      <input
        data-testid="attachment-input-file"
        type="file"
        accept={accept}
        multiple={maxFiles > 1}
        onChange={(e) => onChange(Array.from(e.target.files || []))}
      />
      <span data-testid="attachment-limits">
        {maxFiles}:{maxSizeMb}
      </span>
    </div>
  ),
}));

vi.mock('../../components/StepUpPrompt', () => ({
  default: ({ open, onConfirm, onCancel, title }) =>
    open ? (
      <div data-testid="step-up-prompt">
        <span>{title}</span>
        <button type="button" onClick={() => onConfirm('123456')}>
          confirm-step-up
        </button>
        <button type="button" onClick={onCancel}>
          cancel-step-up
        </button>
      </div>
    ) : null,
}));

const mockApiGet = vi.fn();
const mockApiPost = vi.fn();

vi.mock('../../lib/api', () => ({
  default: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
  },
  api: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
  },
}));

vi.mock('../../lib/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'user-1', publicKey: 'GUSER', displayName: 'Test User' },
    isAuthenticated: true,
  }),
}));

// ---------------------------------------------------------------------------
// i18n setup (English only, keys returned as-is fallback)
// ---------------------------------------------------------------------------

const resources = {
  en: {
    translation: {
      openDispute: {
        title: 'Open a dispute',
        subtitle: 'Tell us what went wrong with this escrow.',
        loading: 'Loading escrow details…',
        missingEscrowId: 'No escrow was specified. Please open a dispute from the escrow page.',
        escrowNotFound: 'We could not find that escrow. It may have been removed or the link is incorrect.',
        loadError: 'Failed to load escrow details. Please try again.',
        retry: 'Retry',
        escrowSummary: 'Escrow summary',
        amount: 'Amount',
        agent: 'Agent',
        confirmedAt: 'Confirmed at',
        deadline: 'Challenge deadline',
        reasonLabel: 'Reason',
        reasonPlaceholder: 'Select a reason',
        reasons: {
          notReceived: 'I did not receive the funds',
          partialAmount: 'I received a partial amount',
          wrongRecipient: 'Funds went to the wrong recipient',
          other: 'Other',
        },
        descriptionLabel: 'Description',
        descriptionPlaceholder: 'Describe what happened in detail…',
        descriptionHint: 'Between {{min}} and {{max}} characters.',
        descriptionTooShort: 'Description must be at least {{min}} characters.',
        descriptionTooLong: 'Description must be at most {{max}} characters.',
        reasonRequired: 'Please select a reason.',
        evidenceLabel: 'Evidence',
        evidenceHint: 'Up to {{maxFiles}} files, {{maxSizeMb}}MB each.',
        filingFee: 'Filing fee',
        yourBalance: 'Your balance',
        insufficientBalance: 'Insufficient balance to cover the filing fee.',
        deadlinePassed: 'The challenge period has ended. You can no longer open a dispute for this escrow.',
        submit: 'Submit dispute',
        submitting: 'Submitting…',
        cancel: 'Cancel',
        confirmTitle: 'Confirm dispute submission',
        confirmBody: 'A filing fee of {{fee}} will be charged. Continue?',
        confirm: 'Confirm',
        success: 'Dispute opened successfully.',
        submitError: 'Could not open the dispute. Please try again.',
        errors: {
          insufficientBalance: 'Insufficient balance to cover the filing fee.',
          deadlinePassed: 'The challenge period has ended.',
          duplicate: 'A dispute is already open for this escrow.',
          unauthorized: 'You are not authorized to open a dispute for this escrow.',
          validation: 'Please check the form and try again.',
          network: 'Network error. Please check your connection and try again.',
          unknown: 'Something went wrong. Please try again.',
        },
      },
    },
  },
};

async function setupI18n() {
  if (!i18n.isInitialized) {
    await i18n.use(initReactI18next).init({
      resources,
      lng: 'en',
      fallbackLng: 'en',
      interpolation: { escapeValue: false },
    });
  }
  return i18n;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ESCROW_ID = 'escrow-123';

const validEscrow = {
  id: ESCROW_ID,
  amount: '250.00',
  asset: 'XLM',
  agent: { id: 'agent-1', displayName: 'Agent Smith', publicKey: 'GAGENT' },
  confirmedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  challengeDeadline: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  status: 'confirmed',
};

const expiredEscrow = {
  ...validEscrow,
  challengeDeadline: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
};

const userBalance = { balance: '1000.00', asset: 'XLM' };
const lowBalance = { balance: '1.00', asset: 'XLM' };
const filingFee = { fee: '10.00', asset: 'XLM' };

function mockEscrowLoad(escrow = validEscrow, balance = userBalance, fee = filingFee) {
  mockApiGet.mockImplementation((url) => {
    if (url.includes(`/escrows/${ESCROW_ID}`)) {
      return Promise.resolve({ data: escrow });
    }
    if (url.includes('/escrows') && url.includes(ESCROW_ID)) {
      return Promise.resolve({ data: escrow });
    }
    if (url.includes('/balance') || url.includes('/wallet')) {
      return Promise.resolve({ data: balance });
    }
    if (url.includes('/disputes/fee') || url.includes('/config/filing-fee')) {
      return Promise.resolve({ data: fee });
    }
    if (url.includes('/disputes')) {
      return Promise.resolve({ data: { disputes: [] } });
    }
    return Promise.resolve({ data: {} });
  });
}

function renderPage(initialEntry = `/disputes/new?escrow=${ESCROW_ID}`) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/disputes/new" element={<OpenDispute />} />
            <Route path="/disputes/:id" element={<div data-testid="dispute-detail">Dispute detail</div>} />
            <Route path="/escrow/:id" element={<div data-testid="escrow-page">Escrow page</div>} />
            <Route path="*" element={<div data-testid="not-found">Not found</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>
  );
}

// Lazy import so mocks are registered first
let OpenDispute;

beforeEach(async () => {
  await setupI18n();
  vi.clearAllMocks();
  mockNavigate.mockReset();
  mockApiGet.mockReset();
  mockApiPost.mockReset();
  ({ default: OpenDispute } = await import('../OpenDispute'));
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OpenDispute page', () => {
  describe('rendering', () => {
    it('renders the form when a valid escrow id is provided', async () => {
      mockEscrowLoad();
      renderPage();

      await waitFor(() => {
        expect(screen.getByText(/Open a dispute/i)).toBeInTheDocument();
      });

      expect(screen.getByText(/Escrow summary/i)).toBeInTheDocument();
      expect(screen.getByText(/250\.00/)).toBeInTheDocument();
      expect(screen.getByText(/Agent Smith/)).toBeInTheDocument();
      expect(screen.getByLabelText(/Reason/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/Description/i)).toBeInTheDocument();
      expect(screen.getByTestId('attachment-input')).toBeInTheDocument();
    });

    it('shows a helpful error when no escrow id is provided', async () => {
      renderPage('/disputes/new');

      await waitFor(() => {
        expect(
          screen.getByText(/No escrow was specified/i)
        ).toBeInTheDocument();
      });

      expect(screen.queryByLabelText(/Reason/i)).not.toBeInTheDocument();
    });

    it('shows a helpful error when the escrow id is unknown', async () => {
      mockApiGet.mockImplementation((url) => {
        if (url.includes('/escrows/')) {
          return Promise.reject({ response: { status: 404 } });
        }
        return Promise.resolve({ data: {} });
      });

      renderPage('/disputes/new?escrow=unknown-id');

      await waitFor(() => {
        expect(
          screen.getByText(/could not find that escrow/i)
        ).toBeInTheDocument();
      });
    });

    it('shows a load error with retry when the escrow request fails', async () => {
      mockApiGet.mockImplementation((url) => {
        if (url.includes('/escrows/')) {
          return Promise.reject({ response: { status: 500 } });
        }
        return Promise.resolve({ data: {} });
      });

      renderPage();

      await waitFor(() => {
        expect(
          screen.getByText(/Failed to load escrow details/i)
        ).toBeInTheDocument();
      });

      expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
    });
  });

  describe('validation', () => {
    it('blocks submission when no reason is selected', async () => {
      mockEscrowLoad();
      const user = userEvent.setup();
      renderPage();

      await waitFor(() => {
        expect(screen.getByLabelText(/Reason/i)).toBeInTheDocument();
      });

      await user.type(
        screen.getByLabelText(/Description/i),
        'This is a sufficiently long description of the problem.'
      );

      await user.click(screen.getByRole('button', { name: /Submit dispute/i }));

      await waitFor(() => {
        expect(screen.getByText(/Please select a reason/i)).toBeInTheDocument();
      });

      expect(mockApiPost).not.toHaveBeenCalled();
    });

    it('blocks submission when the description is too short', async () => {
      mockEscrowLoad();
      const user = userEvent.setup();
      renderPage();

      await waitFor(() => {
        expect(screen.getByLabelText(/Reason/i)).toBeInTheDocument();
      });

      await user.selectOptions(
        screen.getByLabelText(/Reason/i),
        'not_received'
      );
      await user.type(screen.getByLabelText(/Description/i), 'short');

      await user.click(screen.getByRole('button', { name: /Submit dispute/i }));

      await waitFor(() => {
        expect(
          screen.getByText(/Description must be at least/i)
        ).toBeInTheDocument();
      });

      expect(mockApiPost).not.toHaveBeenCalled();
    });

    it('blocks submission when the description is too long', async () => {
      mockEscrowLoad();
      const user = userEvent.setup();
      renderPage();

      await waitFor(() => {
        expect(screen.getByLabelText(/Reason/i)).toBeInTheDocument();
      });

      await user.selectOptions(
        screen.getByLabelText(/Reason/i),
        'not_received'
      );
      await user.type(
        screen.getByLabelText(/Description/i),
        'a'.repeat(5000)
      );

      await user.click(screen.getByRole('button', { name: /Submit dispute/i }));

      await waitFor(() => {
        expect(
          screen.getByText(/Description must be at most/i)
        ).toBeInTheDocument();
      });

      expect(mockApiPost).not.toHaveBeenCalled();
    });
  });

  describe('deadline handling', () => {
    it('blocks submission after the challenge-period deadline and explains why', async () => {
      mockEscrowLoad(expiredEscrow);
      renderPage();

      await waitFor(() => {
        expect(
          screen.getByText(/challenge period has ended/i)
        ).toBeInTheDocument();
      });

      const submitButton = screen.queryByRole('button', {
        name: /Submit dispute/i,
      });
      if (submitButton) {
        expect(submitButton).toBeDisabled();
      }
    });
  });

  describe('filing fee and balance', () => {
    it('displays the filing fee and the user balance', async () => {
      mockEscrowLoad(validEscrow, userBalance, filingFee);
      renderPage();

      await waitFor(() => {
        expect(screen.getByText(/Filing fee/i)).toBeInTheDocument();
      });

      expect(screen.getByText(/10\.00/)).toBeInTheDocument();
      expect(screen.getByText(/Your balance/i)).toBeInTheDocument();
      expect(screen.getByText(/1000\.00/)).toBeInTheDocument();
    });

    it('shows an insufficient-balance state before submission', async () => {
      mockEscrowLoad(validEscrow, lowBalance, filingFee);
      renderPage();

      await waitFor(() => {
        expect(
          screen.getByText(/Insufficient balance to cover the filing fee/i)
        ).toBeInTheDocument();
      });

      const submitButton = screen.queryByRole('button', {
        name: /Submit dispute/i,
      });
      if (submitButton) {
        expect(submitButton).toBeDisabled();
      }
    });
  });

  describe('submission', () => {
    it('submits the dispute and navigates to the dispute detail page', async () => {
      mockEscrowLoad();
      mockApiPost.mockResolvedValue({
        data: { id: 'dispute-456', status: 'open' },
      });

      const user = userEvent.setup();
      renderPage();

      await waitFor(() => {
        expect(screen.getByLabelText(/Reason/i)).toBeInTheDocument();
      });

      await user.selectOptions(
        screen.getByLabelText(/Reason/i),
        'not_received'
      );
      await user.type(
        screen.getByLabelText(/Description/i),
        'The agent confirmed payout but I never received the funds.'
      );

      await user.click(screen.getByRole('button', { name: /Submit dispute/i }));

      // Confirmation step (step-up prompt)
      await waitFor(() => {
        expect(screen.getByTestId('step-up-prompt')).toBeInTheDocument();
      });
      await user.click(screen.getByText('confirm-step-up'));

      await waitFor(() => {
        expect(mockApiPost).toHaveBeenCalled();
      });

      const [url, body, config] = mockApiPost.mock.calls[0];
      expect(url).toMatch(/\/disputes/);
      expect(body).toMatchObject({
        escrowId: ESCROW_ID,
        reason: 'not_received',
      });
      expect(body.description).toContain('never received the funds');
      // Idempotency key should be sent
      const headers =
        config?.headers || config?.config?.headers || {};
      const idempotencyKey =
        headers['Idempotency-Key'] ||
        headers['idempotency-key'] ||
        headers['X-Idempotency-Key'];
      expect(idempotencyKey).toBeTruthy();

      await waitFor(() => {
        expect(mockNavigate).toHaveBeenCalledWith('/disputes/dispute-456');
      });

      await waitFor(() => {
        expect(screen.getByTestId('dispute-detail')).toBeInTheDocument();
      });
    });

    it('does not submit when the confirmation step is cancelled', async () => {
      mockEscrowLoad();
      const user = userEvent.setup();
      renderPage();

      await waitFor(() => {
        expect(screen.getByLabelText(/Reason/i)).toBeInTheDocument();
      });

      await user.selectOptions(
        screen.getByLabelText(/Reason/i),
        'not_received'
      );
      await user.type(
        screen.getByLabelText(/Description/i),
        'The agent confirmed payout but I never received the funds.'
      );

      await user.click(screen.getByRole('button', { name: /Submit dispute/i }));

      await waitFor(() => {
        expect(screen.getByTestId('step-up-prompt')).toBeInTheDocument();
      });
      await user.click(screen.getByText('cancel-step-up'));

      expect(mockApiPost).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });

  describe('API error mapping', () => {
    async function fillAndSubmit(user) {
      await waitFor(() => {
        expect(screen.getByLabelText(/Reason/i)).toBeInTheDocument();
      });
      await user.selectOptions(
        screen.getByLabelText(/Reason/i),
        'not_received'
      );
      await user.type(
        screen.getByLabelText(/Description/i),
        'The agent confirmed payout but I never received the funds.'
      );
      await user.click(screen.getByRole('button', { name: /Submit dispute/i }));
      await waitFor(() => {
        expect(screen.getByTestId('step-up-prompt')).toBeInTheDocument();
      });
      await user.click(screen.getByText('confirm-step-up'));
    }

    it('maps an insufficient-balance API error to a friendly message', async () => {
      mockEscrowLoad();
      mockApiPost.mockRejectedValue({
        response: {
          status: 400,
          data: { code: 'INSUFFICIENT_BALANCE', message: 'Insufficient balance' },
        },
      });

      const user = userEvent.setup();
      renderPage();
      await fillAndSubmit(user);

      await waitFor(() => {
        expect(
          screen.getByText(/Insufficient balance to cover the filing fee/i)
        ).toBeInTheDocument();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('maps a deadline-passed API error to a friendly message', async () => {
      mockEscrowLoad();
      mockApiPost.mockRejectedValue({
        response: {
          status: 400,
          data: { code: 'DEADLINE_PASSED', message: 'Deadline passed' },
        },
      });

      const user = userEvent.setup();
      renderPage();
      await fillAndSubmit(user);

      await waitFor(() => {
        expect(
          screen.getByText(/challenge period has ended/i)
        ).toBeInTheDocument();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('maps a duplicate-dispute API error to a friendly message', async () => {
      mockEscrowLoad();
      mockApiPost.mockRejectedValue({
        response: {
          status: 409,
          data: { code: 'DUPLICATE_DISPUTE', message: 'Already exists' },
        },
      });

      const user = userEvent.setup();
      renderPage();
      await fillAndSubmit(user);

      await waitFor(() => {
        expect(
          screen.getByText(/already open for this escrow/i)
        ).toBeInTheDocument();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('maps a 401/403 API error to an unauthorized message', async () => {
      mockEscrowLoad();
      mockApiPost.mockRejectedValue({
        response: { status: 403, data: { message: 'Forbidden' } },
      });

      const user = userEvent.setup();
      renderPage();
      await fillAndSubmit(user);

      await waitFor(() => {
        expect(
          screen.getByText(/not authorized to open a dispute/i)
        ).toBeInTheDocument();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('maps a network error to a friendly message', async () => {
      mockEscrowLoad();
      mockApiPost.mockRejectedValue(new Error('Network Error'));

      const user = userEvent.setup();
      renderPage();
      await fillAndSubmit(user);

      await waitFor(() => {
        expect(
          screen.getByText(/Network error/i)
        ).toBeInTheDocument();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('maps an unknown API error to a generic message', async () => {
      mockEscrowLoad();
      mockApiPost.mockRejectedValue({
        response: { status: 500, data: { message: 'Internal Server Error' } },
      });

      const user = userEvent.setup();
      renderPage();
      await fillAndSubmit(user);

      await waitFor(() => {
        expect(
          screen.getByText(/Something went wrong/i)
        ).toBeInTheDocument();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });
});