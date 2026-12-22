import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../services/api';
import { useToast } from '../../components/ToastProvider';
import ConfirmDiffModal from '../../components/admin/ConfirmDiffModal';

const BPS_MAX = 10000;

const EMPTY_FORM = {
  corridor: '',
  feeType: 'percentage',
  bps: '',
  flatAmount: '',
  minFee: '',
  maxFee: '',
  effectiveFrom: '',
  notes: '',
};

function toNumber(value) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function formatBps(bps) {
  const n = toNumber(bps);
  if (n === null) return '—';
  return `${(n / 100).toFixed(2)}% (${n} bps)`;
}

function formatAmount(value, currency = 'USD') {
  const n = toNumber(value);
  if (n === null) return '—';
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString();
}

function isFutureDate(value) {
  if (!value) return false;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return false;
  return d.getTime() > Date.now();
}

function validateForm(form) {
  const errors = {};
  if (!form.corridor || !form.corridor.trim()) {
    errors.corridor = 'Corridor is required.';
  }

  if (form.feeType === 'percentage') {
    const bps = toNumber(form.bps);
    if (bps === null) {
      errors.bps = 'Basis points are required.';
    } else if (bps < 0 || bps > BPS_MAX) {
      errors.bps = `Basis points must be between 0 and ${BPS_MAX}.`;
    }
  } else {
    const flat = toNumber(form.flatAmount);
    if (flat === null) {
      errors.flatAmount = 'Flat amount is required.';
    } else if (flat < 0) {
      errors.flatAmount = 'Flat amount cannot be negative.';
    }
  }

  if (form.minFee !== '') {
    const min = toNumber(form.minFee);
    if (min === null || min < 0) errors.minFee = 'Minimum fee must be a non-negative number.';
  }
  if (form.maxFee !== '') {
    const max = toNumber(form.maxFee);
    if (max === null || max < 0) errors.maxFee = 'Maximum fee must be a non-negative number.';
  }
  const min = toNumber(form.minFee);
  const max = toNumber(form.maxFee);
  if (min !== null && max !== null && min > max) {
    errors.maxFee = 'Maximum fee must be greater than or equal to minimum fee.';
  }

  if (!form.effectiveFrom) {
    errors.effectiveFrom = 'Effective date is required.';
  } else if (!isFutureDate(form.effectiveFrom)) {
    errors.effectiveFrom = 'Effective date must be in the future.';
  }

  return errors;
}

function buildPayload(form) {
  const payload = {
    corridor: form.corridor.trim(),
    feeType: form.feeType,
    effectiveFrom: new Date(form.effectiveFrom).toISOString(),
  };
  if (form.feeType === 'percentage') {
    payload.bps = toNumber(form.bps);
  } else {
    payload.flatAmount = toNumber(form.flatAmount);
  }
  const min = toNumber(form.minFee);
  const max = toNumber(form.maxFee);
  if (min !== null) payload.minFee = min;
  if (max !== null) payload.maxFee = max;
  if (form.notes && form.notes.trim()) payload.notes = form.notes.trim();
  return payload;
}

function diffRows(before, after) {
  const keys = new Set([
    ...Object.keys(before || {}),
    ...Object.keys(after || {}),
  ]);
  const rows = [];
  keys.forEach((key) => {
    const prev = before ? before[key] : undefined;
    const next = after ? after[key] : undefined;
    if (JSON.stringify(prev) !== JSON.stringify(next)) {
      rows.push({ field: key, before: prev, after: next });
    }
  });
  return rows;
}

