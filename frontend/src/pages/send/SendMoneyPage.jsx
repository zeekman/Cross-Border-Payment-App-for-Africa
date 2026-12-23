import React, { useState, useEffect, useCallback, useReducer, useRef, lazy, Suspense } from 'react';
import { useNavigate, useSearchParams, useBeforeUnload } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import RequesterCard from '../../components/RequesterCard';
import api from '../../utils/api';
import { useWallet } from '../../context/WalletContext';
import { useConfirm } from '../../context/ConfirmContext';
import { parseMuxedAddress } from '../../utils/validation';
import { formatAmount } from '../../utils/currency';
import { useLimits } from '../../hooks/useLimits';
import { useExchangeRates } from '../../hooks/useExchangeRates';
import { useMemoValidation } from '../../hooks/useMemoValidation';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import PINVerificationModal from '../../components/PINVerificationModal';
import XDRInspectorModal from '../../components/XDRInspectorModal';
import PushNotificationPrompt from '../../components/PushNotificationPrompt';
import { usePushNotifications } from '../../hooks/usePushNotifications';
import { usePaymentStream } from '../../hooks/usePaymentStream';
import { stepReducer } from '../../utils/send/stepReducer';
import { getSavedSlippage, isValidStellarAddress } from '../../utils/send/constants';
import { usePathQuote } from './hooks/usePathQuote';
import { useContactPicker } from './hooks/useContactPicker';
import { useSendSubmission } from './hooks/useSendSubmission';
import StepIndicator from './StepIndicator';
import SaveContactPrompt from './SaveContactPrompt';
import RecipientStep from './steps/RecipientStep';
import AmountStep from './steps/AmountStep';
import ReviewStep from './steps/ReviewStep';
import AuthorizeStep from './steps/AuthorizeStep';

// Lazy-loaded so react-qr-reader and @ledgerhq/* stay out of the main bundle.
const QRScanner = lazy(() => import('../../components/QRScanner'));
const LedgerSignModal = lazy(() => import('../../components/LedgerSignModal'));

