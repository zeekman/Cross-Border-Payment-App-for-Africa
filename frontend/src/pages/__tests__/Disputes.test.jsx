import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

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

const mockUsePaymentStream = vi.fn();

vi.mock('../../hooks/usePaymentStream', () => ({
  usePaymentStream: (...args) => mockUsePaymentStream(...args),
  default: (...args) => mockUsePaymentStream(...args),
}));

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'user-1', address: 'GUSER1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890' },
    isAuthenticated: true,
  }),
  default: () => ({
    user: { id: 'user-1', address: 'GUSER1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890' },
    isAuthenticated: true,
  }),
}));

vi.mock('../../components/Toast', () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  }),
}));

vi.mock('../../utils/format', () => ({
  shortenAddress: (addr) => (addr ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : ''),
  formatDate: (d) => (d ? new Date(d).toISOString().split('T')[0] : ''),
  formatDateTime: (d) => (d ? new Date(d).toISOString() : ''),
  formatAmount: (a) => `${a} XLM`,
}));

// Lazy-loaded pages are imported directly for unit tests.
import DisputesList from '../Disputes';
import DisputeDetail from '../DisputeDetail';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = new Date('2025-06-15T12:00:00.000Z').getTime();

const ADDRESSES = {
  sender: 'GSENDER1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890',
  recipient: 'GRECIPIENT1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789',
  agent: 'GAGENT1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678901234',
};

const baseDispute = (overrides = {}) => ({
  id: 'dispute-1',
  contract_id: 'contract-1',
  title: 'Work not delivered',
  description: 'The freelancer did not deliver the agreed work.',
  status: 'open',
  created_at: new Date(NOW - 1000 * 60 * 60 * 24).toISOString(),
  updated_at: new Date(NOW - 1000 * 60 * 60).toISOString(),
  evidence_deadline: new Date(NOW + 1000 * 60 * 60 * 24).toISOString(),
  appeal_deadline: null,
  resolution_deadline: null,
  claim_expired: false,
  amount: 1000,
  currency: 'XLM',
  parties: {
    sender: ADDRESSES.sender,
    recipient: ADDRESSES.recipient,
    agent: ADDRESSES.agent,
  },
  evidence: [],
  evidence_count: 0,
  evidence_limit: 5,
  outcome: null,
  timeline: [],
  ...overrides,
});

