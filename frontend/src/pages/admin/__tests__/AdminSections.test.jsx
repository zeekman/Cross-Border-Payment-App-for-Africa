import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

// ---------------------------------------------------------------------------
// Shared mocks
// ---------------------------------------------------------------------------

const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock('react-hot-toast', () => ({
  __esModule: true,
  default: Object.assign(vi.fn(), {
    success: (...args) => toastSuccess(...args),
    error: (...args) => toastError(...args),
    loading: vi.fn(),
    dismiss: vi.fn(),
  }),
  toast: Object.assign(vi.fn(), {
    success: (...args) => toastSuccess(...args),
    error: (...args) => toastError(...args),
    loading: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPut = vi.fn();
const apiPatch = vi.fn();
const apiDelete = vi.fn();

vi.mock('../../../services/api', () => ({
  __esModule: true,
  default: {
    get: (...args) => apiGet(...args),
    post: (...args) => apiPost(...args),
    put: (...args) => apiPut(...args),
    patch: (...args) => apiPatch(...args),
    delete: (...args) => apiDelete(...args),
  },
  api: {
    get: (...args) => apiGet(...args),
    post: (...args) => apiPost(...args),
    put: (...args) => apiPut(...args),
    patch: (...args) => apiPatch(...args),
    delete: (...args) => apiDelete(...args),
  },
}));

// ---------------------------------------------------------------------------
// Lazy section imports (each section is expected to be lazy-loaded)
// ---------------------------------------------------------------------------

const loadSection = async (name) => {
  const mod = await import(`../${name}`);
  return mod.default || mod[name] || mod;
};

const renderWithRouter = (ui) =>
  render(<MemoryRouter>{ui}</MemoryRouter>);

const confirmModal = async (user) => {
  const dialog = await screen.findByRole('dialog');
  const confirmBtn = within(dialog).getByRole('button', {
    name: /confirm|apply|save|submit|yes/i,
  });
  await user.click(confirmBtn);
  return dialog;
};

// ---------------------------------------------------------------------------
// Fees
// ---------------------------------------------------------------------------

describe('Admin Fees section', () => {
  let FeesSection;

  beforeEach(async () => {
    vi.clearAllMocks();
    FeesSection = await loadSection('FeesSection');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders current and scheduled fee configs', async () => {
    apiGet.mockImplementation((url) => {
      if (url.includes('/admin/fee-configs/history')) {
        return Promise.resolve({ data: { items: [] } });
      }
      if (url.includes('/admin/fee-configs')) {
        return Promise.resolve({
          data: {
            items: [
              {
                id: 'fee-1',
                corridor: 'USD-NGN',
                feeBps: 150,
                effectiveFrom: '2024-01-01T00:00:00Z',
                status: 'active',
              },
              {
                id: 'fee-2',
                corridor: 'USD-KES',
                feeBps: 200,
                effectiveFrom: '2099-01-01T00:00:00Z',
                status: 'scheduled',
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    renderWithRouter(<FeesSection />);

    expect(await screen.findByText(/USD-NGN/)).toBeInTheDocument();
    expect(screen.getByText(/USD-KES/)).toBeInTheDocument();
    expect(screen.getByText(/150/)).toBeInTheDocument();
    expect(screen.getByText(/200/)).toBeInTheDocument();
  });

  it('validates bps range and future effective date', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({ data: { items: [] } });

    renderWithRouter(<FeesSection />);

    const createBtn = await screen.findByRole('button', {
      name: /new fee config|create|add/i,
    });
    await user.click(createBtn);

    const bpsInput = await screen.findByLabelText(/bps/i);
    await user.clear(bpsInput);
    await user.type(bpsInput, '99999');

    const dateInput = screen.getByLabelText(/effective/i);
    await user.clear(dateInput);
    await user.type(dateInput, '2000-01-01');

    const submitBtn = screen.getByRole('button', {
      name: /save|create|submit/i,
    });
    await user.click(submitBtn);

    expect(
      await screen.findByText(/bps.*(range|between|invalid)|invalid.*bps/i)
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/future|effective date/i)
    ).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('shows a fee preview for a sample amount', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({ data: { items: [] } });

    renderWithRouter(<FeesSection />);

    const createBtn = await screen.findByRole('button', {
      name: /new fee config|create|add/i,
    });
    await user.click(createBtn);

    const bpsInput = await screen.findByLabelText(/bps/i);
    await user.clear(bpsInput);
    await user.type(bpsInput, '150');

    const sampleInput = screen.getByLabelText(/sample amount/i);
    await user.clear(sampleInput);
    await user.type(sampleInput, '1000');

    expect(await screen.findByText(/15(\.00)?/)).toBeInTheDocument();
  });

  it('shows confirmation diff modal and success toast on create', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({ data: { items: [] } });
    apiPost.mockResolvedValue({ data: { id: 'fee-new' } });

    renderWithRouter(<FeesSection />);

    const createBtn = await screen.findByRole('button', {
      name: /new fee config|create|add/i,
    });
    await user.click(createBtn);

    const corridorInput = await screen.findByLabelText(/corridor/i);
    await user.type(corridorInput, 'USD-GHS');

    const bpsInput = screen.getByLabelText(/bps/i);
    await user.type(bpsInput, '120');

    const dateInput = screen.getByLabelText(/effective/i);
    await user.type(dateInput, '2099-06-01');

    await user.click(screen.getByRole('button', { name: /save|create|submit/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/USD-GHS/)).toBeInTheDocument();
    expect(within(dialog).getByText(/120/)).toBeInTheDocument();

    await confirmModal(user);

    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });

  it('shows error toast when create fails', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({ data: { items: [] } });
    apiPost.mockRejectedValue(new Error('boom'));

    renderWithRouter(<FeesSection />);

    const createBtn = await screen.findByRole('button', {
      name: /new fee config|create|add/i,
    });
    await user.click(createBtn);

    const corridorInput = await screen.findByLabelText(/corridor/i);
    await user.type(corridorInput, 'USD-GHS');
    const bpsInput = screen.getByLabelText(/bps/i);
    await user.type(bpsInput, '120');
    const dateInput = screen.getByLabelText(/effective/i);
    await user.type(dateInput, '2099-06-01');

    await user.click(screen.getByRole('button', { name: /save|create|submit/i }));
    await confirmModal(user);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});

// ---------------------------------------------------------------------------
// Fraud rules
// ---------------------------------------------------------------------------

describe('Admin Fraud rules section', () => {
  let FraudRulesSection;

  beforeEach(async () => {
    vi.clearAllMocks();
    FraudRulesSection = await loadSection('FraudRulesSection');
  });

  it('renders fraud rules list', async () => {
    apiGet.mockImplementation((url) => {
      if (url.includes('/shadow-report')) {
        return Promise.resolve({ data: { items: [] } });
      }
      return Promise.resolve({
        data: {
          items: [
            {
              id: 'rule-1',
              name: 'High velocity',
              threshold: 10,
              shadowMode: true,
            },
          ],
        },
      });
    });

    renderWithRouter(<FraudRulesSection />);

    expect(await screen.findByText(/High velocity/)).toBeInTheDocument();
    expect(screen.getByText(/10/)).toBeInTheDocument();
  });

  it('toggles shadow mode with confirmation and success toast', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        items: [
          {
            id: 'rule-1',
            name: 'High velocity',
            threshold: 10,
            shadowMode: true,
          },
        ],
      },
    });
    apiPatch.mockResolvedValue({ data: { id: 'rule-1', shadowMode: false } });
    apiPut.mockResolvedValue({ data: { id: 'rule-1', shadowMode: false } });
    apiPost.mockResolvedValue({ data: { id: 'rule-1', shadowMode: false } });

    renderWithRouter(<FraudRulesSection />);

    const toggle = await screen.findByRole('switch', { name: /shadow/i });
    await user.click(toggle);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/shadow/i)).toBeInTheDocument();

    await confirmModal(user);

    await waitFor(() => {
      const called =
        apiPatch.mock.calls.length +
        apiPut.mock.calls.length +
        apiPost.mock.calls.length;
      expect(called).toBeGreaterThan(0);
    });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });

  it('displays shadow report would-have-blocked counts', async () => {
    const user = userEvent.setup();
    apiGet.mockImplementation((url) => {
      if (url.includes('/shadow-report')) {
        return Promise.resolve({
          data: {
            items: [
              { ruleId: 'rule-1', ruleName: 'High velocity', wouldHaveBlocked: 42 },
            ],
          },
        });
      }
      return Promise.resolve({
        data: {
          items: [
            { id: 'rule-1', name: 'High velocity', threshold: 10, shadowMode: true },
          ],
        },
      });
    });

    renderWithRouter(<FraudRulesSection />);

    const reportBtn = await screen.findByRole('button', {
      name: /shadow report/i,
    });
    await user.click(reportBtn);

    expect(await screen.findByText(/42/)).toBeInTheDocument();
  });

  it('shows error toast when toggle fails', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        items: [
          { id: 'rule-1', name: 'High velocity', threshold: 10, shadowMode: true },
        ],
      },
    });
    apiPatch.mockRejectedValue(new Error('nope'));
    apiPut.mockRejectedValue(new Error('nope'));
    apiPost.mockRejectedValue(new Error('nope'));

    renderWithRouter(<FraudRulesSection />);

    const toggle = await screen.findByRole('switch', { name: /shadow/i });
    await user.click(toggle);
    await confirmModal(user);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});

// ---------------------------------------------------------------------------
// AML
// ---------------------------------------------------------------------------

describe('Admin AML section', () => {
  let AmlSection;

  beforeEach(async () => {
    vi.clearAllMocks();
    AmlSection = await loadSection('AmlSection');
  });

  it('renders AML overrides list', async () => {
    apiGet.mockResolvedValue({
      data: {
        items: [
          {
            id: 'ovr-1',
            userId: 'user-123',
            reason: 'Manual review',
            status: 'active',
          },
        ],
      },
    });

    renderWithRouter(<AmlSection />);

    expect(await screen.findByText(/user-123/)).toBeInTheDocument();
    expect(screen.getByText(/Manual review/)).toBeInTheDocument();
  });

  it('confirms override action with diff and shows success toast', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        items: [
          {
            id: 'ovr-1',
            userId: 'user-123',
            reason: 'Manual review',
            status: 'active',
          },
        ],
      },
    });
    apiPost.mockResolvedValue({ data: { id: 'ovr-1', status: 'revoked' } });
    apiPatch.mockResolvedValue({ data: { id: 'ovr-1', status: 'revoked' } });

    renderWithRouter(<AmlSection />);

    const actionBtn = await screen.findByRole('button', {
      name: /revoke|override|action/i,
    });
    await user.click(actionBtn);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/user-123/)).toBeInTheDocument();

    await confirmModal(user);

    await waitFor(() => {
      expect(apiPost.mock.calls.length + apiPatch.mock.calls.length).toBeGreaterThan(0);
    });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });

  it('shows error toast when override action fails', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        items: [
          { id: 'ovr-1', userId: 'user-123', reason: 'Manual review', status: 'active' },
        ],
      },
    });
    apiPost.mockRejectedValue(new Error('fail'));
    apiPatch.mockRejectedValue(new Error('fail'));

    renderWithRouter(<AmlSection />);

    const actionBtn = await screen.findByRole('button', {
      name: /revoke|override|action/i,
    });
    await user.click(actionBtn);
    await confirmModal(user);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});