export default function SendMoneyPage() {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const [searchParams] = useSearchParams();
  const submitButtonRef = useRef(null);
  const memoRef = useRef(null);
  const [form, setForm] = useState({
    recipient_address: searchParams.get('to') || '',
    amount: searchParams.get('amount') || '',
    asset: searchParams.get('asset') || 'XLM',
    memo: searchParams.get('memo') || '',
    destination_asset: '',
    slippage: getSavedSlippage(),
    memo_type: 'text',
    fee_priority: 'standard',
  });
  const [feeStats, setFeeStats] = useState(null);
  const [selectedContactName, setSelectedContactName] = useState('');
  const [showSaveContactPrompt, setShowSaveContactPrompt] = useState(null); // address string or null
  const [showScanner, setShowScanner] = useState(false);
  const [showPINVerification, setShowPINVerification] = useState(false);
  const [showXDRInspector, setShowXDRInspector] = useState(false);
  const [transactionXDR] = useState(null);
  const [stepLoading, setStepLoading] = useState(false);
  const [{ step }, dispatchStep] = useReducer(stepReducer, { step: 1 });
  const [feeXLM, setFeeXLM] = useState(null);
  // Issue #641: pre-submission fee estimation preview
  const [, setFeeEstimate] = useState(null);
  const [, setFeeEstimateLoading] = useState(false);
  const [, setFeeEstimateError] = useState(false);
  const [contractSimData, setContractSimData] = useState(null);
  const [contractSimLoading, setContractSimLoading] = useState(false);
  const [requestId] = useState(searchParams.get('request'));
  const [requestError, setRequestError] = useState(null);
  const [requestExpiry, setRequestExpiry] = useState(null);
  const [requestInfo, setRequestInfo] = useState(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [showPushPrompt, setShowPushPrompt] = useState(false);
  const { shouldShowPrompt } = usePushNotifications();

  // Pre-fill form from payment request when only requestId is in the URL
  useEffect(() => {
    if (!requestId) return;
    api
      .get(`/payment-requests/${requestId}`)
      .then((r) => {
        const { requester_wallet, amount, asset, memo, expires_at, claimed } = r.data;
        if (claimed) {
          setRequestError(t('send.request_claimed', 'This payment request has already been paid.'));
          return;
        }
        if (r.data.status === 'cancelled') {
          setRequestError(t('paymentRequest.cancelled'));
          return;
        }
        if (expires_at && new Date(expires_at) <= new Date()) {
          setRequestError(t('send.request_expired', 'This payment request has expired.'));
          return;
        }
        setRequestExpiry(expires_at || null);
        setRequestInfo({ requester: r.data.requester, wallet: requester_wallet });
        setForm((f) => ({
          ...f,
          recipient_address: requester_wallet || f.recipient_address,
          amount: amount ? String(amount) : f.amount,
          asset: asset || f.asset,
          memo: memo || f.memo,
        }));
      })
      .catch((err) => {
        const status = err.response?.status;
        setRequestError(
          status === 410 && /cancel/i.test(err.response?.data?.error || '')
            ? t('paymentRequest.cancelled')
            : status === 410
            ? t('send.request_expired', 'This payment request has expired.')
            : status === 404
              ? t('send.request_not_found', 'Payment request not found.')
              : t('send.request_load_failed', 'Could not load this payment request.'),
        );
      });
  }, [requestId]); // eslint-disable-line react-hooks/exhaustive-deps -- prefill once per request id; must not overwrite later user edits
  const { convertFromXLM, usingApproximateRates } = useExchangeRates();
  const limits = useLimits();
  const [memoRequiredFlag, setMemoRequired] = useState(false);
  const [memoError, setMemoError] = useState(false);
  useMemoValidation();
  const muxed = parseMuxedAddress(form.recipient_address);
  // A muxed address already identifies the sub-account, so no memo is needed.
  const memoRequired = memoRequiredFlag && !muxed;
  const [addressError, setAddressError] = useState(false);
  // 'send' = strict send (sender specifies exact amount), 'receive' = strict receive (recipient gets exact amount)
  const [sendMode, setSendMode] = useState('send');

  // Trustline check state
  const [trustlineWarning, setTrustlineWarning] = useState(null); // null | string (asset code)

  // Path payment toggle — when enabled the user can pick a destination asset and
  // the payment is routed via Stellar DEX path payment instead of a direct transfer.
  const [usePathPayment] = useState(false);

  const isCrossAsset = usePathPayment && form.destination_asset && form.destination_asset !== form.asset;

  // Initial/clean state used for reset and dirty-check
  const cleanForm = {
    recipient_address: searchParams.get('to') || '',
    amount: searchParams.get('amount') || '',
    asset: searchParams.get('asset') || 'XLM',
    memo: searchParams.get('memo') || '',
    destination_asset: '',
    slippage: getSavedSlippage(),
    memo_type: 'text',
    fee_priority: 'standard',
    private_note: '',
  };

  const { activeWalletId } = useWallet();
  // Multi-wallet state
  const [wallets, setWallets] = useState([]);
  const [selectedWalletId, setSelectedWalletId] = useState(searchParams.get('wallet_id') || activeWalletId || null);
  const [showWalletDropdown, setShowWalletDropdown] = useState(false);

  const selectedWallet = wallets.find((w) => w.id === selectedWalletId) || wallets[0] || null;

  // Stream real-time payment status updates for the active wallet.
  // Surfacing connectionState lets step 4 show a reconnecting indicator so the
  // user isn't looking at a silently-stale status view.
  const { connectionState } = usePaymentStream(selectedWallet?.public_key ?? null, () => {});

  // Available XLM balance for the selected wallet (after minimum reserve)
  const selectedWalletXlmEntry = selectedWallet?.balances?.find((b) => b.asset === 'XLM');
  const availableXlm = selectedWalletXlmEntry?.available_balance
    ? parseFloat(selectedWalletXlmEntry.available_balance)
    : null;
  const belowMinBalance =
    form.asset === 'XLM' &&
    availableXlm !== null &&
    form.amount &&
    parseFloat(form.amount) > availableXlm;

  const contactPicker = useContactPicker({ form, setForm, setMemoRequired });
  const { contacts, contactsLoaded } = contactPicker;

  const {
    pathResult,
    setPathResult,
    pathLoading,
    setQuoteFetchedAt,
    quoteRefreshed,
    setQuoteRefreshed,
    quoteRefreshing,
  } = usePathQuote({ form, isCrossAsset, sendMode, step, setFeeXLM });

  /** Clears all user-entered fields back to their URL-seeded defaults. */
  const resetForm = () => {
    setForm(cleanForm);
    setFeeXLM(null);
    setPathResult(null);
    setMemoRequired(false);
    setMemoError(false);
    setAddressError(false);
    setContractSimData(null);
    dispatchStep({ type: 'RESET' });
  };

  /** True when the user has entered data beyond the URL-seeded defaults. */
  const formIsDirty =
    form.recipient_address !== cleanForm.recipient_address ||
    form.amount !== cleanForm.amount ||
    form.memo !== cleanForm.memo ||
    (form.private_note || '') !== '';

  useEffect(() => {
    api
      .get('/payments/fee-stats')
      .then((r) => setFeeStats(r.data))
      .catch(() => {});
  }, []);

  // Issue #641: debounced fee estimation preview as the user types an amount.
  useEffect(() => {
    const gross = parseFloat(form.amount);
    if (!form.amount || !Number.isFinite(gross) || gross <= 0) {
      setFeeEstimate(null);
      setFeeEstimateError(false);
      setFeeEstimateLoading(false);
      return;
    }

    let cancelled = false;
    setFeeEstimateLoading(true);
    setFeeEstimateError(false);

    const timer = setTimeout(async () => {
      try {
        const [rateRes, networkRes] = await Promise.all([
          api.get('/payments/fee-rate'),
          api.get('/payments/estimate-fee'),
        ]);
        if (cancelled) return;
        const feeBps = rateRes.data?.fee_bps;
        if (feeBps == null || Number.isNaN(Number(feeBps))) {
          throw new Error('Fee rate unavailable');
        }
        const platformFee = gross * (Number(feeBps) / 10000);
        setFeeEstimate({
          gross,
          asset: form.asset,
          feePct: Number(feeBps) / 100,
          platformFee,
          networkFeeXLM: networkRes.data?.fee_xlm ?? null,
          netAmount: gross - platformFee,
        });
      } catch {
        if (cancelled) return;
        setFeeEstimate(null);
        setFeeEstimateError(true);
      } finally {
        if (!cancelled) setFeeEstimateLoading(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [form.amount, form.asset]);

  // Warn the user before closing/refreshing the tab when the form has data
  useBeforeUnload(
    useCallback(
      (e) => {
        if (formIsDirty) e.preventDefault();
      },
      [formIsDirty]
    )
  );

  useEffect(() => {
    api
      .get('/wallet/list')
      .then((r) => {
        setWallets(r.data.wallets || []);
        // If no wallet_id in URL, default to the user's default wallet
        if (!selectedWalletId && r.data.wallets?.length) {
          const def = r.data.wallets.find((w) => w.is_default) || r.data.wallets[0];
          setSelectedWalletId(def.id);
        }
      })
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handleResize = () => {
      if (window.visualViewport) {
        const isOpen = window.visualViewport.height < window.innerHeight * 0.75;
        setKeyboardOpen(isOpen);
        if (isOpen && submitButtonRef.current) {
          setTimeout(
            () => submitButtonRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
            100
          );
        }
      }
    };
    window.visualViewport?.addEventListener('resize', handleResize);
    return () => window.visualViewport?.removeEventListener('resize', handleResize);
  }, []);

  const checkMemoRequired = useCallback(async (address) => {
    if (!address || address.length < 56 || parseMuxedAddress(address)) {
      setMemoRequired(false);
      return;
    }
    try {
      const res = await api.get('/payments/memo-required', { params: { address } });
      setMemoRequired(res.data.memo_required === true);
    } catch {
      setMemoRequired(false);
    }
  }, []);

  // Debounced trustline check: warn when recipient may not hold the selected non-XLM asset
  useEffect(() => {
    const address = form.recipient_address;
    const asset = form.asset;

    // Only check for non-XLM assets with a plausible Stellar address
    if (asset === 'XLM' || !address || address.length < 56 || !address.startsWith('G')) {
      setTrustlineWarning(null);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const res = await api.get('/wallet/check-trustline', {
          params: { address, asset },
        });
        if (res.data.has_trustline === false) {
          setTrustlineWarning(asset);
        } else {
          setTrustlineWarning(null);
        }
      } catch {
        // Silently ignore — don't block the user on a failed check
        setTrustlineWarning(null);
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [form.recipient_address, form.asset]);

  const estimatedValue =
    form.amount && form.asset === 'XLM' ? `≈ ${formatAmount(convertFromXLM(form.amount, 'USD'), 'USD', i18n?.language)}` : '';

  // Limits apply to what leaves the wallet; convert when they use another currency.
  const spend = isCrossAsset && sendMode === 'receive' ? pathResult?.sourceAmount : form.amount;
  const spendAsset = form.asset;
  const limitCurrency = limits?.currency || 'XLM';
  const spendInLimit =
    spendAsset === limitCurrency
      ? parseFloat(spend)
      : spendAsset === 'XLM'
        ? convertFromXLM(spend, limitCurrency)
        : null;
  const overLimit = limits?.max != null && spendInLimit != null && spendInLimit > limits.max;

  // Minimum destination amount after slippage
  const destMin = pathResult
    ? (parseFloat(pathResult.destinationAmount) * (1 - form.slippage / 100)).toFixed(7)
    : null;
  const memoTrimmed = form.memo.trim();
  const memoMaxLen = form.memo_type === 'id' ? 20 : form.memo_type === 'text' ? 28 : 64;

  const {
    loading,
    showLedgerModal,
    setShowLedgerModal,
    unsignedXDR,
    ledgerNetworkPassphrase,
    handleSignWithLedger,
    handleLedgerSigned,
    handlePINVerified,
  } = useSendSubmission({
    form,
    isCrossAsset,
    pathResult,
    sendMode,
    destMin,
    selectedWallet,
    requestId,
    requestError,
    requestExpiry,
    contacts,
    resetForm,
    dispatchStep,
    memoRef,
    setMemoError,
    setShowPINVerification,
    setShowPushPrompt,
    shouldShowPrompt,
    setShowSaveContactPrompt,
  });

  // Fetch fee estimate and contract simulation, then advance to Review step
  const handleAdvanceToReview = async () => {
    if (overLimit) return;
    setStepLoading(true);
    setQuoteRefreshed(false);
    try {
      const r = await api.get('/payments/estimate-fee');
      setFeeXLM(r.data.fee_xlm);
    } catch {
      setFeeXLM(null);
    }

    if (form.recipient_address.startsWith('C')) {
      setContractSimLoading(true);
      setContractSimData(null);
      try {
        const payload = {
          recipient_address: form.recipient_address,
          amount: parseFloat(form.amount),
          asset: form.asset,
          wallet_id: selectedWallet?.id || undefined,
          fee_priority: form.fee_priority,
        };
        if (form.memo) {
          payload.memo = form.memo;
          payload.memo_type = form.memo_type;
        }
        const buildRes = await api.post('/payments/build', payload);
        if (buildRes.data.xdr) {
          const simRes = await api.post('/contracts/simulate', {
            transaction: buildRes.data.xdr,
          });
          setContractSimData(simRes.data);
        }
      } catch (simErr) {
        setContractSimData({ error: simErr.response?.data?.error || simErr.message });
      } finally {
        setContractSimLoading(false);
      }
    }

    setStepLoading(false);
    setQuoteFetchedAt(Date.now());
    dispatchStep({ type: 'NEXT' });
  };

  const handleStepSubmit = async (e) => {
    e.preventDefault();
    if (step === 1) {
      dispatchStep({ type: 'NEXT' });
    } else if (step === 2) {
      await handleAdvanceToReview();
    } else if (step === 3) {
      dispatchStep({ type: 'NEXT' });
    }
  };

  // SEP-7 payment requests pre-fill amount/memo/asset; the user still confirms on the review step.
  const handleQRScan = (address, payment = {}) => {
    setForm((prev) => ({
      ...prev,
      recipient_address: address,
      ...(payment.amount && { amount: payment.amount }),
      ...(payment.memo && { memo: payment.memo }),
      ...(payment.memo && payment.memo_type && { memo_type: payment.memo_type }),
      ...(payment.asset_code && { asset: payment.asset_code }),
    }));
    if (payment.amount || payment.memo) toast(t('send.qr_prefilled'));
  };

  // Per-step validation
  const step1Disabled =
    !form.recipient_address ||
    addressError ||
    (!!form.recipient_address && !isValidStellarAddress(form.recipient_address));

  const step2Disabled =
    !form.amount ||
    parseFloat(form.amount) <= 0 ||
    belowMinBalance ||
    overLimit ||
    (isCrossAsset && (!pathResult || pathLoading)) ||
    stepLoading ||
    (memoRequired && !form.memo.trim());

  if (requestId && requestError) {
    return (
      <div className="px-4 py-6 max-w-lg mx-auto">
        <div role="alert" className="p-6 rounded-xl bg-red-500/10 border border-red-500/30 text-center space-y-3">
          <h2 className="text-xl font-bold text-white">{t('paymentRequest.unavailable')}</h2>
          <p className="text-sm text-red-400">{requestError}</p>
          <button type="button" onClick={() => navigate('/dashboard')} className="text-sm text-primary-400 underline">
            {t('common.back')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="px-4 py-6 max-w-lg mx-auto pb-safe"
      style={{
        paddingBottom: keyboardOpen ? 'max(1.5rem, env(safe-area-inset-bottom))' : '1.5rem',
      }}
    >
      <button
        type="button"
        data-testid="send-back-button"
        onClick={async () => {
          if (step > 1) {
            dispatchStep({ type: 'BACK' });
            return;
          }
          if (formIsDirty && !(await confirm(t('confirm.leave_unsaved', 'You have unsaved changes. Leave this page?'), { title: t('confirm.leave_title', 'Discard changes?'), confirmLabel: t('confirm.leave', 'Leave') }))) return;
          navigate(-1);
        }}
        className="text-gray-400 hover:text-white mb-6 flex items-center gap-1"
      >
        <ArrowLeft size={18} /> {t('common.back')}
      </button>

      {requestInfo && (
        <RequesterCard
          requester={requestInfo.requester}
          expiresAt={requestExpiry}
          isContact={!contactsLoaded || contacts.some((c) => c.wallet_address === requestInfo.wallet)}
          // Later steps may have a payment in flight; submission re-checks expiry.
          onExpire={() => step === 1 && setRequestError(t('send.request_expired', 'This payment request has expired.'))}
        />
      )}
      <h2 className="text-2xl font-bold text-white mb-4" data-testid="send-title">{t('send.title')}</h2>
      {requestId && (requestError ? (
        <div role="alert" data-testid="send-request-error" className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-sm text-red-400">{requestError}</div>
      ) : requestExpiry && (
        <p className="mb-4 text-xs text-gray-400">
          {t('send.request_expires', 'Payment request expires')} {new Date(requestExpiry).toLocaleString(i18n.language)}
        </p>
      ))}

      <StepIndicator step={step} />

      <form
        onSubmit={handleStepSubmit}
        data-testid="send-form"
        className="space-y-4 overflow-y-auto"
        style={{ maxHeight: keyboardOpen ? 'calc(100vh - 200px)' : 'auto' }}
      >
        {/* Issue #998: visible notice when the quote was auto-refreshed */}
        {step >= 3 && (quoteRefreshing || quoteRefreshed) && (
          <div
            role="status"
            data-testid="send-quote-refresh-notice"
            className="bg-yellow-400/10 border border-yellow-400/30 text-yellow-300 text-xs rounded-xl px-3 py-2"
          >
            {quoteRefreshing ? 'Refreshing quote…' : 'Rate updated — showing the latest quote.'}
          </div>
        )}

        {step === 1 && (
          <RecipientStep
            form={form}
            setForm={setForm}
            requestId={requestId}
            wallets={wallets}
            selectedWallet={selectedWallet}
            selectedWalletId={selectedWalletId}
            setSelectedWalletId={setSelectedWalletId}
            showWalletDropdown={showWalletDropdown}
            setShowWalletDropdown={setShowWalletDropdown}
            setShowScanner={setShowScanner}
            contacts={contacts}
            filteredContacts={contactPicker.filteredContacts}
            showContacts={contactPicker.showContacts}
            setShowContacts={contactPicker.setShowContacts}
            contactSearch={contactPicker.contactSearch}
            setContactSearch={contactPicker.setContactSearch}
            selectedContactIndex={contactPicker.selectedContactIndex}
            contactSearchRef={contactPicker.contactSearchRef}
            contactListRef={contactPicker.contactListRef}
            contactsDropdownRef={contactPicker.contactsDropdownRef}
            handleContactKeyDown={contactPicker.handleContactKeyDown}
            memoRequired={memoRequired}
            setMemoRequired={setMemoRequired}
            addressError={addressError}
            setAddressError={setAddressError}
            selectedContactName={selectedContactName}
            setSelectedContactName={setSelectedContactName}
            checkMemoRequired={checkMemoRequired}
            trustlineWarning={trustlineWarning}
            step1Disabled={step1Disabled}
            submitButtonRef={submitButtonRef}
          />
        )}

        {step === 2 && (
          <AmountStep
            form={form}
            setForm={setForm}
            requestId={requestId}
            limits={limits}
            overLimit={overLimit}
            estimatedValue={estimatedValue}
            usingApproximateRates={usingApproximateRates}
            isCrossAsset={isCrossAsset}
            sendMode={sendMode}
            setSendMode={setSendMode}
            pathResult={pathResult}
            setPathResult={setPathResult}
            pathLoading={pathLoading}
            destMin={destMin}
            availableXlm={availableXlm}
            belowMinBalance={belowMinBalance}
            feeStats={feeStats}
            memoRequired={memoRequired}
            memoError={memoError}
            setMemoError={setMemoError}
            memoRef={memoRef}
            memoMaxLen={memoMaxLen}
            memoTrimmed={memoTrimmed}
            step2Disabled={step2Disabled}
            stepLoading={stepLoading}
            submitButtonRef={submitButtonRef}
            onBack={() => dispatchStep({ type: 'BACK' })}
          />
        )}

        {step === 3 && (
          <ReviewStep
            form={form}
            feeXLM={feeXLM}
            isCrossAsset={isCrossAsset}
            sendMode={sendMode}
            pathResult={pathResult}
            destMin={destMin}
            selectedWallet={selectedWallet}
            contractSimLoading={contractSimLoading}
            contractSimData={contractSimData}
            onViewXdr={() => setShowXDRInspector(true)}
            onBack={() => dispatchStep({ type: 'BACK' })}
          />
        )}

        {step === 4 && (
          <AuthorizeStep
            form={form}
            isCrossAsset={isCrossAsset}
            connectionState={connectionState}
            loading={loading}
            onAuthorizePin={() => setShowPINVerification(true)}
            onSignWithLedger={handleSignWithLedger}
            onBack={() => dispatchStep({ type: 'BACK' })}
          />
        )}
      </form>

      <Suspense fallback={null}>
        {showLedgerModal && (
          <LedgerSignModal
            show={showLedgerModal}
            onClose={() => setShowLedgerModal(false)}
            xdr={unsignedXDR}
            networkPassphrase={ledgerNetworkPassphrase}
            onSigned={handleLedgerSigned}
          />
        )}

        {showScanner && (
          <QRScanner
            isOpen={showScanner}
            onClose={() => setShowScanner(false)}
            onScan={handleQRScan}
          />
        )}
      </Suspense>

      <PINVerificationModal
        isOpen={showPINVerification}
        onClose={() => setShowPINVerification(false)}
        onSuccess={handlePINVerified}
        amount={`${form.amount} ${form.asset}`}
        recipient={form.recipient_address}
      />

      {/* XDR Inspector Modal */}
      <XDRInspectorModal
        isOpen={showXDRInspector}
        onClose={() => setShowXDRInspector(false)}
        xdr={transactionXDR}
      />

      {showPushPrompt && (
        <PushNotificationPrompt onDismiss={() => setShowPushPrompt(false)} />
      )}

      {/* Save contact prompt after successful payment */}
      {showSaveContactPrompt && (
        <SaveContactPrompt
          address={showSaveContactPrompt}
          onDone={() => { setShowSaveContactPrompt(null); navigate('/dashboard'); }}
        />
      )}
    </div>
  );
}
