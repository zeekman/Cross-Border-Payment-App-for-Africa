import { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import api from '../../../utils/api';
import { useAuth } from '../../../context/AuthContext';
import { apiErrorMessage } from '../../../utils/apiError';
import { createIdempotencyKey, postWithIdempotency } from '../../../utils/idempotency';
import { markFirstSendForInstall } from '../../../hooks/useInstallPrompt';
import { isValidStellarAddress } from '../../../utils/send/constants';

/**
 * Submission for the Authorize step: PIN-confirmed send (direct, strict send,
 * strict receive), the Ledger sign/submit flow, idempotency keys, and the
 * post-success follow-ups (payment-request claim, save-contact prompt).
 */
export function useSendSubmission({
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
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);

  // Ledger hardware wallet state
  const [showLedgerModal, setShowLedgerModal] = useState(false);
  const [unsignedXDR, setUnsignedXDR] = useState(null);
  const [ledgerNetworkPassphrase, setLedgerNetworkPassphrase] = useState(null);
  const ledgerIdempotencyRef = useRef(null);
  // Per-submission idempotency key for the send variants; reused across retries
  // of the same submission and reset only on success or a definitive response.
  const sendIdempotencyRef = useRef(null);
  const getSendIdempotencyKey = () => {
    if (!sendIdempotencyRef.current) {
      sendIdempotencyRef.current = createIdempotencyKey();
    }
    return sendIdempotencyRef.current;
  };
  const resetSendIdempotencyKey = () => {
    sendIdempotencyRef.current?.reset();
    sendIdempotencyRef.current = null;
  };

  const handleSignWithLedger = async () => {
    setLoading(true);
    try {
      const res = await api.post('/ledger/build', {
        recipient_address: form.recipient_address,
        amount: parseFloat(form.amount),
        asset: form.asset,
        memo: form.memo.trim() || undefined,
        memo_type: form.memo_type,
        wallet_id: selectedWallet?.id || undefined,
      });
      setUnsignedXDR(res.data.xdr);
      setLedgerNetworkPassphrase(res.data.network_passphrase);
      setShowLedgerModal(true);
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleLedgerSigned = async (signedXDR) => {
    setShowLedgerModal(false);
    setLoading(true);
    if (!ledgerIdempotencyRef.current || ledgerIdempotencyRef.current.xdr !== signedXDR) {
      ledgerIdempotencyRef.current = { xdr: signedXDR, key: createIdempotencyKey() };
    }
    try {
      await postWithIdempotency('/ledger/submit', {
        xdr: signedXDR,
        recipient_address: form.recipient_address,
        amount: parseFloat(form.amount),
        asset: form.asset,
        wallet_id: selectedWallet?.id || undefined,
      }, ledgerIdempotencyRef.current.key.get());
      ledgerIdempotencyRef.current.key.reset();
      ledgerIdempotencyRef.current = null;
      toast.success('Payment sent via Ledger!');
      resetForm();
      navigate('/dashboard');
    } catch (err) {
      toast.error(apiErrorMessage(err));
      ledgerIdempotencyRef.current?.key.resetUnlessLost(err);
      toast.error(err.response?.data?.error || 'Failed to submit Ledger transaction');
    } finally {
      setLoading(false);
    }
  };

  const handlePINVerified = async () => {
    if (requestError) { toast.error(requestError); return; }
    if (requestExpiry && new Date(requestExpiry) <= new Date()) {
      toast.error(t('send.request_expired', 'This payment request has expired.'));
      return;
    }
    setLoading(true);
    try {
      let res;
      const idempotencyKey = getSendIdempotencyKey();
      if (isCrossAsset && pathResult) {
        if (sendMode === 'receive') {
          // Strict receive: recipient gets exact destination_amount
          const sourceMax = (
            parseFloat(pathResult.sourceAmount) *
            (1 + form.slippage / 100)
          ).toFixed(7);
          res = await postWithIdempotency('/payments/send-strict-receive', {
            recipient_address: form.recipient_address,
            source_asset: form.asset,
            source_max_amount: parseFloat(sourceMax),
            destination_asset: form.destination_asset,
            destination_amount: parseFloat(form.amount),
            path: pathResult.path,
            memo: form.memo || undefined,
            wallet_id: selectedWallet?.id || undefined,
          }, idempotencyKey);
        } else {
          res = await postWithIdempotency('/payments/send-path', {
            recipient_address: form.recipient_address,
            source_asset: form.asset,
            source_amount: parseFloat(form.amount),
            destination_asset: form.destination_asset,
            destination_min_amount: parseFloat(destMin),
            path: pathResult.path,
            memo: form.memo || undefined,
            wallet_id: selectedWallet?.id || undefined,
          }, idempotencyKey);
        }
        resetSendIdempotencyKey();
        toast.success(t('send.success'));
        // FE-213: a first successful send makes the install banner eligible.
        markFirstSendForInstall(user?.id);
        if (requestId) {
          await api
            .post(`/payment-requests/${requestId}/claim`, {
              txHash: res.data.transaction.tx_hash,
            })
            .catch(() => {});
        }
        resetForm();
        navigate('/dashboard');
      } else {
        const m = form.memo.trim();
        let recipientAddress = form.recipient_address;

        // Resolve federation address if needed
        if (recipientAddress.includes('*')) {
          const fedRes = await api.get('/payments/resolve-federation', {
            params: { address: recipientAddress },
          });
          recipientAddress = fedRes.data.public_key;
        }

        const payload = {
          recipient_address: recipientAddress,
          amount: parseFloat(form.amount),
          asset: form.asset,
          wallet_id: selectedWallet?.id || undefined,
          fee_priority: form.fee_priority,
        };
        if (m) {
          payload.memo = m;
          payload.memo_type = form.memo_type;
        }
        res = await postWithIdempotency('/payments/send', payload, idempotencyKey);
      }

      // Offline queue — the api interceptor returns { queued: true }
      if (res.data?.queued) {
        resetSendIdempotencyKey();
        toast.success(
          "You're offline. Payment queued — you'll be asked to confirm it with your PIN when you reconnect.",
          { duration: 5000 }
        );
        resetForm();
        navigate('/dashboard');
        return;
      }

      resetSendIdempotencyKey();

      // Mark payment request as claimed if applicable
      if (requestId) {
        await api
          .post(`/payment-requests/${requestId}/claim`, {
            txHash: res.data?.transaction?.tx_hash,
          })
          .catch(() => {});
      }

      toast.success(t('send.success'));
      // Issue #999: UX-only first-payment counter used solely to gate the
      // push-notification pre-prompt (cosmetic). SECURITY WARNING: this
      // localStorage counter is trivially resettable (clear storage, different
      // browser/device) and must NEVER be used for transaction-velocity,
      // fraud, or any security/limit decision — those live entirely server-side
      // (backend/src/services/fraudDetection.js).
      const count = parseInt(localStorage.getItem('afripay_payment_count') || '0', 10) + 1;
      localStorage.setItem('afripay_payment_count', count.toString());
      if (count === 1 && shouldShowPrompt()) setShowPushPrompt(true);
      const recipientAddr = form.recipient_address;
      const isKnown = contacts.some((c) => c.wallet_address === recipientAddr);
      resetForm();
      if (!isKnown && isValidStellarAddress(recipientAddr)) {
        setShowSaveContactPrompt(recipientAddr);
      } else {
        navigate('/dashboard');
      }
    } catch (err) {
      if (err.response?.data?.code === 'MEMO_REQUIRED') {
        setMemoError(true);
        setShowPINVerification(false);
        dispatchStep({ type: 'GO', step: 2 });
        setTimeout(() => {
          memoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          memoRef.current?.focus();
        }, 50);
      } else {
        // Keep the same idempotency key for retries unless the server gave a
        // definitive response (4xx) — network errors/5xx reuse the key.
        const status = err.response?.status;
        if (status && status >= 400 && status < 500) {
          resetSendIdempotencyKey();
        }
        toast.error(apiErrorMessage(err));
        setShowPINVerification(false);
        // Stay on step 4 so the user can retry without starting over
      }
    } finally {
      setLoading(false);
    }
  };

  return {
    loading,
    showLedgerModal,
    setShowLedgerModal,
    unsignedXDR,
    ledgerNetworkPassphrase,
    handleSignWithLedger,
    handleLedgerSigned,
    handlePINVerified,
  };
}
