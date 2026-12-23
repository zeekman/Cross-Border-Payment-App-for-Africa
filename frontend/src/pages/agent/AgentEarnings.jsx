/**
 * AgentEarnings
 *
 * Fees the agent has earned per period, and the share of the agent pool that
 * is still waiting to be distributed.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import AgentTabs from '../../components/agent/AgentTabs';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';
import { apiErrorMessage } from '../../utils/apiError';
import { fetchAgentEarnings, formatLocalAmount } from '../../utils/agentApi';

export default function AgentEarnings() {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const { data: body } = await fetchAgentEarnings();
      setData(body);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const { pullDistance, refreshing, onTouchStart, onTouchMove, onTouchEnd } = usePullToRefresh(load);

  const currency = data?.currency;
  const periods = data?.periods || [];

  return (
    <div className="min-h-full bg-gray-50 dark:bg-gray-950">
      <header className="px-4 pt-4">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">{t('agent.earnings.title')}</h1>
      </header>
      <AgentTabs />

      <div onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} className="px-4 pb-6 mt-4 space-y-4">
        {(pullDistance > 0 || refreshing) && (
          <div className="flex items-center justify-center text-xs text-gray-500 overflow-hidden" style={{ height: refreshing ? 32 : pullDistance }} role="status">
            {refreshing ? t('agent.queue.refreshing') : t('agent.queue.pullToRefresh')}
          </div>
        )}

        {loading && <p className="text-center text-sm text-gray-500" role="status">{t('agent.earnings.loading')}</p>}
        {!loading && error && (
          <div className="text-center">
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
            <button type="button" onClick={load} className="mt-2 text-sm font-semibold text-primary-500 min-h-[44px]">
              {t('agent.queue.retry')}
            </button>
          </div>
        )}

        {!loading && !error && data && (
          <>
            <section className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('agent.earnings.pendingDistribution')}</h2>
              <p className="mt-1 text-2xl font-bold text-gray-900 dark:text-white">
                {formatLocalAmount(data.pending_distribution, currency)}
              </p>
              <p className="text-xs text-gray-500 mt-1">{t('agent.earnings.pendingHint')}</p>
            </section>

            <section className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('agent.earnings.feesByPeriod')}</h2>
              {periods.length === 0 ? (
                <p className="mt-2 text-sm text-gray-500">{t('agent.earnings.empty')}</p>
              ) : (
                <ul className="mt-2 divide-y divide-gray-200 dark:divide-gray-800">
                  {periods.map((p) => (
                    <li key={p.period} className="flex justify-between py-2 text-sm">
                      <span className="text-gray-600 dark:text-gray-400">{p.period}</span>
                      <span className="font-semibold text-gray-900 dark:text-white">{formatLocalAmount(p.fees, currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
