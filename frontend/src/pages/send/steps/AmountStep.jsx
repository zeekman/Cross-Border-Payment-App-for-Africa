import React from 'react';
import { ChevronDown, ArrowRightLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import LimitNotice from '../../../components/LimitNotice';
import { CURRENCIES } from '../../../utils/currency';
import { SLIPPAGE_OPTIONS } from '../../../utils/send/constants';

/** Step 2: amount and source asset, cross-asset destination and path quote, fee priority, memo, private note. */
export default function AmountStep({
  form,
  setForm,
  requestId,
  limits,
  overLimit,
  estimatedValue,
  usingApproximateRates,
  isCrossAsset,
  sendMode,
  setSendMode,
  pathResult,
  setPathResult,
  pathLoading,
  destMin,
  availableXlm,
  belowMinBalance,
  feeStats,
  memoRequired,
  memoError,
  setMemoError,
  memoRef,
  memoMaxLen,
  memoTrimmed,
  step2Disabled,
  stepLoading,
  submitButtonRef,
  onBack,
}) {
  const { t } = useTranslation();

  return (
    <>
      {/* Amount + Source Asset */}
      <div>
        <label className="text-sm text-gray-400 mb-1 block">
          {isCrossAsset && sendMode === 'receive'
            ? `Recipient receives (${form.destination_asset || form.asset})`
            : t('send.amount')}
        </label>
        <div className="flex gap-2">
          <input
            type="number"
            required
            min="0.0000001"
            step="any"
            data-testid="send-amount-input"
            placeholder="0.00"
            readOnly={!!requestId}
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
            className="flex-1 bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-white placeholder-gray-500 focus:outline-none focus:border-primary-500 transition-colors"
          />
          <div className="relative">
            <select
              value={form.asset}
              disabled={!!requestId}
              data-testid="send-asset-select"
              onChange={(e) => setForm({ ...form, asset: e.target.value })}
              className="appearance-none bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-white focus:outline-none focus:border-primary-500 pr-8 transition-colors"
            >
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>{c.flag} {c.code}</option>
              ))}
            </select>
            <ChevronDown size={14} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          </div>
        </div>
        <LimitNotice limits={limits} overLimit={overLimit} />
        {estimatedValue && (
          <div className="mt-1 space-y-1">
            <p className="text-xs text-gray-500">{estimatedValue}</p>
            {usingApproximateRates && (
              <p className="text-xs text-amber-500/90">{t('common.rates_unavailable', 'Rates unavailable')}</p>
            )}
          </div>
        )}
        {availableXlm !== null && form.asset === 'XLM' && (
          <p className="text-xs text-gray-500 mt-1">
            Available to send: {availableXlm.toLocaleString()} XLM
          </p>
        )}
        {belowMinBalance && (
          <div data-testid="send-below-min-balance-error" className="mt-2 bg-red-500/10 border border-red-500/40 rounded-xl px-4 py-3 text-red-400 text-sm">
            ⚠️ This amount exceeds your available balance ({availableXlm.toLocaleString()} XLM).
            Sending it would drop your account below the Stellar minimum reserve.
          </div>
        )}
      </div>

      {/* Destination Asset (cross-asset toggle) */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-sm text-gray-400 flex items-center gap-1">
            <ArrowRightLeft size={13} /> Recipient receives (optional)
          </label>
          <div className="flex items-center gap-2">
            {form.destination_asset && (
              <div className="flex items-center gap-1 bg-gray-800 rounded-lg p-0.5">
                <button
                  type="button"
                  data-testid="send-mode-strict-send"
                  onClick={() => { setSendMode('send'); setPathResult(null); }}
                  className={`text-xs px-2 py-1 rounded-md transition-colors ${sendMode === 'send' ? 'bg-primary-500 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  I send exact
                </button>
                <button
                  type="button"
                  data-testid="send-mode-strict-receive"
                  onClick={() => { setSendMode('receive'); setPathResult(null); }}
                  className={`text-xs px-2 py-1 rounded-md transition-colors ${sendMode === 'receive' ? 'bg-primary-500 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  They receive exact
                </button>
              </div>
            )}
            {form.destination_asset && (
              <button
                type="button"
                data-testid="send-clear-destination-asset"
                onClick={() => { setForm({ ...form, destination_asset: '' }); setPathResult(null); setSendMode('send'); }}
                className="text-xs text-gray-500 hover:text-white transition-colors"
              >
                Clear
              </button>
            )}
          </div>
        </div>
        <div className="relative">
          <select
            value={form.destination_asset}
            data-testid="send-destination-asset-select"
            onChange={(e) => setForm({ ...form, destination_asset: e.target.value })}
            className="appearance-none w-full bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-white focus:outline-none focus:border-primary-500 pr-8 transition-colors"
          >
            <option value="">Same as sent ({form.asset})</option>
            {CURRENCIES.filter((c) => c.code !== form.asset).map((c) => (
              <option key={c.code} value={c.code}>{c.flag} {c.code}</option>
            ))}
          </select>
          <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
        </div>
        {isCrossAsset && (
          <div data-testid="send-path-result" className="mt-2 px-3 py-2 bg-gray-800 border border-gray-700 rounded-xl text-sm">
            {pathLoading && <p data-testid="send-path-loading" className="text-gray-400 animate-pulse">Finding best rate...</p>}
            {!pathLoading && pathResult && sendMode === 'send' && (
              <div className="space-y-1">
                <p data-testid="send-path-destination-amount" className="text-green-400">
                  Recipient receives ≈{' '}
                  <span className="font-semibold">{pathResult.destinationAmount} {form.destination_asset}</span>
                </p>
                {(() => {
                  const srcAmt = parseFloat(form.amount);
                  const dstAmt = parseFloat(pathResult.destinationAmount);
                  if (!srcAmt || !dstAmt) return null;
                  return (
                    <>
                      <p className="text-xs text-gray-400">Rate: 1 {form.asset} ≈ {(dstAmt / srcAmt).toPrecision(6)} {form.destination_asset}</p>
                      {form.slippage > 1 && <p className="text-xs text-yellow-400">⚠️ High price impact ({form.slippage}%). Consider splitting.</p>}
                    </>
                  );
                })()}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs text-gray-500">Slippage tolerance:</span>
                  {SLIPPAGE_OPTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      data-testid={`send-slippage-${s}`}
                      onClick={() => { localStorage.setItem('afripay_slippage', s); setForm({ ...form, slippage: s }); }}
                      className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${form.slippage === s ? 'border-primary-500 text-primary-400' : 'border-gray-600 text-gray-400 hover:border-gray-400'}`}
                    >{s}%</button>
                  ))}
                </div>
                <p data-testid="send-path-min-received" className="text-xs text-gray-500">Min received: {destMin} {form.destination_asset}</p>
              </div>
            )}
            {!pathLoading && pathResult && sendMode === 'receive' && (
              <div className="space-y-1">
                <p data-testid="send-path-receive-exact" className="text-green-400">Recipient receives exactly <span className="font-semibold">{form.amount} {form.destination_asset}</span></p>
                <p data-testid="send-path-source-amount" className="text-yellow-300 text-xs">You pay approximately <span className="font-semibold">{pathResult.sourceAmount} {form.asset}</span></p>
                {(() => {
                  const srcAmt = parseFloat(pathResult.sourceAmount);
                  const dstAmt = parseFloat(form.amount);
                  if (!srcAmt || !dstAmt) return null;
                  return (
                    <>
                      <p className="text-xs text-gray-400">Rate: 1 {form.asset} ≈ {(dstAmt / srcAmt).toPrecision(6)} {form.destination_asset}</p>
                      {form.slippage > 1 && <p className="text-xs text-yellow-400">⚠️ High price impact ({form.slippage}%). Consider splitting.</p>}
                    </>
                  );
                })()}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs text-gray-500">Max slippage:</span>
                  {SLIPPAGE_OPTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      data-testid={`send-slippage-${s}`}
                      onClick={() => { localStorage.setItem('afripay_slippage', s); setForm({ ...form, slippage: s }); }}
                      className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${form.slippage === s ? 'border-primary-500 text-primary-400' : 'border-gray-600 text-gray-400 hover:border-gray-400'}`}
                    >{s}%</button>
                  ))}
                </div>
                <p data-testid="send-path-max-pay" className="text-xs text-gray-500">Max you pay: {(parseFloat(pathResult.sourceAmount) * (1 + form.slippage / 100)).toFixed(7)} {form.asset}</p>
              </div>
            )}
            {!pathLoading && !pathResult && form.amount && form.recipient_address && (
              <p data-testid="send-path-not-found" className="text-yellow-500 text-xs">No conversion path found for these assets</p>
            )}
          </div>
        )}
      </div>

      {/* Fee Priority */}
      <div>
        <label className="text-sm text-gray-400 mb-1 block">Network fee priority</label>
        <div className="flex gap-2">
          {[
            { key: 'economy', label: 'Economy', desc: 'Slower' },
            { key: 'standard', label: 'Standard', desc: 'Normal' },
            { key: 'priority', label: 'Priority', desc: 'Faster' },
          ].map(({ key, label, desc }) => (
            <button
              key={key}
              type="button"
              data-testid={`send-fee-priority-${key}`}
              onClick={() => setForm({ ...form, fee_priority: key })}
              className={`flex-1 rounded-xl border py-2 px-2 text-center transition-colors ${
                form.fee_priority === key
                  ? 'border-primary-500 bg-primary-500/10 text-primary-400'
                  : 'border-gray-700 bg-gray-800 text-gray-400 hover:border-gray-500'
              }`}
            >
              <p className="text-xs font-semibold">{label}</p>
              <p className="text-xs text-gray-500">{desc}</p>
              {feeStats?.priorities && (
                <p className="text-xs text-gray-500 mt-0.5">{(feeStats.priorities[key] / 1e7).toFixed(5)} XLM</p>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Memo */}
      <div>
        <label className="text-sm text-gray-400 mb-1 block">{t('send.memo')}</label>
        <input
          ref={memoRef}
          readOnly={!!requestId}
          type="text"
          data-testid="send-memo-input"
          maxLength={memoMaxLen}
          placeholder={t('send.memo_placeholder')}
          value={form.memo}
          onChange={(e) => { setForm({ ...form, memo: e.target.value }); setMemoError(false); }}
          className={`w-full bg-gray-800 rounded-xl px-4 py-3 text-white placeholder-gray-500 focus:outline-none transition-colors font-mono text-sm border ${
            memoError ? 'border-red-500 focus:border-red-400' : 'border-gray-700 focus:border-primary-500'
          }`}
        />
        {memoError && (
          <p data-testid="send-memo-error" className="mt-1 text-xs text-red-400">A memo is required for this recipient. Please add one before sending.</p>
        )}
        {memoRequired && !form.memo.trim() && !memoError && (
          <p data-testid="send-memo-required-hint" className="mt-1 text-xs text-yellow-400">⚠️ This address requires a memo.</p>
        )}
        {memoTrimmed ? (
          <div className="mt-2">
            <label className="text-sm text-gray-400 mb-1 block" htmlFor="memo-type">{t('send.memo_type_label')}</label>
            <select
              id="memo-type"
              data-testid="send-memo-type-select"
              value={form.memo_type}
              onChange={(e) => setForm({ ...form, memo_type: e.target.value })}
              className="w-full bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-white focus:outline-none focus:border-primary-500 transition-colors"
            >
              <option value="text">{t('send.memo_type_text')}</option>
              <option value="id">{t('send.memo_type_id')}</option>
              <option value="hash">{t('send.memo_type_hash')}</option>
              <option value="return">{t('send.memo_type_return')}</option>
            </select>
            <p className="text-xs text-gray-500 mt-1">{t(`send.memo_hint_${form.memo_type}`)}</p>
          </div>
        ) : null}
      </div>

      {/* Private Note */}
      <div>
        <label className="text-sm text-gray-400 mb-1 block">
          Private note <span className="text-gray-600">(only visible to you)</span>
        </label>
        <input
          type="text"
          maxLength={500}
          data-testid="send-private-note-input"
          placeholder="Invoice #, project code, personal reminder…"
          value={form.private_note}
          onChange={(e) => setForm({ ...form, private_note: e.target.value })}
          className="w-full bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-white placeholder-gray-500 focus:outline-none focus:border-primary-500 transition-colors"
        />
      </div>

      <div className="flex gap-3">
        <button
          type="button"
          data-testid="send-amount-back-button"
          onClick={onBack}
          className="flex-1 border border-gray-700 text-gray-300 hover:text-white hover:border-gray-500 font-semibold py-3.5 rounded-xl transition-colors"
        >
          ← Back
        </button>
        <button
          ref={submitButtonRef}
          type="submit"
          data-testid="send-next-review-button"
          disabled={step2Disabled}
          className="flex-1 bg-primary-500 hover:bg-primary-600 disabled:opacity-50 text-white font-semibold py-3.5 rounded-xl flex items-center justify-center gap-2 transition-colors"
        >
          {stepLoading ? (
            <div className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin" role="status" aria-label="Loading" />
          ) : (
            'Next: Review →'
          )}
        </button>
      </div>
    </>
  );
}
