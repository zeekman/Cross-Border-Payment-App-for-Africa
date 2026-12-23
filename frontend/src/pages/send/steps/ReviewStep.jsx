import React from 'react';
import { Code, Send } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { parseMuxedAddress } from '../../../utils/validation';

/** Step 3: review summary (recipient, amount, fee, path quote, memo, contract simulation) before confirming. */
export default function ReviewStep({
  form,
  feeXLM,
  isCrossAsset,
  sendMode,
  pathResult,
  destMin,
  selectedWallet,
  contractSimLoading,
  contractSimData,
  onViewXdr,
  onBack,
}) {
  const { t } = useTranslation();
  const muxed = parseMuxedAddress(form.recipient_address);

  return (
    <>
      <div data-testid="send-review-summary" className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-2">
        <p className="text-white font-semibold text-sm">{t('send.confirm_title')}</p>
        <div className="text-sm text-gray-300 space-y-1">
          <p>
            {t('send.confirm_to')}{' '}
            <span
              className="font-mono text-xs cursor-help border-b border-dotted border-gray-500"
              title={form.recipient_address}
              aria-label={`Full address: ${form.recipient_address}`}
            >
              {form.recipient_address.slice(0, 10)}…{form.recipient_address.slice(-10)}
            </span>{' '}
            <a
              href={`https://stellar.expert/explorer/${process.env.REACT_APP_STELLAR_NETWORK === 'mainnet' ? 'public' : 'testnet'}/account/${muxed?.baseAccount || form.recipient_address}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary-400 hover:text-primary-300 text-xs underline"
              aria-label="Verify address on Stellar Expert Explorer"
            >
              Verify address ↗
            </a>
          </p>
          {muxed && (
            <p data-testid="muxed-details">
              Exchange account <span className="font-mono text-xs break-all">{muxed.baseAccount}</span>, sub-account{' '}
              <span className="font-mono">{muxed.id}</span>
            </p>
          )}
          <p>
            {t('send.confirm_amount')}{' '}
            <span data-testid="send-review-amount" className="text-white font-semibold">{form.amount} {form.asset}</span>
          </p>
          {feeXLM && (
            <>
              {form.asset !== 'XLM' ? (
                <p>
                  <span className="font-semibold">Network fee:</span>{' '}
                  <span className="text-white">{feeXLM} XLM</span>{' '}
                  <span className="text-gray-400 text-xs">(paid separately from your XLM balance)</span>
                </p>
              ) : (
                <p>{t('send.confirm_fee', 'Network fee:')} <span className="text-white">{feeXLM} XLM</span></p>
              )}
              {form.recipient_address.startsWith('C') && (
                <div className="mt-3 p-3 bg-gray-800 rounded-lg text-sm border border-gray-700">
                  <p className="text-gray-400 font-semibold mb-1">Contract Simulation</p>
                  {contractSimLoading ? (
                    <p className="text-gray-500 animate-pulse">Simulating...</p>
                  ) : contractSimData?.error ? (
                    <p className="text-red-400 font-mono text-xs">{contractSimData.error}</p>
                  ) : contractSimData ? (
                    <div className="font-mono text-xs text-gray-300">
                      <p>Fee: {contractSimData.fee || 'N/A'}</p>
                      <p>Results: {contractSimData.results?.length ? 'Yes' : 'No'}</p>
                    </div>
                  ) : null}
                </div>
              )}
              {form.asset === 'XLM' && (
                <p className="text-yellow-300 font-semibold">
                  {t('send.confirm_total', 'Total:')}{' '}
                  {(parseFloat(form.amount) + parseFloat(feeXLM)).toFixed(7)} XLM
                </p>
              )}
            </>
          )}
          {isCrossAsset && pathResult && sendMode === 'send' && (
            <p>
              Recipient receives ≈{' '}
              <span className="text-white font-semibold">{pathResult.destinationAmount} {form.destination_asset}</span>{' '}
              (min {destMin})
            </p>
          )}
          {isCrossAsset && pathResult && sendMode === 'receive' && (
            <>
              <p>Recipient receives exactly <span className="text-white font-semibold">{form.amount} {form.destination_asset}</span></p>
              <p>You pay approximately <span className="text-white font-semibold">{pathResult.sourceAmount} {form.asset}</span></p>
            </>
          )}
          {form.memo.trim() && (
            <>
              <p>{t('send.confirm_memo')} {form.memo.trim()}</p>
              <p className="text-gray-400 text-xs">{t('send.confirm_memo_type')} {t(`send.memo_type_${form.memo_type}`)}</p>
            </>
          )}
          {selectedWallet && (
            <p className="text-gray-400 text-xs">From: {selectedWallet.label}</p>
          )}
        </div>
        <button
          type="button"
          data-testid="send-view-xdr-button"
          onClick={onViewXdr}
          className="w-full mt-2 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg text-sm flex items-center justify-center gap-2 transition-colors"
        >
          <Code size={16} /> View Raw Transaction (XDR)
        </button>
      </div>

      <div className="flex gap-3">
        <button
          type="button"
          data-testid="send-review-back-button"
          onClick={onBack}
          className="flex-1 border border-gray-700 text-gray-300 hover:text-white hover:border-gray-500 font-semibold py-3.5 rounded-xl transition-colors"
        >
          ← Back
        </button>
        <button
          type="submit"
          data-testid="send-confirm-button"
          className="flex-1 bg-yellow-500 hover:bg-yellow-600 text-black font-semibold py-3.5 rounded-xl flex items-center justify-center gap-2 transition-colors"
        >
          <Send size={18} /> Confirm
        </button>
      </div>
    </>
  );
}