const makeEvidence = (overrides = {}) => ({
  id: 'ev-1',
  dispute_id: 'dispute-1',
  submitter: ADDRESSES.sender,
  submitter_role: 'sender',
  description: 'Screenshot of chat',
  file_name: 'chat.png',
  file_size: 1024,
  file_url: 'https://example.com/chat.png',
  integrity_status: 'verified',
  created_at: new Date(NOW - 1000 * 60 * 30).toISOString(),
  ...overrides,
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderWithProviders(ui, { route = '/disputes', path = '/disputes' } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path={path} element={ui} />
          <Route path="/disputes/:id" element={<div data-testid="detail-route" />} />
          <Route path="/disputes" element={<div data-testid="list-route" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderDetail(dispute, { route = `/disputes/${dispute.id}` } = {}) {
  return renderWithProviders(<DisputeDetail />, {
    route,
    path: '/disputes/:id',
  });
}

function renderList() {
  return renderWithProviders(<DisputesList />, {
    route: '/disputes',
    path: '/disputes',
  });
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  mockUsePaymentStream.mockReturnValue({
    events: [],
    connected: true,
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Disputes list
// ---------------------------------------------------------------------------

describe('Disputes list page', () => {
  it('renders the list of disputes with status chips', async () => {
    mockApiGet.mockResolvedValueOnce({
      data: {
        disputes: [
          baseDispute({ id: 'd-1', status: 'open', title: 'Open dispute' }),
          baseDispute({ id: 'd-2', status: 'awaiting_resolution', title: 'Awaiting dispute' }),
          baseDispute({ id: 'd-3', status: 'appeal_window', title: 'Appeal window dispute' }),
          baseDispute({ id: 'd-4', status: 'under_appeal', title: 'Under appeal dispute' }),
          baseDispute({ id: 'd-5', status: 'resolved', title: 'Resolved dispute' }),
          baseDispute({ id: 'd-6', status: 'expired', title: 'Expired dispute' }),
        ],
        total: 6,
        page: 1,
        page_size: 10,
      },
    });

    renderList();

    await waitFor(() => {
      expect(screen.getByText('Open dispute')).toBeInTheDocument();
    });

    expect(screen.getByText('Awaiting dispute')).toBeInTheDocument();
    expect(screen.getByText('Appeal window dispute')).toBeInTheDocument();
    expect(screen.getByText('Under appeal dispute')).toBeInTheDocument();
    expect(screen.getByText('Resolved dispute')).toBeInTheDocument();
    expect(screen.getByText('Expired dispute')).toBeInTheDocument();

    // Status chips / filters
    expect(screen.getByRole('button', { name: /open/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /awaiting resolution/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /appeal window/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /under appeal/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /resolved/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /expired/i })).toBeInTheDocument();
  });

  it('shows an empty state when there are no disputes', async () => {
    mockApiGet.mockResolvedValueOnce({
      data: { disputes: [], total: 0, page: 1, page_size: 10 },
    });

    renderList();

    await waitFor(() => {
      expect(screen.getByText(/no disputes/i)).toBeInTheDocument();
    });
  });

  it('filters disputes by status chip', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    mockApiGet.mockResolvedValueOnce({
      data: {
        disputes: [baseDispute({ id: 'd-1', status: 'open', title: 'Open dispute' })],
        total: 1,
        page: 1,
        page_size: 10,
      },
    });

    renderList();

    await waitFor(() => {
      expect(screen.getByText('Open dispute')).toBeInTheDocument();
    });

    mockApiGet.mockResolvedValueOnce({
      data: {
        disputes: [baseDispute({ id: 'd-5', status: 'resolved', title: 'Resolved dispute' })],
        total: 1,
        page: 1,
        page_size: 10,
      },
    });

    await user.click(screen.getByRole('button', { name: /resolved/i }));

    await waitFor(() => {
      expect(screen.getByText('Resolved dispute')).toBeInTheDocument();
    });

    expect(mockApiGet).toHaveBeenLastCalledWith(
      expect.stringContaining('/disputes'),
      expect.objectContaining({
        params: expect.objectContaining({ status: 'resolved' }),
      })
    );
  });

  it('navigates to the detail page when a dispute is clicked', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    mockApiGet.mockResolvedValueOnce({
      data: {
        disputes: [baseDispute({ id: 'd-1', status: 'open', title: 'Open dispute' })],
        total: 1,
        page: 1,
        page_size: 10,
      },
    });

    renderList();

    await waitFor(() => {
      expect(screen.getByText('Open dispute')).toBeInTheDocument();
    });

    await user.click(screen.getByText('Open dispute'));

    expect(mockNavigate).toHaveBeenCalledWith('/disputes/d-1');
  });

  it('paginates through disputes', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    mockApiGet.mockResolvedValueOnce({
      data: {
        disputes: [baseDispute({ id: 'd-1', status: 'open', title: 'Open dispute' })],
        total: 25,
        page: 1,
        page_size: 10,
      },
    });

    renderList();

    await waitFor(() => {
      expect(screen.getByText('Open dispute')).toBeInTheDocument();
    });

    mockApiGet.mockResolvedValueOnce({
      data: {
        disputes: [baseDispute({ id: 'd-11', status: 'open', title: 'Page 2 dispute' })],
        total: 25,
        page: 2,
        page_size: 10,
      },
    });

    const nextButton = screen.getByRole('button', { name: /next/i });
    await user.click(nextButton);

    await waitFor(() => {
      expect(screen.getByText('Page 2 dispute')).toBeInTheDocument();
    });
  });

  it('refreshes the list when the window regains focus', async () => {
    mockApiGet.mockResolvedValue({
      data: {
        disputes: [baseDispute({ id: 'd-1', status: 'open', title: 'Open dispute' })],
        total: 1,
        page: 1,
        page_size: 10,
      },
    });

    renderList();

    await waitFor(() => {
      expect(screen.getByText('Open dispute')).toBeInTheDocument();
    });

    const callsBefore = mockApiGet.mock.calls.length;

    window.dispatchEvent(new Event('focus'));

    await waitFor(() => {
      expect(mockApiGet.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });
});

// ---------------------------------------------------------------------------
// Dispute detail — lifecycle states
// ---------------------------------------------------------------------------

describe('Dispute detail page — lifecycle states', () => {
  it('renders the open state with timeline and parties', async () => {
    const dispute = baseDispute({
      status: 'open',
      timeline: [
        { event: 'dispute_opened', timestamp: new Date(NOW - 1000 * 60 * 60 * 24).toISOString() },
      ],
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/work not delivered/i)).toBeInTheDocument();
    });

    // Parties
    expect(screen.getByText(/GSEND...7890/)).toBeInTheDocument();
    expect(screen.getByText(/GRECI...6789/)).toBeInTheDocument();
    expect(screen.getByText(/GAGEN...1234/)).toBeInTheDocument();

    // Timeline
    expect(screen.getByText(/dispute opened/i)).toBeInTheDocument();
  });

  it('renders the awaiting resolution state', async () => {
    const dispute = baseDispute({
      status: 'awaiting_resolution',
      evidence_deadline: new Date(NOW - 1000 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/awaiting resolution/i)).toBeInTheDocument();
    });
  });

  it('renders the appeal window state with a countdown', async () => {
    const dispute = baseDispute({
      status: 'appeal_window',
      appeal_deadline: new Date(NOW + 1000 * 60 * 60 * 2).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/appeal window/i)).toBeInTheDocument();
    });

    expect(screen.getByText(/02:00:00|1:59:5|2h/i)).toBeInTheDocument();
  });

  it('renders the under appeal state', async () => {
    const dispute = baseDispute({
      status: 'under_appeal',
      appeal_deadline: new Date(NOW - 1000 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/under appeal/i)).toBeInTheDocument();
    });
  });

  it('renders the resolved state with outcome and fund movement', async () => {
    const dispute = baseDispute({
      status: 'resolved',
      outcome: {
        decision: 'sender_wins',
        amount_to_sender: 1000,
        amount_to_recipient: 0,
        tx_hash: 'abc123txhash',
      },
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/resolved/i)).toBeInTheDocument();
    });

    expect(screen.getByText(/sender wins/i)).toBeInTheDocument();
    expect(screen.getByText(/1000 XLM/i)).toBeInTheDocument();

    const explorerLink = screen.getByRole('link', { name: /stellar explorer/i });
    expect(explorerLink).toHaveAttribute(
      'href',
      expect.stringContaining('abc123txhash')
    );
  });

  it('renders the expired state with a claim action', async () => {
    const dispute = baseDispute({
      status: 'expired',
      claim_expired: true,
      resolution_deadline: new Date(NOW - 1000 * 60 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/expired/i)).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /claim/i })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Action visibility & deadline gating
// ---------------------------------------------------------------------------

describe('Dispute detail page — action visibility and deadline gating', () => {
  it('shows "Add evidence" while the evidence deadline has not passed', async () => {
    const dispute = baseDispute({
      status: 'open',
      evidence_deadline: new Date(NOW + 1000 * 60 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /add evidence/i })).toBeInTheDocument();
    });
  });

  it('hides "Add evidence" after the evidence deadline has passed', async () => {
    const dispute = baseDispute({
      status: 'open',
      evidence_deadline: new Date(NOW - 1000 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/work not delivered/i)).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /add evidence/i })).not.toBeInTheDocument();
  });

  it('hides "Add evidence" when the per-party evidence limit is reached', async () => {
    const dispute = baseDispute({
      status: 'open',
      evidence_deadline: new Date(NOW + 1000 * 60 * 60).toISOString(),
      evidence_count: 5,
      evidence_limit: 5,
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/work not delivered/i)).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /add evidence/i })).not.toBeInTheDocument();
    expect(screen.getByText(/evidence limit/i)).toBeInTheDocument();
  });

  it('shows "Appeal" only during the appeal window', async () => {
    const dispute = baseDispute({
      status: 'appeal_window',
      appeal_deadline: new Date(NOW + 1000 * 60 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /appeal/i })).toBeInTheDocument();
    });
  });

  it('hides "Appeal" outside the appeal window', async () => {
    const dispute = baseDispute({
      status: 'resolved',
      appeal_deadline: new Date(NOW - 1000 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/resolved/i)).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /^appeal$/i })).not.toBeInTheDocument();
  });

  it('hides "Appeal" once the appeal deadline has passed even if status is appeal_window', async () => {
    const dispute = baseDispute({
      status: 'appeal_window',
      appeal_deadline: new Date(NOW - 1000 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/work not delivered/i)).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /^appeal$/i })).not.toBeInTheDocument();
  });

  it('shows "Claim" only when claim_expired applies', async () => {
    const dispute = baseDispute({
      status: 'expired',
      claim_expired: true,
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /claim/i })).toBeInTheDocument();
    });
  });

  it('hides "Claim" when claim_expired is false', async () => {
    const dispute = baseDispute({
      status: 'resolved',
      claim_expired: false,
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/resolved/i)).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /claim/i })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Evidence list & upload
// ---------------------------------------------------------------------------

