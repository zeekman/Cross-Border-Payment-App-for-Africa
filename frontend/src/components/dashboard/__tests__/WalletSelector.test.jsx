import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import WalletSelector from '../WalletSelector';
import { baseProps } from '../testProps';

jest.mock('../../../utils/api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));

test('WalletSelector renders without crashing', () => {
  const { container } = render(
    <MemoryRouter>
      <WalletSelector {...baseProps} />
    </MemoryRouter>
  );
  expect(container).toBeTruthy();
});

test('WalletSelector shows the max-wallets message when wallets.length >= MAX_WALLETS', () => {
  const maxWallets = baseProps.MAX_WALLETS ?? 10;
  const wallets = Array.from({ length: maxWallets }, (_, i) => ({
    id: i + 1,
    name: `Wallet ${i + 1}`,
    address: `addr-${i + 1}`,
    balance: 0,
  }));

  render(
    <MemoryRouter>
      <WalletSelector {...baseProps} wallets={wallets} MAX_WALLETS={maxWallets} />
    </MemoryRouter>
  );

  expect(screen.getByText(new RegExp(`Maximum ${maxWallets} wallets reached`, 'i'))).toBeInTheDocument();
});

test('WalletSelector does not show the max-wallets message below the limit', () => {
  const maxWallets = baseProps.MAX_WALLETS ?? 10;
  const wallets = Array.from({ length: Math.max(maxWallets - 1, 0) }, (_, i) => ({
    id: i + 1,
    name: `Wallet ${i + 1}`,
    address: `addr-${i + 1}`,
    balance: 0,
  }));

  render(
    <MemoryRouter>
      <WalletSelector {...baseProps} wallets={wallets} MAX_WALLETS={maxWallets} />
    </MemoryRouter>
  );

  expect(screen.queryByText(new RegExp(`Maximum ${maxWallets} wallets reached`, 'i'))).not.toBeInTheDocument();
});