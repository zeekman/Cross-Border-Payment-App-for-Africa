/**
 * AgentQueue
 *
 * Escrows assigned to the logged-in agent, grouped by status, plus any payout
 * confirmations captured offline. Those are shown as "pending sync" and are
 * only sent after the agent re-confirms each one with their PIN (step-up tokens
 * are single-use, so every replay gets its own PIN prompt).
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { CloudOff, ChevronRight, Trash2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import useStepUp from '../../hooks/useStepUp';
import AgentTabs from '../../components/agent/AgentTabs';
import { apiErrorMessage } from '../../utils/apiError';
import {
  fetchAgentEscrows,
  submitPayoutConfirmation,
  formatLocalAmount,
} from '../../utils/agentApi';
import {
  getAgentConfirmationsForUser,
  updateAgentConfirmationStatus,
  removeAgentConfirmation,
} from '../../utils/offlineDB';

/** Escrow status → queue group. Order is the on-screen order. */
const GROUPS = [
  { key: 'awaiting_payout', statuses: ['pending'], labelKey: 'agent.groups.awaiting_payout' },
  { key: 'partially_paid', statuses: ['partially_paid'], labelKey: 'agent.groups.partially_paid' },
  { key: 'completed', statuses: ['completed'], labelKey: 'agent.groups.completed' },
];