function HistoryDiff({ entries }) {
  if (!entries || entries.length === 0) {
    return <p className="admin-empty">No fee configuration history available.</p>;
  }
  return (
    <div className="admin-history">
      {entries.map((entry, idx) => {
        const rows = diffRows(entry.previous || entry.before, entry.current || entry.after || entry);
        return (
          <div className="admin-history-entry" key={entry.id || entry.createdAt || idx}>
            <div className="admin-history-meta">
              <strong>{entry.corridor || entry.configId || `Change #${idx + 1}`}</strong>
              <span>{formatDate(entry.createdAt || entry.changedAt || entry.effectiveFrom)}</span>
              {entry.changedBy && <span>by {entry.changedBy}</span>}
            </div>
            {rows.length === 0 ? (
              <p className="admin-empty">No field differences recorded.</p>
            ) : (
              <table className="admin-table admin-diff-table">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Before</th>
                    <th>After</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.field}>
                      <td>{row.field}</td>
                      <td className="diff-before">{row.before === undefined ? '—' : String(row.before)}</td>
                      <td className="diff-after">{row.after === undefined ? '—' : String(row.after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function AdminFees() {
  const { pushToast } = useToast();

  const [configs, setConfigs] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState(null);

  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [sampleAmount, setSampleAmount] = useState('100');
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(null);

  const [pendingConfirm, setPendingConfirm] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const loadConfigs = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.get('/admin/fee-configs');
      const data = res?.data ?? res;
      const list = Array.isArray(data) ? data : data?.configs || data?.items || [];
      setConfigs(list);
    } catch (err) {
      setLoadError(err?.message || 'Failed to load fee configurations.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await api.get('/admin/fee-configs/history');
      const data = res?.data ?? res;
      const list = Array.isArray(data) ? data : data?.history || data?.items || [];
      setHistory(list);
    } catch (err) {
      setHistoryError(err?.message || 'Failed to load fee configuration history.');
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfigs();
    loadHistory();
  }, [loadConfigs, loadHistory]);

  const currentConfigs = useMemo(
    () => configs.filter((c) => c.status !== 'scheduled' && !c.scheduled),
    [configs],
  );
  const scheduledConfigs = useMemo(
    () => configs.filter((c) => c.status === 'scheduled' || c.scheduled),
    [configs],
  );

  const handleFieldChange = (field) => (e) => {
    const value = e.target.value;
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handlePreview = async () => {
    const amount = toNumber(sampleAmount);
    if (amount === null || amount <= 0) {
      setPreviewError('Enter a positive sample amount.');
      setPreview(null);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const payload = {
        ...buildPayload(form),
        amount,
      };
      const res = await api.post('/admin/fee-configs/preview', payload);
      const data = res?.data ?? res;
      setPreview(data);
    } catch (err) {
      setPreview(null);
      setPreviewError(err?.message || 'Failed to compute fee preview.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const validation = validateForm(form);
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      pushToast({ type: 'error', message: 'Please fix the highlighted fields.' });
      return;
    }
    const payload = buildPayload(form);
    setPendingConfirm({
      title: 'Create fee configuration',
      description: 'Review the new fee configuration before saving.',
      before: null,
      after: payload,
      confirmLabel: 'Create configuration',
      onConfirm: async () => {
        setSubmitting(true);
        try {
          await api.post('/admin/fee-configs', payload);
          pushToast({ type: 'success', message: 'Fee configuration created.' });
          setForm(EMPTY_FORM);
          setPreview(null);
          setPendingConfirm(null);
          await Promise.all([loadConfigs(), loadHistory()]);
        } catch (err) {
          pushToast({ type: 'error', message: err?.message || 'Failed to create fee configuration.' });
        } finally {
          setSubmitting(false);
        }
      },
    });
  };

  const handleActivate = (config) => {
    setPendingConfirm({
      title: 'Activate fee configuration',
      description: 'This will make the configuration active immediately.',
      before: { status: config.status || 'scheduled' },
      after: { status: 'active' },
      confirmLabel: 'Activate',
      onConfirm: async () => {
        setSubmitting(true);
        try {
          await api.post(`/admin/fee-configs/${config.id}/activate`, {});
          pushToast({ type: 'success', message: 'Fee configuration activated.' });
          setPendingConfirm(null);
          await Promise.all([loadConfigs(), loadHistory()]);
        } catch (err) {
          pushToast({ type: 'error', message: err?.message || 'Failed to activate configuration.' });
        } finally {
          setSubmitting(false);
        }
      },
    });
  };

  return (
    <div className="admin-fees">
      <header className="admin-section-header">
        <div>
          <h1>Fee configuration</h1>
          <p className="admin-subtitle">
            Manage current and scheduled fee configurations, review history, and preview fees on sample amounts.
          </p>
        </div>
        <nav className="admin-subnav" aria-label="Admin sections">
          <Link to="/admin">Overview</Link>
          <Link to="/admin/kyc">KYC</Link>
          <Link to="/admin/fees" aria-current="page">Fees</Link>
          <Link to="/admin/fraud-rules">Fraud rules</Link>
          <Link to="/admin/aml">AML</Link>
          <Link to="/admin/corridors">Corridors</Link>
          <Link to="/admin/monitoring">Monitoring cases</Link>
          <Link to="/admin/audit-logs">Audit log</Link>
          <Link to="/admin/geo-denials">Geo denials</Link>
          <Link to="/admin/support">Support</Link>
        </nav>
      </header>

      <section className="admin-card">
        <div className="admin-card-header">
          <h2>Current configurations</h2>
          <button type="button" className="btn btn-secondary" onClick={loadConfigs} disabled={loading}>
            Refresh
          </button>
        </div>
        {loading ? (
          <p className="admin-loading">Loading fee configurations…</p>
        ) : loadError ? (
          <p className="admin-error" role="alert">{loadError}</p>
        ) : currentConfigs.length === 0 ? (
          <p className="admin-empty">No active fee configurations.</p>
        ) : (
          <table className="admin-table">
            <thead>
              <tr>
                <th>Corridor</th>
                <th>Type</th>
                <th>Rate</th>
                <th>Min / Max</th>
                <th>Effective from</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {currentConfigs.map((c) => (
                <tr key={c.id}>
                  <td>{c.corridor}</td>
                  <td>{c.feeType || 'percentage'}</td>
                  <td>{c.feeType === 'flat' ? formatAmount(c.flatAmount, c.currency) : formatBps(c.bps)}</td>
                  <td>
                    {formatAmount(c.minFee, c.currency)} / {formatAmount(c.maxFee, c.currency)}
                  </td>
                  <td>{formatDate(c.effectiveFrom)}</td>
                  <td>{c.status || 'active'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="admin-card">
        <div className="admin-card-header">
          <h2>Scheduled configurations</h2>
        </div>
        {loading ? (
          <p className="admin-loading">Loading…</p>
        ) : scheduledConfigs.length === 0 ? (
          <p className="admin-empty">No scheduled fee configurations.</p>
        ) : (
          <table className="admin-table">
            <thead>
              <tr>
                <th>Corridor</th>
                <th>Type</th>
                <th>Rate</th>
                <th>Effective from</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {scheduledConfigs.map((c) => (
                <tr key={c.id}>
                  <td>{c.corridor}</td>
                  <td>{c.feeType || 'percentage'}</td>
                  <td>{c.feeType === 'flat' ? formatAmount(c.flatAmount, c.currency) : formatBps(c.bps)}</td>
                  <td>{formatDate(c.effectiveFrom)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleActivate(c)}
                      disabled={submitting}
                    >
                      Activate now
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="admin-card">
        <div className="admin-card-header">
          <h2>Create or schedule configuration</h2>
        </div>
        <form className="admin-form" onSubmit={handleSubmit} noValidate>
          <div className="form-row">
            <label htmlFor="fee-corridor">Corridor</label>
            <input
              id="fee-corridor"
              type="text"
              value={form.corridor}
              onChange={handleFieldChange('corridor')}
              placeholder="e.g. USD-NGN"
              aria-invalid={Boolean(errors.corridor)}
            />
            {errors.corridor && <span className="field-error">{errors.corridor}</span>}
          </div>

          <div className="form-row">
            <label htmlFor="fee-type">Fee type</label>
            <select id="fee-type" value={form.feeType} onChange={handleFieldChange('feeType')}>
              <option value="percentage">Percentage (bps)</option>
              <option value="flat">Flat amount</option>
            </select>
          </div>

          {form.feeType === 'percentage' ? (
            <div className="form-row">
              <label htmlFor="fee-bps">Basis points (0–{BPS_MAX})</label>
              <input
                id="fee-bps"
                type="number"
                min="0"
                max={BPS_MAX}
                step="1"
                value={form.bps}
                onChange={handleFieldChange('bps')}
                aria-invalid={Boolean(errors.bps)}
              />
              {errors.bps && <span className="field-error">{errors.bps}</span>}
            </div>
          ) : (
            <div className="form-row">
              <label htmlFor="fee-flat">Flat amount</label>
              <input
                id="fee-flat"
                type="number"
                min="0"
                step="0.01"
                value={form.flatAmount}
                onChange={handleFieldChange('flatAmount')}
                aria-invalid={Boolean(errors.flatAmount)}
              />
              {errors.flatAmount && <span className="field-error">{errors.flatAmount}</span>}
            </div>
          )}

          <div className="form-row">
            <label htmlFor="fee-min">Minimum fee</label>
            <input
              id="fee-min"
              type="number"
              min="0"
              step="0.01"
              value={form.minFee}
              onChange={handleFieldChange('minFee')}
              aria-invalid={Boolean(errors.minFee)}
            />
            {errors.minFee && <span className="field-error">{errors.minFee}</span>}
          </div>

          <div className="form-row">
            <label htmlFor="fee-max">Maximum fee</label>
            <input
              id="fee-max"
              type="number"
              min="0"
              step="0.01"
              value={form.maxFee}
              onChange={handleFieldChange('maxFee')}
              aria-invalid={Boolean(errors.maxFee)}
            />
            {errors.maxFee && <span className="field-error">{errors.maxFee}</span>}
          </div>

          <div className="form-row">
            <label htmlFor="fee-effective">Effective from (future)</label>
            <input
              id="fee-effective"
              type="datetime-local"
              value={form.effectiveFrom}
              onChange={handleFieldChange('effectiveFrom')}
              aria-invalid={Boolean(errors.effectiveFrom)}
            />
            {errors.effectiveFrom && <span className="field-error">{errors.effectiveFrom}</span>}
          </div>

          <div className="form-row">
            <label htmlFor="fee-notes">Notes</label>
            <textarea
              id="fee-notes"
              value={form.notes}
              onChange={handleFieldChange('notes')}
              rows={2}
            />
          </div>

          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Saving…' : 'Create configuration'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setForm(EMPTY_FORM);
                setErrors({});
                setPreview(null);
                setPreviewError(null);
              }}
              disabled={submitting}
            >
              Reset
            </button>
          </div>
        </form>
      </section>

      <section className="admin-card">
        <div className="admin-card-header">
          <h2>Fee preview</h2>
        </div>
        <div className="form-row">
          <label htmlFor="fee-sample">Sample amount</label>
          <input
            id="fee-sample"
            type="number"
            min="0"
            step="0.01"
            value={sampleAmount}
            onChange={(e) => setSampleAmount(e.target.value)}
          />
        </div>
        <div className="form-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handlePreview}
            disabled={previewLoading}
          >
            {previewLoading ? 'Calculating…' : 'Preview fee'}
          </button>
        </div>
        {previewError && <p className="admin-error" role="alert">{previewError}</p>}
        {preview && (
          <div className="fee-preview-result">
            <p>
              Fee on {formatAmount(preview.amount ?? sampleAmount, preview.currency)}:{' '}
              <strong>{formatAmount(preview.fee ?? preview.feeAmount, preview.currency)}</strong>
            </p>
            {preview.total !== undefined && (
              <p>Total: <strong>{formatAmount(preview.total, preview.currency)}</strong></p>
            )}
          </div>
        )}
      </section>

      <section className="admin-card">
        <div className="admin-card-header">
          <h2>Configuration history</h2>
          <button type="button" className="btn btn-secondary" onClick={loadHistory} disabled={historyLoading}>
            Refresh
          </button>
        </div>
        {historyLoading ? (
          <p className="admin-loading">Loading history…</p>
        ) : historyError ? (
          <p className="admin-error" role="alert">{historyError}</p>
        ) : (
          <HistoryDiff entries={history} />
        )}
      </section>

      {pendingConfirm && (
        <ConfirmDiffModal
          title={pendingConfirm.title}
          description={pendingConfirm.description}
          before={pendingConfirm.before}
          after={pendingConfirm.after}
          confirmLabel={pendingConfirm.confirmLabel}
          loading={submitting}
          onConfirm={pendingConfirm.onConfirm}
          onCancel={() => setPendingConfirm(null)}
        />
      )}
    </div>
  );
}