describe('Dispute detail page — evidence', () => {
  it('lists evidence with submitter, timestamp, integrity status and download link', async () => {
    const dispute = baseDispute({
      status: 'open',
      evidence: [
        makeEvidence({ id: 'ev-1', integrity_status: 'verified' }),
        makeEvidence({
          id: 'ev-2',
          submitter: ADDRESSES.recipient,
          submitter_role: 'recipient',
          description: 'Delivery receipt',
          file_name: 'receipt.pdf',
          integrity_status: 'tampered',
        }),
      ],
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText('Screenshot of chat')).toBeInTheDocument();
    });

    expect(screen.getByText('Delivery receipt')).toBeInTheDocument();
    expect(screen.getByText(/verified/i)).toBeInTheDocument();
    expect(screen.getByText(/tampered/i)).toBeInTheDocument();

    const downloadLinks = screen.getAllByRole('link', { name: /download/i });
    expect(downloadLinks).toHaveLength(2);
    expect(downloadLinks[0]).toHaveAttribute('href', 'https://example.com/chat.png');
  });

  it('uploads evidence and shows progress', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    const dispute = baseDispute({
      status: 'open',
      evidence_deadline: new Date(NOW + 1000 * 60 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /add evidence/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /add evidence/i }));

    const file = new File(['hello'], 'evidence.txt', { type: 'text/plain' });
    const input = screen.getByLabelText(/file/i);
    await user.upload(input, file);

    const descriptionInput = screen.getByLabelText(/description/i);
    await user.type(descriptionInput, 'Proof of delivery');

    let resolveUpload;
    mockApiPost.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        })
    );

    await user.click(screen.getByRole('button', { name: /submit/i }));

    // Progress indicator should appear while the upload is in flight.
    await waitFor(() => {
      expect(screen.getByText(/uploading/i)).toBeInTheDocument();
    });

    resolveUpload({ data: { id: 'ev-new' } });

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        expect.stringContaining('/evidence'),
        expect.anything()
      );
    });
  });

  it('rejects files that exceed the size limit', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    const dispute = baseDispute({
      status: 'open',
      evidence_deadline: new Date(NOW + 1000 * 60 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /add evidence/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /add evidence/i }));

    // 11 MB file exceeds the 10 MB limit.
    const bigFile = new File([new Uint8Array(11 * 1024 * 1024)], 'big.bin', {
      type: 'application/octet-stream',
    });
    const input = screen.getByLabelText(/file/i);
    await user.upload(input, bigFile);

    await waitFor(() => {
      expect(screen.getByText(/exceeds.*size|too large|10 ?mb/i)).toBeInTheDocument();
    });

    expect(mockApiPost).not.toHaveBeenCalled();
  });

  it('handles the backend evidence limit error gracefully', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    const dispute = baseDispute({
      status: 'open',
      evidence_deadline: new Date(NOW + 1000 * 60 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /add evidence/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /add evidence/i }));

    const file = new File(['hello'], 'evidence.txt', { type: 'text/plain' });
    await user.upload(screen.getByLabelText(/file/i), file);
    await user.type(screen.getByLabelText(/description/i), 'Proof');

    mockApiPost.mockRejectedValueOnce({
      response: {
        status: 400,
        data: { message: 'Evidence limit reached for this party' },
      },
    });

    await user.click(screen.getByRole('button', { name: /submit/i }));

    await waitFor(() => {
      expect(screen.getByText(/evidence limit reached/i)).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// Appeal countdown & claim
// ---------------------------------------------------------------------------

describe('Dispute detail page — appeal countdown and claim', () => {
  it('counts down the appeal window and hides the appeal button when it expires', async () => {
    const dispute = baseDispute({
      status: 'appeal_window',
      appeal_deadline: new Date(NOW + 1000 * 5).toISOString(), // 5 seconds
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /appeal/i })).toBeInTheDocument();
    });

    expect(screen.getByText(/00:00:0[0-5]/)).toBeInTheDocument();

    // Advance past the deadline.
    vi.advanceTimersByTime(6000);

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^appeal$/i })).not.toBeInTheDocument();
    });
  });

  it('submits an appeal during the appeal window', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    const dispute = baseDispute({
      status: 'appeal_window',
      appeal_deadline: new Date(NOW + 1000 * 60 * 60).toISOString(),
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /appeal/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /appeal/i }));

    const reasonInput = screen.getByLabelText(/reason/i);
    await user.type(reasonInput, 'New evidence available');

    mockApiPost.mockResolvedValueOnce({ data: { id: 'appeal-1' } });

    await user.click(screen.getByRole('button', { name: /submit appeal/i }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        expect.stringContaining('/appeal'),
        expect.objectContaining({ reason: 'New evidence available' })
      );
    });
  });

  it('claims funds when claim_expired applies', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    const dispute = baseDispute({
      status: 'expired',
      claim_expired: true,
    });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /claim/i })).toBeInTheDocument();
    });

    mockApiPost.mockResolvedValueOnce({ data: { success: true } });

    await user.click(screen.getByRole('button', { name: /claim/i }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        expect.stringContaining('/claim'),
        expect.anything()
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Real-time refresh
// ---------------------------------------------------------------------------

describe('Dispute detail page — real-time refresh', () => {
  it('refreshes the dispute when a dispute event is pushed', async () => {
    const dispute = baseDispute({ status: 'open' });

    mockApiGet.mockResolvedValueOnce({ data: dispute });

    const { rerender } = renderDetail(dispute);

    await waitFor(() => {
      expect(screen.getByText(/work not delivered/i)).toBeInTheDocument();
    });

    const updated = baseDispute({ status: 'appeal_window', appeal_deadline: new Date(NOW + 1000 * 60 * 60).toISOString() });
    mockApiGet.mockResolvedValueOnce({ data: updated });

    mockUsePaymentStream.mockReturnValue({
      events: [{ type: 'dispute_updated', dispute_id: 'dispute-1' }],
      connected: true,
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    });

    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/disputes/dispute-1']}>
          <Routes>
            <Route path="/disputes/:id" element={<DisputeDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/appeal window/i)).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// E2E happy path
// ---------------------------------------------------------------------------

describe('Disputes E2E happy path', () => {
  it('lists a dispute, opens it, adds evidence, and sees it in the timeline', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    const openDispute = baseDispute({
      id: 'dispute-1',
      status: 'open',
      title: 'Work not delivered',
      evidence_deadline: new Date(NOW + 1000 * 60 * 60).toISOString(),
    });

    mockApiGet.mockImplementation((url) => {
      if (url.includes('/disputes/dispute-1')) {
        return Promise.resolve({ data: openDispute });
      }
      return Promise.resolve({
        data: { disputes: [openDispute], total: 1, page: 1, page_size: 10 },
      });
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/disputes']}>
          <Routes>
            <Route path="/disputes" element={<DisputesList />} />
            <Route path="/disputes/:id" element={<DisputeDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // 1. List shows the dispute.
    await waitFor(() => {
      expect(screen.getByText('Work not delivered')).toBeInTheDocument();
    });

    // 2. Open the detail page.
    await user.click(screen.getByText('Work not delivered'));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /add evidence/i })).toBeInTheDocument();
    });

    // 3. Add evidence.
    await user.click(screen.getByRole('button', { name: /add evidence/i }));

    const file = new File(['proof'], 'proof.txt', { type: 'text/plain' });
    await user.upload(screen.getByLabelText(/file/i), file);
    await user.type(screen.getByLabelText(/description/i), 'Proof of delivery');

    mockApiPost.mockResolvedValueOnce({ data: { id: 'ev-new' } });

    await user.click(screen.getByRole('button', { name: /submit/i }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        expect.stringContaining('/evidence'),
        expect.anything()
      );
    });

    // 4. The timeline reflects the new evidence.
    const updatedDispute = {
      ...openDispute,
      evidence: [makeEvidence({ id: 'ev-new', description: 'Proof of delivery' })],
      timeline: [
        { event: 'dispute_opened', timestamp: openDispute.created_at },
        { event: 'evidence_submitted', timestamp: new Date(NOW).toISOString() },
      ],
    };

    mockApiGet.mockImplementation((url) => {
      if (url.includes('/disputes/dispute-1')) {
        return Promise.resolve({ data: updatedDispute });
      }
      return Promise.resolve({
        data: { disputes: [updatedDispute], total: 1, page: 1, page_size: 10 },
      });
    });

    window.dispatchEvent(new Event('focus'));

    await waitFor(() => {
      expect(screen.getByText('Proof of delivery')).toBeInTheDocument();
    });

    expect(screen.getByText(/evidence submitted/i)).toBeInTheDocument();
  });
});