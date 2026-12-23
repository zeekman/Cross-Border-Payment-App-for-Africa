/**
 * AgentEscrowDetail
 *
 * Recipient, amount breakdown and the two payout actions:
 *  - Confirm payout: method + reference (+ optional receipt), then PIN.
 *  - Partial payout: amount up to the remaining balance, then PIN.
 * A confirmation captured while offline is queued (see offlineDB) and shown
 * as "pending sync" until it is sent.
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { ArrowLeft, CloudOff, Paperclip } from 'lucide-react';
import useStepUp from '../../hooks/useStepUp';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useAuth } from '../../context/AuthContext';
import AgentTabs from '../../components/agent/AgentTabs';
import { apiErrorMessage } from '../../utils/apiError';
import { createIdempotencyKey } from '../../utils/idempotency';
import { enqueueAgentConfirmation, getAgentConfirmationsForUser } from '../../utils/offlineDB';
import {
  fetchAgentEscrow,
  submitPayoutConfirmation,
  submitPartialPayout,
  isValidPartialAmount,
  formatLocalAmount,
  PAYOUT_METHODS,
  MAX_RECEIPT_BYTES,
} from '../../utils/agentApi';

const REFERENCE_MAX = 64;

export default function AgentEscrowDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { user } = useAuth() || {};
  const userId = user?.id ?? null;
  const { isOnline } = useOnlineStatus();
  const { requestStepUp, stepUpModal } = useStepUp();

  const [escrow, setEscrow] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [queued, setQueued] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [method, setMethod] = useState('');
  const [reference, setReference] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [formError, setFormError] = useState(null);

  const [partialAmount, setPartialAmount] = useState('');

  // One key per submission; reused on retry so the backend never double-pays.
  const confirmKeyRef = useRef(createIdempotencyKey());
  const partialKeyRef = useRef(createIdempotencyKey());

  const load = useCallback(async () => {
    setError(null);
    try {
      const { data } = await fetchAgentEscrow(id);
      setEscrow(data?.escrow ?? null);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setLoading(false);
    }
    try {
      const pending = await getAgentConfirmationsForUser(userId);
      setQueued(pending.some((p) => String(p.escrowId) === String(id)));
    } catch {
      setQueued(false);
    }
  }, [id, userId]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return <p className="p-6 text-center text-sm text-gray-500" role="status">{t('agent.detail.loading')}</p>;
  }
  if (error || !escrow) {
    return (
      <div className="p-6 text-center">
        <p className="text-sm text-red-600 dark:text-red-400">{error || t('agent.detail.notFound')}</p>
        <Link to="/agent" className="mt-3 inline-block text-sm font-semibold text-primary-500 min-h-[44px]">
          {t('agent.detail.back')}
        </Link>
      </div>
    );
  }

  const remaining = escrow.remaining_amount ?? escrow.amount;
  const isSettled = escrow.status === 'completed' || Number(remaining) <= 0;
  const canConfirm = !isSettled && !queued;
  const canPartial = !isSettled && isOnline && !queued;

  const handleReceipt = (e) => {
    const file = e.target.files?.[0] || null;
    setFormError(null);
    if (file && file.size > MAX_RECEIPT_BYTES) {
      setReceipt(null);
      setFormError(t('agent.confirm.receiptTooLarge'));
      e.target.value = '';
      return;
    }
    setReceipt(file);
  };

  const validateConfirm = () => {
    if (!PAYOUT_METHODS.includes(method)) return t('agent.confirm.methodRequired');
    const ref = reference.trim();
    if (!ref || ref.length > REFERENCE_MAX) return t('agent.confirm.referenceRequired', { max: REFERENCE_MAX });
    return null;
  };

  const handleConfirm = async (e) => {
    e.preventDefault();
    if (submitting) return;
    const problem = validateConfirm();
    if (problem) {
      setFormError(problem);
      return;
    }
    setFormError(null);
    const payload = { escrowId: escrow.id, method, reference: reference.trim(), receipt };

    // Offline: capture now, send later with the same key after a PIN re-check.
    if (!isOnline) {
      await queueOffline(payload);
      return;
    }

    const stepUpToken = await requestStepUp();
    if (!stepUpToken) return;

    setSubmitting(true);
    try {
      await submitPayoutConfirmation(escrow.id, payload, {
        stepUpToken,
        idempotencyKey: confirmKeyRef.current.get(),
      });
      confirmKeyRef.current.reset();
      toast.success(t('agent.confirm.success'));
      navigate('/agent', { replace: true });
    } catch (err) {
      if (!err?.response) {
        // Connection dropped or timed out: the response may have been lost.
        // Queue with the same key so the replay cannot record the payout twice.
        await queueOffline(payload, confirmKeyRef.current.get());
      } else {
        confirmKeyRef.current.resetUnlessLost(err);
        toast.error(apiErrorMessage(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const queueOffline = async (payload, idempotencyKey) => {
    try {
      await enqueueAgentConfirmation({ ...payload, idempotencyKey }, { userId });
      setQueued(true);
      toast(t('agent.confirm.queued'));
      navigate('/agent', { replace: true });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const handlePartial = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!isValidPartialAmount(partialAmount, remaining)) {
      setFormError(t('agent.partial.invalidAmount', { max: remaining, asset: escrow.asset }));
      return;
    }
    setFormError(null);
    const stepUpToken = await requestStepUp();
    if (!stepUpToken) return;

    setSubmitting(true);
    try {
      await submitPartialPayout(escrow.id, partialAmount.trim(), {
        stepUpToken,
        idempotencyKey: partialKeyRef.current.get(),
      });
      partialKeyRef.current.reset();
      toast.success(t('agent.partial.success'));
      setPartialAmount('');
      await load();
    } catch (err) {
      partialKeyRef.current.resetUnlessLost(err);
      toast.error(apiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const fieldClass =
    'w-full min-h-[44px] px-3 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white text-sm';

  return (
    <div className="min-h-full bg-gray-50 dark:bg-gray-950 pb-6">
      <header className="px-4 pt-4 flex items-center gap-2">
        <Link to="/agent" aria-label={t('agent.detail.back')} className="min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-500">
          <ArrowLeft size={20} aria-hidden="true" />
        </Link>
        <h1 className="text-lg font-bold text-gray-900 dark:text-white">{t('agent.detail.title')}</h1>
      </header>
      <AgentTabs />

      <div className="px-4 mt-4 space-y-4">
        {queued && (
          <p role="status" className="flex items-center gap-2 text-xs font-semibold text-amber-600 dark:text-amber-400">
            <CloudOff size={14} aria-hidden="true" />
            {t('agent.sync.pending')}
          </p>
        )}

        <section className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('agent.detail.recipient')}</h2>
          <p className="mt-1 font-semibold text-gray-900 dark:text-white">{escrow.recipient_name || t('agent.queue.unknownRecipient')}</p>
          <p className="text-sm text-gray-500">{escrow.recipient_phone || '—'}</p>
        </section>

        <section className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('agent.detail.breakdown')}</h2>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-gray-500">{t('agent.detail.localAmount')}</dt><dd className="font-semibold text-gray-900 dark:text-white">{formatLocalAmount(escrow.local_amount, escrow.local_currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500">{t('agent.detail.amount')}</dt><dd>{escrow.amount} {escrow.asset}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500">{t('agent.detail.fee')}</dt><dd>{escrow.fee ?? '—'} {escrow.asset}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500">{t('agent.detail.released')}</dt><dd>{escrow.released_amount ?? '0'} {escrow.asset}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500">{t('agent.detail.remaining')}</dt><dd>{remaining} {escrow.asset}</dd></div>
          </dl>
        </section>

        {isSettled && (
          <p className="text-sm text-center text-gray-500">{t('agent.detail.settled')}</p>
        )}

        {canConfirm && (
          <form onSubmit={handleConfirm} noValidate className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-3">
            <h2 className="font-semibold text-gray-900 dark:text-white">{t('agent.confirm.title')}</h2>

            <label className="block text-sm">
              <span className="text-gray-600 dark:text-gray-400">{t('agent.confirm.method')}</span>
              <select value={method} onChange={(e) => setMethod(e.target.value)} className={`${fieldClass} mt-1`} required>
                <option value="">{t('agent.confirm.methodPlaceholder')}</option>
                {PAYOUT_METHODS.map((m) => (
                  <option key={m} value={m}>{t(`agent.method.${m}`)}</option>
                ))}
              </select>
            </label>

            <label className="block text-sm">
              <span className="text-gray-600 dark:text-gray-400">{t('agent.confirm.reference')}</span>
              <input
                type="text"
                value={reference}
                maxLength={REFERENCE_MAX}
                onChange={(e) => setReference(e.target.value)}
                className={`${fieldClass} mt-1`}
                required
              />
            </label>

            <label className="flex items-center gap-2 min-h-[44px] text-sm text-primary-500 font-semibold cursor-pointer">
              <Paperclip size={16} aria-hidden="true" />
              <span>{receipt ? receipt.name : t('agent.confirm.receipt')}</span>
              <input type="file" accept="image/*" capture="environment" onChange={handleReceipt} className="sr-only" />
            </label>

            {formError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{formError}</p>}

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[44px] rounded-lg bg-primary-500 text-white font-semibold disabled:opacity-50"
            >
              {isOnline ? t('agent.confirm.submit') : t('agent.confirm.submitOffline')}
            </button>
          </form>
        )}

        {canPartial && (
          <form onSubmit={handlePartial} noValidate className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-3">
            <h2 className="font-semibold text-gray-900 dark:text-white">{t('agent.partial.title')}</h2>
            <label className="block text-sm">
              <span className="text-gray-600 dark:text-gray-400">{t('agent.partial.amount', { asset: escrow.asset })}</span>
              <input
                type="text"
                inputMode="decimal"
                value={partialAmount}
                onChange={(e) => setPartialAmount(e.target.value)}
                placeholder={t('agent.partial.maxHint', { max: remaining })}
                className={`${fieldClass} mt-1`}
              />
            </label>
            {formError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{formError}</p>}
            <button
              type="submit"
              disabled={submitting || !partialAmount}
              className="w-full min-h-[44px] rounded-lg border border-primary-500 text-primary-500 font-semibold disabled:opacity-50"
            >
              {t('agent.partial.submit')}
            </button>
          </form>
        )}

        {!isOnline && !isSettled && (
          <p className="text-xs text-center text-gray-500">{t('agent.offline.partialDisabled')}</p>
        )}
      </div>
      {stepUpModal}
    </div>
  );
}
