import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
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

// Auth context mock: admin by default, overridable per test.
const authState = {
  user: { id: 'admin-1', role: 'admin', email: 'admin@example.com' },
  isAuthenticated: true,
  isLoading: false,
};

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => authState,
}));

// API client mock.
const apiMock = {
  get: vi.fn(),
  post: vi.fn(),
  getBlob: vi.fn(),
};

vi.mock('../../../services/api', () => ({
  default: apiMock,
  api: apiMock,
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const makeSubmission = (overrides = {}) => ({
  id: 'sub-1',
  userId: 'user-1',
  userName: 'Alice Johnson',
  userEmail: 'alice@example.com',
  tierRequested: 'tier2',
  submittedAt: '2024-03-01T10:00:00.000Z',
  country: 'US',
  status: 'pending',
  amlScreening: {
    status: 'clear',
    riskScore: 12,
    matches: 0,
    provider: 'screening-co',
  },
  attestation: { status: 'pending', txHash: null, error: null },
  fields: {
    fullName: 'Alice Johnson',
    dateOfBirth: '1990-01-01',
    address: '123 Main St, Springfield',
    documentType: 'passport',
    documentNumber: 'X1234567',
  },
  documents: [
    { id: 'doc-1', name: 'passport.jpg', mimeType: 'image/jpeg', size: 12345 },
  ],
  ...overrides,
});

const makeSubmissions = (count) =>
  Array.from({ length: count }, (_, i) =>
    makeSubmission({
      id: `sub-${i + 1}`,
      userId: `user-${i + 1}`,
      userName: `User ${String(i + 1).padStart(2, '0')}`,
      userEmail: `user${i + 1}@example.com`,
      submittedAt: new Date(
        Date.UTC(2024, 0, 1 + i, 12, 0, 0)
      ).toISOString(),
      country: ['US', 'GB', 'DE', 'FR', 'JP'][i % 5],
    })
  );

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const renderPage = async () => {
  const { default: AdminKyc } = await import('../AdminKyc');
  return render(
    <MemoryRouter initialEntries={['/admin/kyc']}>
      <Routes>
        <Route path="/admin/kyc" element={<AdminKyc />} />
      </Routes>
    </MemoryRouter>
  );
};

const setupDefaultApi = (submissions = makeSubmissions(3)) => {
  apiMock.get.mockImplementation((url) => {
    if (url.includes('/admin/kyc/queue') || url.includes('/admin/kyc')) {
      return Promise.resolve({
        data: {
          submissions,
          total: submissions.length,
          page: 1,
          pageSize: 10,
        },
      });
    }
    return Promise.resolve({ data: {} });
  });
  apiMock.post.mockResolvedValue({ data: { success: true } });
  apiMock.getBlob.mockResolvedValue(new Blob(['fake-image'], { type: 'image/jpeg' }));
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AdminKyc page', () => {
  let createObjectURLSpy;
  let revokeObjectURLSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    authState.user = { id: 'admin-1', role: 'admin', email: 'admin@example.com' };
    authState.isAuthenticated = true;

    createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => 'blob:mock-url');
    revokeObjectURLSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    createObjectURLSpy?.mockRestore();
    revokeObjectURLSpy?.mockRestore();
  });

  describe('queue rendering', () => {
    it('renders pending submissions with user, tier, submitted date, country and AML summary', async () => {
      setupDefaultApi([makeSubmission()]);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      expect(screen.getByText(/alice@example\.com/i)).toBeInTheDocument();
      expect(screen.getByText(/tier\s*2/i)).toBeInTheDocument();
      expect(screen.getByText('US')).toBeInTheDocument();
      // AML screening summary
      expect(screen.getByText(/clear/i)).toBeInTheDocument();
    });

    it('shows an empty state when there are no pending submissions', async () => {
      setupDefaultApi([]);
      await renderPage();

      await waitFor(() => {
        expect(
          screen.getByText(/no pending|no submissions|queue is empty/i)
        ).toBeInTheDocument();
      });
    });

    it('shows an error state when the queue fails to load', async () => {
      apiMock.get.mockRejectedValue(new Error('Network error'));
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText(/failed to load|error/i)).toBeInTheDocument();
      });
    });
  });

  describe('sorting', () => {
    it('sorts the queue by submitted date when the header is clicked', async () => {
      const submissions = [
        makeSubmission({
          id: 'sub-a',
          userId: 'user-a',
          userName: 'Zed Older',
          submittedAt: '2024-01-01T00:00:00.000Z',
        }),
        makeSubmission({
          id: 'sub-b',
          userId: 'user-b',
          userName: 'Amy Newer',
          submittedAt: '2024-03-01T00:00:00.000Z',
        }),
      ];
      setupDefaultApi(submissions);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Zed Older')).toBeInTheDocument();
      });

      const dateHeader = screen.getByRole('columnheader', {
        name: /submitted|date/i,
      });
      fireEvent.click(dateHeader);

      await waitFor(() => {
        const rows = screen.getAllByRole('row');
        // First data row after header should now be the newer submission.
        expect(within(rows[1]).getByText('Amy Newer')).toBeInTheDocument();
      });
    });

    it('sorts the queue by user name when the header is clicked', async () => {
      const submissions = [
        makeSubmission({
          id: 'sub-a',
          userId: 'user-a',
          userName: 'Zed',
          submittedAt: '2024-01-01T00:00:00.000Z',
        }),
        makeSubmission({
          id: 'sub-b',
          userId: 'user-b',
          userName: 'Amy',
          submittedAt: '2024-03-01T00:00:00.000Z',
        }),
      ];
      setupDefaultApi(submissions);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Zed')).toBeInTheDocument();
      });

      const nameHeader = screen.getByRole('columnheader', { name: /user/i });
      fireEvent.click(nameHeader);

      await waitFor(() => {
        const rows = screen.getAllByRole('row');
        expect(within(rows[1]).getByText('Amy')).toBeInTheDocument();
      });
    });
  });

  describe('pagination', () => {
    it('paginates the queue and requests the next page', async () => {
      const page1 = makeSubmissions(10);
      const page2 = [
        makeSubmission({
          id: 'sub-11',
          userId: 'user-11',
          userName: 'Page Two User',
          submittedAt: '2024-02-01T00:00:00.000Z',
        }),
      ];

      apiMock.get.mockImplementation((url, config) => {
        const page = config?.params?.page ?? 1;
        return Promise.resolve({
          data: {
            submissions: page === 1 ? page1 : page2,
            total: 11,
            page,
            pageSize: 10,
          },
        });
      });

      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('User 01')).toBeInTheDocument();
      });

      const nextButton = screen.getByRole('button', { name: /next/i });
      fireEvent.click(nextButton);

      await waitFor(() => {
        expect(screen.getByText('Page Two User')).toBeInTheDocument();
      });

      expect(apiMock.get).toHaveBeenCalledWith(
        expect.stringContaining('/admin/kyc'),
        expect.objectContaining({
          params: expect.objectContaining({ page: 2 }),
        })
      );
    });
  });

  describe('review panel and document viewer', () => {
    it('opens the review panel and loads the document as a blob', async () => {
      setupDefaultApi([makeSubmission()]);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Alice Johnson'));

      await waitFor(() => {
        expect(screen.getByText(/Alice Johnson/)).toBeInTheDocument();
        expect(screen.getByText(/123 Main St/)).toBeInTheDocument();
      });

      await waitFor(() => {
        expect(apiMock.getBlob).toHaveBeenCalledWith(
          expect.stringContaining('/admin/kyc/user-1/document')
        );
      });

      expect(createObjectURLSpy).toHaveBeenCalled();
    });

    it('revokes the object URL when the review panel closes', async () => {
      setupDefaultApi([makeSubmission()]);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Alice Johnson'));

      await waitFor(() => {
        expect(createObjectURLSpy).toHaveBeenCalled();
      });

      const closeButton = screen.getByRole('button', { name: /close/i });
      fireEvent.click(closeButton);

      await waitFor(() => {
        expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:mock-url');
      });
    });

    it('handles document load failure gracefully', async () => {
      setupDefaultApi([makeSubmission()]);
      apiMock.getBlob.mockRejectedValue(new Error('Document not found'));

      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Alice Johnson'));

      await waitFor(() => {
        expect(
          screen.getByText(/failed to load document|document.*error|unable to load/i)
        ).toBeInTheDocument();
      });

      // Should not have created an object URL for a failed load.
      expect(createObjectURLSpy).not.toHaveBeenCalled();
    });
  });

  describe('approve flow', () => {
    it('approves a submission after confirmation and refreshes the queue', async () => {
      const submission = makeSubmission();
      setupDefaultApi([submission]);

      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Alice Johnson'));

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /approve/i })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /approve/i }));

      // Confirmation modal appears.
      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      const dialog = screen.getByRole('dialog');
      const confirmButton = within(dialog).getByRole('button', {
        name: /confirm|approve/i,
      });
      fireEvent.click(confirmButton);

      await waitFor(() => {
        expect(apiMock.post).toHaveBeenCalledWith(
          expect.stringContaining('/admin/kyc/user-1/approve'),
          expect.objectContaining({
            tier: expect.anything(),
          })
        );
      });

      // Queue is refreshed after approval.
      await waitFor(() => {
        expect(apiMock.get).toHaveBeenCalledTimes(2);
      });
    });

    it('does not approve when the confirmation is cancelled', async () => {
      setupDefaultApi([makeSubmission()]);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Alice Johnson'));

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /approve/i })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /approve/i }));

      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      const dialog = screen.getByRole('dialog');
      const cancelButton = within(dialog).getByRole('button', {
        name: /cancel/i,
      });
      fireEvent.click(cancelButton);

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      expect(apiMock.post).not.toHaveBeenCalled();
    });
  });

  describe('revoke flow', () => {
    it('requires a reason before revoking', async () => {
      setupDefaultApi([makeSubmission()]);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Alice Johnson'));

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: /reject|revoke/i })
        ).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /reject|revoke/i }));

      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      const dialog = screen.getByRole('dialog');
      const confirmButton = within(dialog).getByRole('button', {
        name: /confirm|revoke|reject/i,
      });

      // Attempt to confirm without a reason.
      fireEvent.click(confirmButton);

      await waitFor(() => {
        expect(
          within(dialog).getByText(/reason.*required|please provide a reason/i)
        ).toBeInTheDocument();
      });

      expect(apiMock.post).not.toHaveBeenCalled();
    });

    it('revokes a submission when a reason is provided', async () => {
      setupDefaultApi([makeSubmission()]);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Alice Johnson'));

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: /reject|revoke/i })
        ).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /reject|revoke/i }));

      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      const dialog = screen.getByRole('dialog');
      const reasonInput = within(dialog).getByRole('textbox');
      fireEvent.change(reasonInput, {
        target: { value: 'Document appears forged' },
      });

      const confirmButton = within(dialog).getByRole('button', {
        name: /confirm|revoke|reject/i,
      });
      fireEvent.click(confirmButton);

      await waitFor(() => {
        expect(apiMock.post).toHaveBeenCalledWith(
          expect.stringContaining('/admin/kyc/user-1/revoke'),
          expect.objectContaining({
            reason: 'Document appears forged',
          })
        );
      });

      // Queue is refreshed after revoke.
      await waitFor(() => {
        expect(apiMock.get).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('attestation status', () => {
    it('shows pending attestation status', async () => {
      setupDefaultApi([
        makeSubmission({
          attestation: { status: 'pending', txHash: null, error: null },
        }),
      ]);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      expect(screen.getByText(/pending/i)).toBeInTheDocument();
    });

    it('shows failed attestation status with a retry action', async () => {
      setupDefaultApi([
        makeSubmission({
          attestation: {
            status: 'failed',
            txHash: null,
            error: 'Transaction reverted',
          },
        }),
      ]);
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      expect(screen.getByText(/failed/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    });
  });

  describe('access control', () => {
    it('denies access to non-admin users', async () => {
      authState.user = { id: 'user-1', role: 'user', email: 'user@example.com' };
      setupDefaultApi([makeSubmission()]);

      await renderPage();

      await waitFor(() => {
        expect(
          screen.getByText(/not authorized|access denied|forbidden/i)
        ).toBeInTheDocument();
      });

      expect(apiMock.get).not.toHaveBeenCalled();
    });
  });
});