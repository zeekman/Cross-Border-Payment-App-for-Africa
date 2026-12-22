/**
 * agentApi.js
 *
 * Thin client for the agent portal endpoints (`/agent/*`, backend Issue 57).
 * Every state-changing call carries an Idempotency-Key and a step-up token
 * (the agent's PIN, verified server-side). Step-up tokens are single-use, so
 * each submission needs its own PIN confirmation.
 */

import api from './api';
import { postWithIdempotency } from './idempotency';

/** Receipts larger than this are refused client-side (offline queue storage too). */
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;

export const PAYOUT_METHODS = ['cash', 'mobile_money', 'bank'];

/** Amount as a decimal string with at most 7 decimal places (stroop precision). */
const AMOUNT_RE = /^\d+(\.\d{1,7})?$/;

export function isValidPartialAmount(value, remaining) {
  const v = String(value ?? '').trim();
  if (!AMOUNT_RE.test(v)) return false;
  const n = Number(v);
  return n > 0 && n <= Number(remaining);
}

export function fetchAgentEscrows() {
  return api.get('/agent/escrows');
}

export function fetchAgentEscrow(id) {
  return api.get(`/agent/escrows/${encodeURIComponent(id)}`);
}

export function fetchAgentEarnings() {
  return api.get('/agent/earnings');
}

/**
 * Submit a payout confirmation. Sent as multipart so an optional receipt photo
 * can travel with the method and reference number.
 */
export function submitPayoutConfirmation(
  escrowId,
  { method, reference, receipt },
  { stepUpToken, idempotencyKey },
) {
  const body = new FormData();
  body.append('method', method);
  body.append('reference', reference);
  if (receipt) body.append('receipt', receipt, receipt.name || 'receipt');
  return postWithIdempotency(
    `/agent/escrows/${encodeURIComponent(escrowId)}/confirm-payout`,
    body,
    idempotencyKey,
    { headers: { 'X-Step-Up-Token': stepUpToken } },
  );
}

export function submitPartialPayout(escrowId, amount, { stepUpToken, idempotencyKey }) {
  return postWithIdempotency(
    `/agent/escrows/${encodeURIComponent(escrowId)}/partial-payout`,
    { amount },
    idempotencyKey,
    { headers: { 'X-Step-Up-Token': stepUpToken } },
  );
}

/** Format a money value in its local currency, falling back to plain digits. */
export function formatLocalAmount(value, currency) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'NGN' }).format(n);
  } catch {
    return `${n.toLocaleString()} ${currency || ''}`.trim();
  }
}
