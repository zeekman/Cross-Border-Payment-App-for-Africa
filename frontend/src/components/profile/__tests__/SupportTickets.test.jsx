import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import api from '../../../utils/api';
import SupportTickets from '../SupportTickets';

jest.mock('../../../utils/api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(() => Promise.resolve({ data: {} })),
    post: jest.fn(() => Promise.resolve({ data: {} })),
    delete: jest.fn(() => Promise.resolve({ data: {} })),
  },
}));
jest.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { wallet_address: 'GABC', totp_enabled: false }, updateUser: jest.fn(), logout: jest.fn() }),
}));
jest.mock('../../../context/ConfirmContext', () => ({ useConfirm: () => jest.fn(() => Promise.resolve(true)) }));
jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));

const mockLogout = jest.fn();
jest.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { wallet_address: 'GABC', totp_enabled: false },
    updateUser: jest.fn(),
    logout: mockLogout,
  }),
}));

const renderComponent = () =>
  render(
    <MemoryRouter>
      <SupportTickets />
    </MemoryRouter>
  );

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockResolvedValue({ data: {} });
  api.post.mockResolvedValue({ data: {} });
  api.delete.mockResolvedValue({ data: {} });
});

test('SupportTickets renders its section', async () => {
  const { container } = renderComponent();
  await waitFor(() => expect(container.firstChild).not.toBeNull());
});

test('renders the ticket list on success', async () => {
  api.get.mockResolvedValue({
    data: {
      tickets: [
        { id: 1, subject: 'Cannot withdraw', status: 'open', created_at: '2024-01-01T00:00:00Z' },
        { id: 2, subject: 'Login issue', status: 'closed', created_at: '2024-01-02T00:00:00Z' },
      ],
    },
  });

  renderComponent();

  await waitFor(() => expect(screen.getByText('Cannot withdraw')).toBeInTheDocument());
  expect(screen.getByText('Login issue')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
});

test('renders an empty state when there are no tickets', async () => {
  api.get.mockResolvedValue({ data: { tickets: [] } });

  renderComponent();

  await waitFor(() => expect(api.get).toHaveBeenCalledWith('/support/tickets'));
  await waitFor(() => expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument());
  expect(screen.queryByText('Cannot withdraw')).not.toBeInTheDocument();
});

test('shows an inline error with a Retry button on network error and retries', async () => {
  api.get.mockRejectedValueOnce(new Error('Network Error'));

  renderComponent();

  await waitFor(() => expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument());

  api.get.mockResolvedValueOnce({
    data: { tickets: [{ id: 3, subject: 'Retried ticket', status: 'open', created_at: '2024-01-03T00:00:00Z' }] },
  });

  fireEvent.click(screen.getByRole('button', { name: /retry/i }));

  await waitFor(() => expect(screen.getByText('Retried ticket')).toBeInTheDocument());
  expect(api.get).toHaveBeenCalledTimes(2);
});

test('triggers the global auth handler on a 401 response', async () => {
  const unauthorized = new Error('Unauthorized');
  unauthorized.response = { status: 401, data: { error: 'Unauthorized' } };
  api.get.mockRejectedValueOnce(unauthorized);

  renderComponent();

  await waitFor(() => expect(api.get).toHaveBeenCalledWith('/support/tickets'));
  await waitFor(() => expect(mockLogout).toHaveBeenCalled());
});