function ageLabel(createdAt, t) {
  const ms = Date.now() - new Date(createdAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const hours = Math.floor(ms / 3600000);
  if (hours < 1) return t('agent.age.minutes', { count: Math.max(1, Math.floor(ms / 60000)) });
  if (hours < 48) return t('agent.age.hours', { count: hours });
  return t('agent.age.days', { count: Math.floor(hours / 24) });
}

function EscrowRow({ escrow, pendingSync, t }) {
  return (
    <li>
      <Link
        to={`/agent/escrows/${escrow.id}`}
        className="flex items-center gap-3 px-4 py-3 min-h-[64px] bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl"
      >
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-gray-900 dark:text-white truncate">
            {escrow.recipient_name || t('agent.queue.unknownRecipient')}
          </p>
          <p className="text-xs text-gray-500 truncate">
            {escrow.recipient_phone || '—'} · {ageLabel(escrow.created_at, t)}
          </p>
          {pendingSync && (
            <span className="inline-flex items-center gap-1 mt-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
              <CloudOff size={11} aria-hidden="true" />
              {t('agent.sync.pending')}
            </span>
          )}
        </div>
        <div className="text-right shrink-0">
          <p className="font-semibold text-gray-900 dark:text-white">
            {formatLocalAmount(escrow.local_amount, escrow.local_currency)}
          </p>
          <p className="text-[11px] text-gray-500">{escrow.amount} {escrow.asset}</p>
        </div>
        <ChevronRight size={18} className="text-gray-400 shrink-0" aria-hidden="true" />
      </Link>
    </li>
  );
}

export default function AgentQueue() {
  const { t } = useTranslation();
  const { user } = useAuth() || {};
  const userId = user?.id ?? null;
  const { isOnline } = useOnlineStatus();
  const { requestStepUp, stepUpModal } = useStepUp();

  const [escrows, setEscrows] = useState([]);
  const [pending, setPending] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [syncing, setSyncing] = useState(false);

  // Latest user id, read after async gaps so a user switch stops the sync.
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  const loadPending = useCallback(async () => {
    try {
      setPending(await getAgentConfirmationsForUser(userIdRef.current));
    } catch {
      setPending([]);
    }
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const { data } = await fetchAgentEscrows();
      setEscrows(data?.escrows || []);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setLoading(false);
    }
    await loadPending();
  }, [loadPending]);

  useEffect(() => {
    load();
  }, [load, userId]);

  const { pullDistance, refreshing, onTouchStart, onTouchMove, onTouchEnd } = usePullToRefresh(load);

  // Replay offline confirmations, one PIN prompt each. Stops on cancel or disconnect.
  const syncPending = async () => {
    const ownerId = userIdRef.current;
    if (ownerId == null || syncing) return;
    const items = await getAgentConfirmationsForUser(ownerId);
    if (items.length === 0) {
      await loadPending();
      return;
    }

    setSyncing(true);
    for (const item of items) {
      if (userIdRef.current !== ownerId || !navigator.onLine) break;
      const stepUpToken = await requestStepUp();
      if (!stepUpToken) break;
      try {
        await updateAgentConfirmationStatus(item.id, 'syncing');
        // Same idempotency key as at capture time: a replay after a lost
        // response cannot record the payout twice.
        await submitPayoutConfirmation(item.escrowId, item, {
          stepUpToken,
          idempotencyKey: item.idempotencyKey,
        });
        await removeAgentConfirmation(item.id);
        toast.success(t('agent.sync.synced'));
      } catch (err) {
        if (err?.response) {
          // The server answered: keep it for review instead of retrying blindly.
          await updateAgentConfirmationStatus(item.id, 'failed').catch(() => {});
        } else {
          // Network drop: stays queued with the same key.
          await updateAgentConfirmationStatus(item.id, 'pending').catch(() => {});
        }
        toast.error(apiErrorMessage(err));
      }
    }
    setSyncing(false);
    await loadPending();
    await load();
  };

  const discard = async (id) => {
    await removeAgentConfirmation(id);
    toast(t('agent.sync.discarded'));
    loadPending();
  };

  const pendingEscrowIds = new Set(pending.map((p) => String(p.escrowId)));

  return (
    <div className="min-h-full bg-gray-50 dark:bg-gray-950">
      <header className="px-4 pt-4">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">{t('agent.queue.title')}</h1>
        {!isOnline && (
          <p role="status" className="mt-2 text-xs font-semibold text-red-600 dark:text-red-400">
            {t('agent.offline.banner')}
          </p>
        )}
      </header>
      <AgentTabs />

      <div
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        className="px-4 pb-6"
      >
        {(pullDistance > 0 || refreshing) && (
          <div
            className="flex items-center justify-center text-xs text-gray-500 overflow-hidden"
            style={{ height: refreshing ? 32 : pullDistance }}
            role="status"
          >
            {refreshing ? t('agent.queue.refreshing') : t('agent.queue.pullToRefresh')}
          </div>
        )}

        {pending.length > 0 && (
          <section aria-labelledby="agent-pending-heading" className="mt-4">
            <div className="flex items-center justify-between gap-2">
              <h2 id="agent-pending-heading" className="text-xs font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400">
                {t('agent.sync.heading', { count: pending.length })}
              </h2>
              {isOnline && (
                <button
                  type="button"
                  onClick={syncPending}
                  disabled={syncing}
                  className="text-xs font-semibold text-primary-500 min-h-[44px] px-2 disabled:opacity-50"
                >
                  {syncing ? t('agent.sync.syncing') : t('agent.sync.button')}
                </button>
              )}
            </div>
            <ul className="mt-2 space-y-2">
              {pending.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-4 py-2.5 bg-white dark:bg-gray-900 border border-amber-500/40 rounded-xl text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-gray-900 dark:text-white truncate">
                      {t(`agent.method.${item.method}`, { defaultValue: item.method })} · {item.reference}
                    </p>
                    <p className="text-[11px] text-gray-500">
                      {item.status === 'failed' ? t('agent.sync.failed') : t('agent.sync.pending')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => discard(item.id)}
                    disabled={syncing}
                    aria-label={t('agent.sync.discard')}
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-400 hover:text-red-500 disabled:opacity-50"
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {loading && (
          <p className="mt-6 text-center text-sm text-gray-500" role="status">{t('agent.queue.loading')}</p>
        )}
        {!loading && error && (
          <div className="mt-6 text-center">
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
            <button type="button" onClick={load} className="mt-2 text-sm font-semibold text-primary-500 min-h-[44px]">
              {t('agent.queue.retry')}
            </button>
          </div>
        )}

        {!loading && !error && escrows.length === 0 && (
          <p className="mt-6 text-center text-sm text-gray-500">{t('agent.queue.empty')}</p>
        )}

        {!loading && !error && GROUPS.map((group) => {
          const items = escrows.filter((e) => group.statuses.includes(e.status));
          if (items.length === 0) return null;
          return (
            <section key={group.key} aria-labelledby={`agent-group-${group.key}`} className="mt-5">
              <h2 id={`agent-group-${group.key}`} className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                {t(group.labelKey)} ({items.length})
              </h2>
              <ul className="mt-2 space-y-2">
                {items.map((escrow) => (
                  <EscrowRow
                    key={escrow.id}
                    escrow={escrow}
                    pendingSync={pendingEscrowIds.has(String(escrow.id))}
                    t={t}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {stepUpModal}
    </div>
  );
}
