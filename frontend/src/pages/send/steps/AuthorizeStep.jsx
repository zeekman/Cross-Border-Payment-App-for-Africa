import React from 'react';
import { CONNECTION_STATE } from '../../../hooks/usePaymentStream';
import { hasWebUSB } from '../../../utils/send/constants';

/** Step 4: payment-status stream indicators, PIN authorization, optional Ledger signing. */
export default function AuthorizeStep({
  form,
  isCrossAsset,
  connectionState,
  loading,
  onAuthorizePin,
  onSignWithLedger,
  onBack,
}) {
  return (
    <div className="space-y-4">
      {/* Reconnecting indicator: shown when the payment status stream drops */}
      {connectionState === CONNECTION_STATE.RECONNECTING && (
        <div
          role="status"
          aria-live="polite"
          data-testid="send-stream-reconnecting"
          className="flex items-center gap-2 bg-yellow-500/10 border border-yellow-500/40 rounded-xl px-4 py-2.5 text-yellow-400 text-xs"
        >
          <span
            className="w-2 h-2 rounded-full bg-yellow-400 animate-pulse shrink-0"
            aria-hidden="true"
          />
          Reconnecting to payment status stream…
        </div>
      )}
      {connectionState === CONNECTION_STATE.DISCONNECTED && (
        <div
          role="status"
          aria-live="polite"
          data-testid="send-stream-disconnected"
          className="flex items-center gap-2 bg-red-500/10 border border-red-500/40 rounded-xl px-4 py-2.5 text-red-400 text-xs"
        >
          <span
            className="w-2 h-2 rounded-full bg-red-400 shrink-0"
            aria-hidden="true"
          />
          Payment status stream disconnected — status may be delayed
        </div>
      )}
      <div data-testid="send-authorize-summary" className="bg-gray-900 border border-gray-800 rounded-xl p-5 space-y-1">
        <p className="text-white font-semibold">Authorize Payment</p>
        <p className="text-gray-400 text-sm">
          Sending <span className="text-white font-medium">{form.amount} {form.asset}</span> to{' '}
          <span className="font-mono text-xs text-gray-300">
            {form.recipient_address.slice(0, 8)}…{form.recipient_address.slice(-8)}
          </span>
        </p>
      </div>

      <button
        type="button"
        data-testid="send-authorize-pin-button"
        onClick={onAuthorizePin}
        disabled={loading}
        className="w-full bg-primary-500 hover:bg-primary-600 disabled:opacity-50 text-white font-semibold py-3.5 rounded-xl flex items-center justify-center gap-2 transition-colors"
      >
        {loading ? (
          <div className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin" role="status" aria-label="Loading" />
        ) : (
          '🔑 Authorize with PIN'
        )}
      </button>

      {!isCrossAsset && hasWebUSB() && (
        <button
          type="button"
          data-testid="send-ledger-sign-button"
          onClick={onSignWithLedger}
          disabled={loading}
          className="w-full bg-gray-800 hover:bg-gray-700 border border-gray-600 text-white font-semibold py-3.5 rounded-xl flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
        >
          🔐 Sign with Ledger
        </button>
      )}

      <button
        type="button"
        data-testid="send-authorize-back-button"
        onClick={onBack}
        className="w-full text-gray-400 hover:text-white text-sm py-2 transition-colors"
      >
        ← Back to Review
      </button>
    </div>
  );
}
