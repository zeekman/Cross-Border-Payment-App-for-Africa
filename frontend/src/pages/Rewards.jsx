import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCountUp } from '../hooks/useCountUp';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import Modal from '../components/common/Modal';
import Spinner from '../components/common/Spinner';
import EmptyState from '../components/common/EmptyState';
import ErrorState from '../components/common/ErrorState';
import './Rewards.css';

const REWARDS_PATH = '/rewards';
const KYC_PATH = '/kyc';

const generateIdempotencyKey = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `redeem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const toNumber = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Calculates progress towards the next tier.
 * Tiers are expected to be sorted ascending by `cost` (points required).
 * Returns the current tier, next tier, points remaining and a 0-100 percentage.
 */
export const calculateTierProgress = (balance, tiers = []) => {
  const points = toNumber(balance);
  const sorted = [...tiers]
    .filter((tier) => tier && Number.isFinite(toNumber(tier.cost)))
    .sort((a, b) => toNumber(a.cost) - toNumber(b.cost));

  if (sorted.length === 0) {
    return {
      currentTier: null,
      nextTier: null,
      pointsToNext: 0,
      progressPercent: 0,
      isMaxTier: false,
    };
  }

  let currentTier = null;
  let nextTier = null;

  for (let i = 0; i < sorted.length; i += 1) {
    const cost = toNumber(sorted[i].cost);
    if (points >= cost) {
      currentTier = sorted[i];
      nextTier = sorted[i + 1] || null;
    } else {
      nextTier = sorted[i];
      break;
    }
  }

  if (!currentTier && !nextTier) {
    nextTier = sorted[0];
  }

  if (!nextTier) {
    return {
      currentTier,
      nextTier: null,
      pointsToNext: 0,
      progressPercent: 100,
      isMaxTier: true,
    };
  }

  const nextCost = toNumber(nextTier.cost);
  const currentCost = currentTier ? toNumber(currentTier.cost) : 0;
  const span = Math.max(nextCost - currentCost, 1);
  const earned = Math.min(Math.max(points - currentCost, 0), span);
  const progressPercent = Math.round((earned / span) * 100);
  const pointsToNext = Math.max(nextCost - points, 0);

  return {
    currentTier,
    nextTier,
    pointsToNext,
    progressPercent,
    isMaxTier: false,
  };
};

const mapRedeemError = (error, t) => {
  const code = error?.code || error?.response?.data?.code || '';
  const status = error?.status || error?.response?.status;
  const message = error?.message || error?.response?.data?.message || '';

  if (
    code === 'KYC_REQUIRED' ||
    code === 'kyc_required' ||
    /kyc/i.test(code) ||
    /kyc|identity|verif/i.test(message)
  ) {
    return { type: 'kyc', message: t('rewards.errors.kycRequired') };
  }
  if (code === 'INSUFFICIENT_BALANCE' || /insufficient/i.test(message)) {
    return { type: 'balance', message: t('rewards.errors.insufficientBalance') };
  }
  if (code === 'INVALID_PIN' || status === 401 || /pin/i.test(message)) {
    return { type: 'pin', message: t('rewards.errors.invalidPin') };
  }
  if (code === 'TIER_UNAVAILABLE' || /unavailable|not available/i.test(message)) {
    return { type: 'tier', message: t('rewards.errors.tierUnavailable') };
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return { type: 'rate', message: t('rewards.errors.rateLimited') };
  }
  if (status >= 500) {
    return { type: 'server', message: t('rewards.errors.server') };
  }
  return { type: 'unknown', message: message || t('rewards.errors.generic') };
};

const Rewards = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { addToast } = useToast();
  const prefersReducedMotion = useReducedMotion();

  const [balance, setBalance] = useState(0);
  const [tiers, setTiers] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [kycRequired, setKycRequired] = useState(false);

  const [selectedTier, setSelectedTier] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemError, setRedeemError] = useState(null);
  const [redeemSuccess, setRedeemSuccess] = useState(null);
  const idempotencyKeyRef = useRef(null);

  const animatedBalance = useCountUp(balance, {
    duration: 900,
    disabled: prefersReducedMotion,
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [balanceRes, tiersRes, historyRes] = await Promise.all([
        api.get('/loyalty/balance'),
        api.get('/loyalty/tiers'),
        api.get('/loyalty/history'),
      ]);

      const balanceData = balanceRes?.data ?? balanceRes;
      const tiersData = tiersRes?.data ?? tiersRes;
      const historyData = historyRes?.data ?? historyRes;

      setBalance(toNumber(balanceData?.balance ?? balanceData?.points ?? 0));
      setTiers(Array.isArray(tiersData) ? tiersData : tiersData?.tiers || []);
      setHistory(
        Array.isArray(historyData)
          ? historyData
          : historyData?.history || historyData?.items || []
      );
      setKycRequired(Boolean(balanceData?.kycRequired ?? balanceData?.kyc_required));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const tierProgress = useMemo(
    () => calculateTierProgress(balance, tiers),
    [balance, tiers]
  );

  const sortedTiers = useMemo(
    () =>
      [...tiers].sort((a, b) => toNumber(a.cost) - toNumber(b.cost)),
    [tiers]
  );

  const openRedeemModal = (tier) => {
    setSelectedTier(tier);
    setPin('');
    setRedeemError(null);
    setRedeemSuccess(null);
    idempotencyKeyRef.current = generateIdempotencyKey();
    setModalOpen(true);
  };

  const closeRedeemModal = () => {
    if (redeeming) return;
    setModalOpen(false);
    setSelectedTier(null);
    setPin('');
    setRedeemError(null);
    setRedeemSuccess(null);
    idempotencyKeyRef.current = null;
  };

  const reconcileBalance = useCallback(async () => {
    try {
      const res = await api.get('/loyalty/balance');
      const data = res?.data ?? res;
      setBalance(toNumber(data?.balance ?? data?.points ?? 0));
      setKycRequired(Boolean(data?.kycRequired ?? data?.kyc_required));
    } catch {
      // Reconciliation failure is non-fatal; keep optimistic value.
    }
  }, []);

  const handleRedeem = async (event) => {
    event?.preventDefault?.();
    if (!selectedTier || redeeming) return;

    const cost = toNumber(selectedTier.cost);
    if (balance < cost) {
      setRedeemError({
        type: 'balance',
        message: t('rewards.errors.insufficientBalance'),
      });
      return;
    }

    if (!pin || pin.trim().length < 4) {
      setRedeemError({ type: 'pin', message: t('rewards.errors.pinRequired') });
      return;
    }

    setRedeeming(true);
    setRedeemError(null);

    const previousBalance = balance;
    const key = idempotencyKeyRef.current || generateIdempotencyKey();
    idempotencyKeyRef.current = key;

    // Optimistic update
    setBalance(Math.max(previousBalance - cost, 0));

    try {
      const res = await api.post(
        '/loyalty/redeem',
        {
          tierId: selectedTier.id,
          tier: selectedTier.id,
          cost,
          pin,
        },
        {
          headers: { 'Idempotency-Key': key },
        }
      );

      const data = res?.data ?? res;
      if (data && (data.balance !== undefined || data.points !== undefined)) {
        setBalance(toNumber(data.balance ?? data.points));
      }

      const entry = {
        id: data?.id || key,
        tierId: selectedTier.id,
        tierName: selectedTier.name,
        cost,
        reward: selectedTier.reward,
        createdAt: data?.createdAt || new Date().toISOString(),
        status: 'completed',
      };
      setHistory((prev) => [entry, ...prev]);
      setRedeemSuccess(entry);
      addToast?.(t('rewards.redeemSuccessToast'), 'success');

      // Reconcile with backend
      await reconcileBalance();
    } catch (err) {
      // Roll back optimistic update
      setBalance(previousBalance);
      const mapped = mapRedeemError(err, t);
      if (mapped.type === 'kyc') {
        setKycRequired(true);
      }
      setRedeemError(mapped);
      idempotencyKeyRef.current = generateIdempotencyKey();
    } finally {
      setRedeeming(false);
    }
  };

  const formatDate = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  if (loading) {
    return (
      <div className="rewards-page rewards-page--loading">
        <Spinner label={t('rewards.loading')} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rewards-page">
        <ErrorState
          title={t('rewards.loadErrorTitle')}
          message={t('rewards.loadError')}
          onRetry={loadData}
        />
      </div>
    );
  }

  return (
    <div className="rewards-page">
      <header className="rewards-header">
        <div>
          <h1 className="rewards-title">{t('rewards.title')}</h1>
          <p className="rewards-subtitle">{t('rewards.subtitle')}</p>
        </div>
        <Link to="/profile" className="rewards-back-link">
          {t('rewards.backToProfile')}
        </Link>
      </header>

      <section className="rewards-balance-card" aria-live="polite">
        <span className="rewards-balance-label">{t('rewards.balanceLabel')}</span>
        <span className="rewards-balance-value" data-testid="rewards-balance">
          {Math.round(animatedBalance).toLocaleString()}
        </span>
        <span className="rewards-balance-unit">{t('rewards.pointsUnit')}</span>
      </section>

      {kycRequired && (
        <section className="rewards-kyc-banner" role="alert">
          <p>{t('rewards.kycBanner')}</p>
          <Link to={KYC_PATH} className="rewards-kyc-cta">
            {t('rewards.verifyIdentity')}
          </Link>
        </section>
      )}

      <section className="rewards-progress" aria-label={t('rewards.progressLabel')}>
        <h2 className="rewards-section-title">{t('rewards.progressTitle')}</h2>
        {tierProgress.isMaxTier ? (
          <p className="rewards-progress-max">{t('rewards.maxTierReached')}</p>
        ) : tierProgress.nextTier ? (
          <>
            <p className="rewards-progress-text">
              {t('rewards.progressToNext', {
                points: tierProgress.pointsToNext.toLocaleString(),
                tier: tierProgress.nextTier.name,
              })}
            </p>
            <div
              className="rewards-progress-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={tierProgress.progressPercent}
              aria-label={t('rewards.progressLabel')}
            >
              <div
                className="rewards-progress-fill"
                style={{ width: `${tierProgress.progressPercent}%` }}
              />
            </div>
            <span className="rewards-progress-percent">
              {t('rewards.progressPercent', { percent: tierProgress.progressPercent })}
            </span>
          </>
        ) : (
          <p className="rewards-progress-text">{t('rewards.noTiers')}</p>
        )}
      </section>

      <section className="rewards-tiers" aria-label={t('rewards.tiersTitle')}>
        <h2 className="rewards-section-title">{t('rewards.tiersTitle')}</h2>
        {sortedTiers.length === 0 ? (
          <EmptyState message={t('rewards.noTiers')} />
        ) : (
          <ul className="rewards-tier-list">
            {sortedTiers.map((tier) => {
              const cost = toNumber(tier.cost);
              const affordable = balance >= cost;
              const isCurrent = tierProgress.currentTier?.id === tier.id;
              return (
                <li
                  key={tier.id ?? tier.name}
                  className={`rewards-tier-card${isCurrent ? ' rewards-tier-card--current' : ''}`}
                >
                  <div className="rewards-tier-info">
                    <h3 className="rewards-tier-name">{tier.name}</h3>
                    {tier.reward && (
                      <p className="rewards-tier-reward">{tier.reward}</p>
                    )}
                    <p className="rewards-tier-cost">
                      {t('rewards.costLabel', { cost: cost.toLocaleString() })}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="rewards-redeem-button"
                    disabled={!affordable || redeeming}
                    onClick={() => openRedeemModal(tier)}
                  >
                    {affordable
                      ? t('rewards.redeem')
                      : t('rewards.insufficientPoints')}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rewards-history" aria-label={t('rewards.historyTitle')}>
        <h2 className="rewards-section-title">{t('rewards.historyTitle')}</h2>
        {history.length === 0 ? (
          <EmptyState message={t('rewards.noHistory')} />
        ) : (
          <ul className="rewards-history-list">
            {history.map((item) => (
              <li key={item.id} className="rewards-history-item">
                <div className="rewards-history-main">
                  <span className="rewards-history-name">
                    {item.tierName || item.tier || t('rewards.redemption')}
                  </span>
                  <span className="rewards-history-date">
                    {formatDate(item.createdAt || item.date)}
                  </span>
                </div>
                <span className="rewards-history-cost">
                  -{toNumber(item.cost ?? item.points).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Modal
        isOpen={modalOpen}
        onClose={closeRedeemModal}
        title={t('rewards.confirmTitle')}
      >
        {redeemSuccess ? (
          <div className="rewards-success" role="status">
            <p className="rewards-success-title">{t('rewards.successTitle')}</p>
            <p className="rewards-success-text">
              {t('rewards.successMessage', {
                reward: redeemSuccess.reward || redeemSuccess.tierName,
              })}
            </p>
            <button
              type="button"
              className="rewards-modal-close"
              onClick={closeRedeemModal}
            >
              {t('common.close')}
            </button>
          </div>
        ) : (
          <form className="rewards-redeem-form" onSubmit={handleRedeem}>
            {selectedTier && (
              <div className="rewards-confirm-summary">
                <p>
                  {t('rewards.confirmTier', { tier: selectedTier.name })}
                </p>
                <p>
                  {t('rewards.confirmCost', {
                    cost: toNumber(selectedTier.cost).toLocaleString(),
                  })}
                </p>
                {selectedTier.reward && (
                  <p>{t('rewards.confirmReward', { reward: selectedTier.reward })}</p>
                )}
              </div>
            )}

            <label className="rewards-pin-label" htmlFor="rewards-pin">
              {t('rewards.pinLabel')}
            </label>
            <input
              id="rewards-pin"
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              className="rewards-pin-input"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder={t('rewards.pinPlaceholder')}
              disabled={redeeming}
            />

            {redeemError && (
              <div className="rewards-error" role="alert">
                <p>{redeemError.message}</p>
                {redeemError.type === 'kyc' && (
                  <Link to={KYC_PATH} className="rewards-kyc-cta">
                    {t('rewards.verifyIdentity')}
                  </Link>
                )}
              </div>
            )}

            <div className="rewards-modal-actions">
              <button
                type="button"
                className="rewards-cancel-button"
                onClick={closeRedeemModal}
                disabled={redeeming}
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="rewards-confirm-button"
                disabled={redeeming}
              >
                {redeeming ? t('rewards.redeeming') : t('rewards.confirmRedeem')}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};

export default Rewards;