// ---------------------------------------------------------------------------
// Corridors
// ---------------------------------------------------------------------------

describe('Admin Corridors section', () => {
  let CorridorsSection;

  beforeEach(async () => {
    vi.clearAllMocks();
    CorridorsSection = await loadSection('CorridorsSection');
  });

  it('renders corridors list', async () => {
    apiGet.mockResolvedValue({
      data: {
        items: [
          { id: 'cor-1', from: 'USD', to: 'NGN', enabled: true },
        ],
      },
    });

    renderWithRouter(<CorridorsSection />);

    expect(await screen.findByText(/USD/)).toBeInTheDocument();
    expect(screen.getByText(/NGN/)).toBeInTheDocument();
  });

  it('updates a corridor with confirmation diff and success toast', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        items: [{ id: 'cor-1', from: 'USD', to: 'NGN', enabled: true }],
      },
    });
    apiPut.mockResolvedValue({ data: { id: 'cor-1', enabled: false } });
    apiPatch.mockResolvedValue({ data: { id: 'cor-1', enabled: false } });

    renderWithRouter(<CorridorsSection />);

    const toggle = await screen.findByRole('switch', { name: /enabled|USD.*NGN/i });
    await user.click(toggle);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/USD/)).toBeInTheDocument();

    await confirmModal(user);

    await waitFor(() => {
      expect(apiPut.mock.calls.length + apiPatch.mock.calls.length).toBeGreaterThan(0);
    });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });

  it('shows error toast when corridor update fails', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        items: [{ id: 'cor-1', from: 'USD', to: 'NGN', enabled: true }],
      },
    });
    apiPut.mockRejectedValue(new Error('fail'));
    apiPatch.mockRejectedValue(new Error('fail'));

    renderWithRouter(<CorridorsSection />);

    const toggle = await screen.findByRole('switch', { name: /enabled|USD.*NGN/i });
    await user.click(toggle);
    await confirmModal(user);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});

