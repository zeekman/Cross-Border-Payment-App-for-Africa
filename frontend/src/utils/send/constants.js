import { validateStellarAddress } from '../validation';

export const SLIPPAGE_OPTIONS = [0.5, 1, 2];
export const DEFAULT_SLIPPAGE = 1;

// Issue #998: quote freshness window. If the user pauses on the Review/Confirm
// steps longer than this, the quote (path rate / network fee) is re-fetched
// automatically so they never confirm a stale rate.
export const QUOTE_FRESHNESS_MS = 30000;

export const WIZARD_STEPS = ['Recipient', 'Amount', 'Review', 'Confirm'];

export const getSavedSlippage = () => {
  const v = parseFloat(localStorage.getItem('afripay_slippage'));
  return SLIPPAGE_OPTIONS.includes(v) ? v : DEFAULT_SLIPPAGE;
};

export const hasWebUSB = () => typeof navigator !== 'undefined' && 'usb' in navigator;

/** True for a checksum-valid Ed25519 key or a well-formed federation address. */
export const isValidStellarAddress = (addr) => validateStellarAddress(addr) === null;
