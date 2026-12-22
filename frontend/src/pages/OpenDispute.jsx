import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import AttachmentInput from '../components/AttachmentInput';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import { createIdempotencyKey } from '../utils/idempotency';

const REASONS = ['not_received', 'partial_amount', 'wrong_recipient', 'other'];

const MAX_DESCRIPTION_LENGTH = 2000;
const MIN_DESCRIPTION_LENGTH = 20;

const MAX_EVIDENCE_FILES = 5;
const MAX_EVIDENCE_SIZE_BYTES = 10 * 1024 * 1024;
const ALLOWED_EVIDENCE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
];

const formatAmount = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

const formatDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
};

const OpenDispute = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();

  const escrowId = searchParams.get('escrow');

  const [escrow, setEscrow] = useState(null);
  const [escrowLoading, setEscrowLoading] = useState(true);
  const [escrowError, setEscrowError] = useState(null);

  const [balance, setBalance] = useState(null);
  const [balanceLoading, setBalanceLoading] = useState(true);
  const [balanceError, setBalanceError] = useState(null);

  const [filingFee, setFilingFee] = useState(null);
  const [feeLoading, setFeeLoading] = useState(true);

  const [reason, setReason] = useState('');
  const [description, setDescription] = useState('');
  const [evidence, setEvidence] = useState([]);
  const [evidenceError, setEvidenceError] = useState(null);

  const [touched, setTouched] = useState({ reason: false, description: false });
  const [step, setStep] = useState('form');
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(null);

  const idempotencyKeyRef = useRef(null);

  const loadEscrow = useCallback(async () => {
    if (!escrowId) {
      setEscrowLoading(false);
      setEscrowError('missing');
      return;
    }
    setEscrowLoading(true);
    setEscrowError(null);
    try {
      const data = await apiFetch(`/api/escrow/${encodeURIComponent(escrowId)}`);
      if (!data || (data.id && String(data.id) !== String(escrowId))) {
        setEscrowError('unknown');
        setEscrow(null);
      } else {
        setEscrow(data);
      }
    } catch (err) {
      if (err && (err.status === 404 || err.code === 'NOT_FOUND')) {
        setEscrowError('unknown');
      } else {
        setEscrowError('load_failed');
      }
      setEscrow(null);
    } finally {
      setEscrowLoading(false);
    }
  }, [escrowId]);

  useEffect(() => {
    loadEscrow();
  }, [loadEscrow]);

  useEffect(() => {
    let cancelled = false;
    const loadBalance = async () => {
      setBalanceLoading(true);
      setBalanceError(null);
      try {
        const data = await apiFetch('/api/wallet/balance');
        if (!cancelled) {
          const value =
            data && (data.balance ?? data.available ?? data.amount);
          setBalance(value === undefined || value === null ? null : Number(value));
        }
      } catch (err) {
        if (!cancelled) setBalanceError('load_failed');
      } finally {
        if (!cancelled) setBalanceLoading(false);
      }
    };
    loadBalance();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadFee = async () => {
      setFeeLoading(true);
      try {
        const data = await apiFetch('/api/disputes/filing-fee');
        if (!cancelled) {
          const value =
            data && (data.filingFee ?? data.fee ?? data.amount ?? data);
          setFilingFee(value === undefined || value === null ? null : Number(value));
        }
      } catch (err) {
        if (!cancelled) setFilingFee(null);
      } finally {
        if (!cancelled) setFeeLoading(false);
      }
    };
    loadFee();
    return () => {
      cancelled = true;
    };
  }, []);

  const deadline = useMemo(() => {
    if (!escrow) return null;
    const raw =
      escrow.challengePeriodDeadline ||
      escrow.challenge_deadline ||
      escrow.challengePeriodEndsAt ||
      escrow.challenge_ends_at ||
      escrow.disputeDeadline ||
      escrow.dispute_deadline;
    if (!raw) return null;
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? null : date;
  }, [escrow]);

  const isPastDeadline = useMemo(() => {
    if (!deadline) return false;
    return Date.now() > deadline.getTime();
  }, [deadline]);

  const insufficientBalance = useMemo(() => {
    if (filingFee === null || balance === null) return false;
    return balance < filingFee;
  }, [filingFee, balance]);

  const descriptionLength = description.trim().length;
  const descriptionTooShort = descriptionLength < MIN_DESCRIPTION_LENGTH;
  const descriptionTooLong = description.length > MAX_DESCRIPTION_LENGTH;

  const reasonValid = REASONS.includes(reason);
  const descriptionValid = !descriptionTooShort && !descriptionTooLong;

  const formValid = reasonValid && descriptionValid;

  const handleEvidenceChange = useCallback(
    (files) => {
      const list = Array.isArray(files) ? files : files ? [files] : [];
      setEvidenceError(null);

      if (list.length > MAX_EVIDENCE_FILES) {
        setEvidenceError('too_many');
        return;
      }

      for (const file of list) {
        const type = file && file.type;
        const size = file && file.size;
        if (type && !ALLOWED_EVIDENCE_TYPES.includes(type)) {
          setEvidenceError('invalid_type');
          return;
        }
        if (typeof size === 'number' && size > MAX_EVIDENCE_SIZE_BYTES) {
          setEvidenceError('too_large');
          return;
        }
      }

      setEvidence(list);
    },
    []
  );

  const handleReview = (event) => {
    event.preventDefault();
    setTouched({ reason: true, description: true });
    setSubmitError(null);
    if (!formValid || isPastDeadline || insufficientBalance) return;
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = createIdempotencyKey();
    }
    setStep('confirm');
  };

  const handleBack = () => {
    setPin('');
    setPinError(null);
    setSubmitError(null);
    setStep('form');
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setPinError(null);
    setSubmitError(null);

    if (!pin || pin.trim().length < 4) {
      setPinError('pin_required');
      return;
    }

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = createIdempotencyKey();
    }

    setSubmitting(true);
    try {
      const payload = {
        escrowId,
        reason,
        description: description.trim(),
        evidence: evidence.map((file) => ({
          name: file.name,
          type: file.type,
          size: file.size,
        })),
        pin,
      };

      const result = await apiFetch('/api/disputes', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKeyRef.current,
        },
        body: payload,
      });

      const disputeId = result && (result.id || result.disputeId || result.dispute_id);
      if (!disputeId) {
        setSubmitError('unexpected_response');
        return;
      }

      navigate(`/disputes/${encodeURIComponent(disputeId)}`);
    } catch (err) {
      const status = err && err.status;
      const code = err && err.code;

      if (status === 409 || code === 'DEADLINE_PASSED' || code === 'CHALLENGE_PERIOD_ENDED') {
        setSubmitError('deadline_passed');
      } else if (status === 402 || code === 'INSUFFICIENT_BALANCE') {
        setSubmitError('insufficient_balance');
      } else if (status === 400 || code === 'VALIDATION_ERROR') {
        setSubmitError('validation');
      } else if (status === 401 || status === 403 || code === 'INVALID_PIN') {
        setSubmitError('unauthorized');
      } else if (status === 429) {
        setSubmitError('rate_limited');
      } else {
        setSubmitError('generic');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (escrowLoading) {
    return (
      <div className="page open-dispute" data-testid="open-dispute-loading">
        <p>{t('openDispute.loadingEscrow')}</p>
      </div>
    );
  }

  if (escrowError) {
    const messageKey =
      escrowError === 'missing'
        ? 'openDispute.errors.missingEscrow'
        : escrowError === 'unknown'
        ? 'openDispute.errors.unknownEscrow'
        : 'openDispute.errors.loadFailed';

    return (
      <div className="page open-dispute" data-testid="open-dispute-error">
        <h1>{t('openDispute.title')}</h1>
        <div className="alert alert-error" role="alert">
          {t(messageKey)}
        </div>
        <p>
          <Link to="/escrow">{t('openDispute.backToEscrow')}</Link>
        </p>
      </div>
    );
  }

  const agentName =
    (escrow && (escrow.agentName || escrow.agent?.name || escrow.agent)) || '—';
  const amount = escrow && (escrow.amount ?? escrow.total ?? escrow.value);
  const confirmedAt =
    escrow &&
    (escrow.confirmedAt ||
      escrow.confirmed_at ||
      escrow.payoutConfirmedAt ||
      escrow.payout_confirmed_at);

  return (
    <div className="page open-dispute" data-testid="open-dispute-page">
      <h1>{t('openDispute.title')}</h1>
      <p className="open-dispute__intro">{t('openDispute.intro')}</p>

      <section className="open-dispute__summary" aria-label={t('openDispute.summary.title')}>
        <h2>{t('openDispute.summary.title')}</h2>
        <dl>
          <dt>{t('openDispute.summary.escrowId')}</dt>
          <dd data-testid="escrow-id">{escrowId}</dd>

          <dt>{t('openDispute.summary.amount')}</dt>
          <dd data-testid="escrow-amount">{formatAmount(amount)}</dd>

          <dt>{t('openDispute.summary.agent')}</dt>
          <dd data-testid="escrow-agent">{agentName}</dd>

          <dt>{t('openDispute.summary.confirmedAt')}</dt>
          <dd data-testid="escrow-confirmed-at">{formatDate(confirmedAt)}</dd>

          <dt>{t('openDispute.summary.deadline')}</dt>
          <dd data-testid="escrow-deadline">
            {deadline ? formatDate(deadline) : t('openDispute.summary.noDeadline')}
          </dd>
        </dl>
      </section>

      {isPastDeadline && (
        <div className="alert alert-warning" role="alert" data-testid="deadline-passed">
          {t('openDispute.errors.deadlinePassed')}
        </div>
      )}

      <section className="open-dispute__fee" aria-label={t('openDispute.fee.title')}>
        <h2>{t('openDispute.fee.title')}</h2>
        <p data-testid="filing-fee">
          {feeLoading
            ? t('openDispute.fee.loading')
            : filingFee === null
            ? t('openDispute.fee.unknown')
            : t('openDispute.fee.amount', { amount: formatAmount(filingFee) })}
        </p>
        <p data-testid="user-balance">
          {balanceLoading
            ? t('openDispute.fee.loadingBalance')
            : balanceError
            ? t('openDispute.fee.balanceUnavailable')
            : t('openDispute.fee.balance', { amount: formatAmount(balance) })}
        </p>
        {insufficientBalance && (
          <div className="alert alert-error" role="alert" data-testid="insufficient-balance">
            {t('openDispute.errors.insufficientBalance', {
              fee: formatAmount(filingFee),
              balance: formatAmount(balance),
            })}
          </div>
        )}
      </section>

      {step === 'form' && (
        <form onSubmit={handleReview} noValidate data-testid="open-dispute-form">
          <div className="form-field">
            <label htmlFor="dispute-reason">{t('openDispute.fields.reason.label')}</label>
            <select
              id="dispute-reason"
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onBlur={() => setTouched((prev) => ({ ...prev, reason: true }))}
              aria-invalid={touched.reason && !reasonValid}
              data-testid="reason-select"
            >
              <option value="">{t('openDispute.fields.reason.placeholder')}</option>
              {REASONS.map((value) => (
                <option key={value} value={value}>
                  {t(`openDispute.fields.reason.options.${value}`)}
                </option>
              ))}
            </select>
            {touched.reason && !reasonValid && (
              <p className="form-error" role="alert" data-testid="reason-error">
                {t('openDispute.errors.reasonRequired')}
              </p>
            )}
          </div>

          <div className="form-field">
            <label htmlFor="dispute-description">
              {t('openDispute.fields.description.label')}
            </label>
            <textarea
              id="dispute-description"
              name="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onBlur={() => setTouched((prev) => ({ ...prev, description: true }))}
              rows={6}
              maxLength={MAX_DESCRIPTION_LENGTH}
              aria-invalid={touched.description && !descriptionValid}
              aria-describedby="dispute-description-help"
              data-testid="description-input"
            />
            <p id="dispute-description-help" className="form-help">
              {t('openDispute.fields.description.help', {
                min: MIN_DESCRIPTION_LENGTH,
                max: MAX_DESCRIPTION_LENGTH,
              })}
            </p>
            <p className="form-counter" data-testid="description-counter">
              {t('openDispute.fields.description.counter', {
                count: description.length,
                max: MAX_DESCRIPTION_LENGTH,
              })}
            </p>
            {touched.description && descriptionTooShort && (
              <p className="form-error" role="alert" data-testid="description-too-short">
                {t('openDispute.errors.descriptionTooShort', {
                  min: MIN_DESCRIPTION_LENGTH,
                })}
              </p>
            )}
            {touched.description && descriptionTooLong && (
              <p className="form-error" role="alert" data-testid="description-too-long">
                {t('openDispute.errors.descriptionTooLong', {
                  max: MAX_DESCRIPTION_LENGTH,
                })}
              </p>
            )}
          </div>

          <div className="form-field">
            <label htmlFor="dispute-evidence">
              {t('openDispute.fields.evidence.label')}
            </label>
            <AttachmentInput
              id="dispute-evidence"
              value={evidence}
              onChange={handleEvidenceChange}
              accept={ALLOWED_EVIDENCE_TYPES.join(',')}
              maxFiles={MAX_EVIDENCE_FILES}
              maxSize={MAX_EVIDENCE_SIZE_BYTES}
              data-testid="evidence-input"
            />
            <p className="form-help">
              {t('openDispute.fields.evidence.help', {
                maxFiles: MAX_EVIDENCE_FILES,
                maxSizeMb: Math.round(MAX_EVIDENCE_SIZE_BYTES / (1024 * 1024)),
              })}
            </p>
            {evidenceError && (
              <p className="form-error" role="alert" data-testid="evidence-error">
                {t(`openDispute.errors.evidence.${evidenceError}`)}
              </p>
            )}
          </div>

          {submitError && step === 'form' && (
            <div className="alert alert-error" role="alert" data-testid="submit-error">
              {t(`openDispute.errors.submit.${submitError}`)}
            </div>
          )}

          <div className="form-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isPastDeadline || insufficientBalance}
              data-testid="review-button"
            >
              {t('openDispute.actions.review')}
            </button>
            <Link to="/escrow" className="btn btn-secondary">
              {t('openDispute.actions.cancel')}
            </Link>
          </div>
        </form>
      )}

      {step === 'confirm' && (
        <form onSubmit={handleSubmit} noValidate data-testid="open-dispute-confirm">
          <h2>{t('openDispute.confirm.title')}</h2>
          <p>{t('openDispute.confirm.description')}</p>

          <dl className="open-dispute__review">
            <dt>{t('openDispute.fields.reason.label')}</dt>
            <dd data-testid="review-reason">
              {t(`openDispute.fields.reason.options.${reason}`)}
            </dd>

            <dt>{t('openDispute.fields.description.label')}</dt>
            <dd data-testid="review-description">{description.trim()}</dd>

            <dt>{t('openDispute.fields.evidence.label')}</dt>
            <dd data-testid="review-evidence">
              {evidence.length > 0
                ? evidence.map((file) => file.name).join(', ')
                : t('openDispute.confirm.noEvidence')}
            </dd>

            <dt>{t('openDispute.fee.title')}</dt>
            <dd data-testid="review-fee">
              {filingFee === null
                ? t('openDispute.fee.unknown')
                : t('openDispute.fee.amount', { amount: formatAmount(filingFee) })}
            </dd>
          </dl>

          <div className="form-field">
            <label htmlFor="dispute-pin">{t('openDispute.confirm.pinLabel')}</label>
            <input
              id="dispute-pin"
              name="pin"
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              aria-invalid={Boolean(pinError)}
              data-testid="pin-input"
            />
            <p className="form-help">{t('openDispute.confirm.pinHelp')}</p>
            {pinError && (
              <p className="form-error" role="alert" data-testid="pin-error">
                {t(`openDispute.errors.${pinError}`)}
              </p>
            )}
          </div>

          {submitError && (
            <div className="alert alert-error" role="alert" data-testid="submit-error">
              {t(`openDispute.errors.submit.${submitError}`)}
            </div>
          )}

          <div className="form-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting}
              data-testid="submit-button"
            >
              {submitting
                ? t('openDispute.actions.submitting')
                : t('openDispute.actions.submit')}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleBack}
              disabled={submitting}
              data-testid="back-button"
            >
              {t('openDispute.actions.back')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

export default OpenDispute;