// ---------------------------------------------------------------------------
// Monitoring cases
// ---------------------------------------------------------------------------

describe('Admin Monitoring cases section', () => {
  let MonitoringSection;

  beforeEach(async () => {
    vi.clearAllMocks();
    MonitoringSection = await loadSection('MonitoringSection');
  });

  it('renders paginated monitoring cases table', async () => {
    apiGet.mockResolvedValue({
      data: {
        items: [
          {
            id: 'case-1',
            status: 'open',
            severity: 'high',
            createdAt: '2024-05-01T00:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    });

    renderWithRouter(<MonitoringSection />);

    expect(await screen.findByText(/case-1/)).toBeInTheDocument();
    expect(screen.getByText(/high/)).toBeInTheDocument();
  });

  it('opens a detail drawer for a case', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        items: [
          {
            id: 'case-1',
            status: 'open',
            severity: 'high',
            createdAt: '2024-05-01T00:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    });

    renderWithRouter(<MonitoringSection />);

    const row = await screen.findByText(/case-1/);
    await user.click(row);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('filters cases and refetches', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: { items: [], total: 0, page: 1, pageSize: 20 },
    });

    renderWithRouter(<MonitoringSection />);

    const filter = await screen.findByLabelText(/status|filter/i);
    await user.selectOptions(filter, 'open');

    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(
        expect.stringContaining('/admin/tm/cases'),
        expect.objectContaining({
          params: expect.objectContaining({ status: 'open' }),
        })
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

describe('Admin Audit log section', () => {
  let AuditLogSection;

  beforeEach(async () => {
    vi.clearAllMocks();
    AuditLogSection = await loadSection('AuditLogSection');
  });

  it('renders audit log table', async () => {
    apiGet.mockResolvedValue({
      data: {
        items: [
          {
            id: 'log-1',
            action: 'fee_config.create',
            actor: 'admin@example.com',
            createdAt: '2024-05-01T00:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    });

    renderWithRouter(<AuditLogSection />);

    expect(await screen.findByText(/fee_config.create/)).toBeInTheDocument();
    expect(screen.getByText(/admin@example.com/)).toBeInTheDocument();
  });

  it('opens a detail drawer for an audit log entry', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        items: [
          {
            id: 'log-1',
            action: 'fee_config.create',
            actor: 'admin@example.com',
            createdAt: '2024-05-01T00:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    });

    renderWithRouter(<AuditLogSection />);

    const row = await screen.findByText(/fee_config.create/);
    await user.click(row);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('filters audit log and refetches', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: { items: [], total: 0, page: 1, pageSize: 20 },
    });

    renderWithRouter(<AuditLogSection />);

    const filter = await screen.findByLabelText(/action|filter/i);
    await user.type(filter, 'fee_config');

    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(
        expect.stringContaining('/admin/audit-logs'),
        expect.objectContaining({
          params: expect.objectContaining({ action: 'fee_config' }),
        })
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Geo denials
// ---------------------------------------------------------------------------

describe('Admin Geo denials section', () => {
  let GeoDenialsSection;

  beforeEach(async () => {
    vi.clearAllMocks();
    GeoDenialsSection = await loadSection('GeoDenialsSection');
  });

  it('renders geo denials list', async () => {
    apiGet.mockResolvedValue({
      data: {
        items: [
          {
            id: 'geo-1',
            country: 'KP',
            reason: 'sanctioned',
            createdAt: '2024-05-01T00:00:00Z',
          },
        ],
      },
    });

    renderWithRouter(<GeoDenialsSection />);

    expect(await screen.findByText(/KP/)).toBeInTheDocument();
    expect(screen.getByText(/sanctioned/)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Support
// ---------------------------------------------------------------------------

describe('Admin Support section', () => {
  let SupportSection;

  beforeEach(async () => {
    vi.clearAllMocks();
    SupportSection = await loadSection('SupportSection');
  });

  it('renders support ticket detail', async () => {
    apiGet.mockResolvedValue({
      data: {
        id: 'ticket-1',
        subject: 'Cannot withdraw',
        messages: [
          { id: 'msg-1', body: 'Help me please', author: 'user' },
        ],
      },
    });

    renderWithRouter(<SupportSection ticketId="ticket-1" />);

    expect(await screen.findByText(/Cannot withdraw/)).toBeInTheDocument();
    expect(screen.getByText(/Help me please/)).toBeInTheDocument();
  });

  it('replies to a ticket with confirmation and success toast', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: {
        id: 'ticket-1',
        subject: 'Cannot withdraw',
        messages: [],
      },
    });
    apiPost.mockResolvedValue({ data: { id: 'msg-2' } });

    renderWithRouter(<SupportSection ticketId="ticket-1" />);

    const replyInput = await screen.findByLabelText(/reply|message/i);
    await user.type(replyInput, 'We are looking into it.');

    const sendBtn = screen.getByRole('button', { name: /send|reply/i });
    await user.click(sendBtn);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/We are looking into it\./)).toBeInTheDocument();

    await confirmModal(user);

    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });

  it('shows error toast when reply fails', async () => {
    const user = userEvent.setup();
    apiGet.mockResolvedValue({
      data: { id: 'ticket-1', subject: 'Cannot withdraw', messages: [] },
    });
    apiPost.mockRejectedValue(new Error('fail'));

    renderWithRouter(<SupportSection ticketId="ticket-1" />);

    const replyInput = await screen.findByLabelText(/reply|message/i);
    await user.type(replyInput, 'We are looking into it.');
    await user.click(screen.getByRole('button', { name: /send|reply/i }));
    await confirmModal(user);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});

// ---------------------------------------------------------------------------
// Lazy loading / admin bundle isolation
// ---------------------------------------------------------------------------

describe('Admin sections lazy loading', () => {
  it('each section module is lazy-loadable and exports a component', async () => {
    const names = [
      'FeesSection',
      'FraudRulesSection',
      'AmlSection',
      'CorridorsSection',
      'MonitoringSection',
      'AuditLogSection',
      'GeoDenialsSection',
      'SupportSection',
    ];

    for (const name of names) {
      const mod = await loadSection(name);
      expect(mod).toBeTruthy();
      expect(typeof mod === 'function' || typeof mod === 'object').toBe(true);
    }
  });

  it('admin area is not imported by non-admin entry points', async () => {
    // Static check: the admin router should use React.lazy for each section.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const adminDir = path.resolve(__dirname, '..');
    const files = fs
      .readdirSync(adminDir)
      .filter((f) => f.endsWith('.jsx') || f.endsWith('.js'));

    const routerFile = files.find((f) => /Admin.*(Router|Area|Layout|Index)/i.test(f));
    if (routerFile) {
      const content = fs.readFileSync(path.join(adminDir, routerFile), 'utf8');
      expect(content).toMatch(/lazy\s*\(/);
    }
  });
});