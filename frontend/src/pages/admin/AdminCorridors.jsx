import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../services/api';

const ISO_ALPHA2 = /^[A-Z]{2}$/;
const ALLOWED_ASSETS = ['XLM', 'USDC', 'EURC', 'BTC', 'ETH'];

const EMPTY_FORM = {
  sourceCountry: '',
  destinationCountry: '',
  asset: 'USDC',
  kycTier: '1',
  minAmount: '',
  maxAmount: '',
  enabled: true,
};

function normalizeCorridor(corridor) {
  return {
    id: corridor.id ?? corridor.corridorId ?? `${corridor.sourceCountry}-${corridor.destinationCountry}-${corridor.asset}`,
    sourceCountry: (corridor.sourceCountry || corridor.fromCountry || '').toUpperCase(),
    destinationCountry: (corridor.destinationCountry || corridor.toCountry || '').toUpperCase(),
    asset: (corridor.asset || corridor.assetCode || '').toUpperCase(),
    kycTier: String(corridor.kycTier ?? corridor.requiredKycTier ?? '1'),
    minAmount: corridor.minAmount != null ? String(corridor.minAmount) : '',
    maxAmount: corridor.maxAmount != null ? String(corridor.maxAmount) : '',
    enabled: corridor.enabled !== false && corridor.active !== false,
  };
}

function validateCorridor(form) {
  const errors = {};
  const source = (form.sourceCountry || '').trim().toUpperCase();
  const destination = (form.destinationCountry || '').trim().toUpperCase();
  const asset = (form.asset || '').trim().toUpperCase();
  const kycTier = String(form.kycTier ?? '').trim();

  if (!ISO_ALPHA2.test(source)) {
    errors.sourceCountry = 'Source country must be a 2-letter ISO alpha-2 code (e.g. US).';
  }
  if (!ISO_ALPHA2.test(destination)) {
    errors.destinationCountry = 'Destination country must be a 2-letter ISO alpha-2 code (e.g. NG).';
  }
  if (ISO_ALPHA2.test(source) && ISO_ALPHA2.test(destination) && source === destination) {
    errors.destinationCountry = 'Destination country must differ from source country.';
  }
  if (!ALLOWED_ASSETS.includes(asset)) {
    errors.asset = `Asset must be one of: ${ALLOWED_ASSETS.join(', ')}.`;
  }
  if (!/^\d+$/.test(kycTier) || Number(kycTier) < 0 || Number(kycTier) > 3) {
    errors.kycTier = 'KYC tier must be an integer between 0 and 3.';
  }
  if (form.minAmount !== '' && (Number.isNaN(Number(form.minAmount)) || Number(form.minAmount) < 0)) {
    errors.minAmount = 'Minimum amount must be a non-negative number.';
  }
  if (form.maxAmount !== '' && (Number.isNaN(Number(form.maxAmount)) || Number(form.maxAmount) < 0)) {
    errors.maxAmount = 'Maximum amount must be a non-negative number.';
  }
  if (
    form.minAmount !== '' &&
    form.maxAmount !== '' &&
    !Number.isNaN(Number(form.minAmount)) &&
    !Number.isNaN(Number(form.maxAmount)) &&
    Number(form.minAmount) > Number(form.maxAmount)
  ) {
    errors.maxAmount = 'Maximum amount must be greater than or equal to minimum amount.';
  }
  return errors;
}

function buildDiff(before, after) {
  const fields = [
    ['sourceCountry', 'Source country'],
    ['destinationCountry', 'Destination country'],
    ['asset', 'Asset'],
    ['kycTier', 'KYC tier'],
    ['minAmount', 'Min amount'],
    ['maxAmount', 'Max amount'],
    ['enabled', 'Enabled'],
  ];
  return fields
    .filter(([key]) => String(before[key] ?? '') !== String(after[key] ?? ''))
    .map(([key, label]) => ({
      key,
      label,
      before: before[key] === '' || before[key] == null ? '—' : String(before[key]),
      after: after[key] === '' || after[key] == null ? '—' : String(after[key]),
    }));
}

function Toast({ toast, onDismiss }) {
  if (!toast) return null;
  return (
    <div
      role="status"
      className={`admin-toast admin-toast--${toast.type}`}
      style={{
        position: 'fixed',
        right: 24,
        bottom: 24,
        padding: '12px 16px',
        borderRadius: 8,
        color: '#fff',
        background: toast.type === 'error' ? '#b42318' : '#067647',
        boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
        zIndex: 1000,
      }}
    >
      <span>{toast.message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        style={{ marginLeft: 12, background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer' }}
      >
        ×
      </button>
    </div>
  );
}

function ConfirmModal({ open, title, diff, busy, onCancel, onConfirm }) {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 900,
      }}
    >
      <div style={{ background: '#fff', borderRadius: 10, padding: 24, width: 'min(560px, 92vw)' }}>
        <h2 style={{ marginTop: 0 }}>{title}</h2>
        {diff.length === 0 ? (
          <p>No changes detected.</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 16 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>Field</th>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>Before</th>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>After</th>
              </tr>
            </thead>
            <tbody>
              {diff.map((row) => (
                <tr key={row.key}>
                  <td style={{ padding: '6px 8px', fontWeight: 600 }}>{row.label}</td>
                  <td style={{ padding: '6px 8px', color: '#b42318' }}>{row.before}</td>
                  <td style={{ padding: '6px 8px', color: '#067647' }}>{row.after}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" onClick={onConfirm} disabled={busy || diff.length === 0}>
            {busy ? 'Saving…' : 'Confirm update'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AdminCorridors() {
  const [corridors, setCorridors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((type, message) => {
    setToast({ type, message });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadCorridors = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await api.get('/admin/corridors');
      const data = response?.data ?? response;
      const list = Array.isArray(data) ? data : data?.corridors ?? data?.items ?? [];
      setCorridors(list.map(normalizeCorridor));
    } catch (err) {
      setLoadError(err?.message || 'Failed to load corridors.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCorridors();
  }, [loadCorridors]);

  const editingCorridor = useMemo(
    () => corridors.find((c) => c.id === editingId) || null,
    [corridors, editingId],
  );

  const startEdit = (corridor) => {
    setEditingId(corridor.id);
    setForm({
      sourceCountry: corridor.sourceCountry,
      destinationCountry: corridor.destinationCountry,
      asset: corridor.asset,
      kycTier: corridor.kycTier,
      minAmount: corridor.minAmount,
      maxAmount: corridor.maxAmount,
      enabled: corridor.enabled,
    });
    setErrors({});
  };

  const cancelEdit = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setErrors({});
    setConfirmOpen(false);
  };

  const handleChange = (field) => (event) => {
    const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    const validation = validateCorridor(form);
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      showToast('error', 'Please fix the highlighted validation errors.');
      return;
    }
    setConfirmOpen(true);
  };

  const pendingUpdate = useMemo(() => {
    if (!editingCorridor) return null;
    const normalized = {
      sourceCountry: form.sourceCountry.trim().toUpperCase(),
      destinationCountry: form.destinationCountry.trim().toUpperCase(),
      asset: form.asset.trim().toUpperCase(),
      kycTier: String(form.kycTier).trim(),
      minAmount: form.minAmount === '' ? '' : String(Number(form.minAmount)),
      maxAmount: form.maxAmount === '' ? '' : String(Number(form.maxAmount)),
      enabled: Boolean(form.enabled),
    };
    return normalized;
  }, [editingCorridor, form]);

  const diff = useMemo(() => {
    if (!editingCorridor || !pendingUpdate) return [];
    return buildDiff(editingCorridor, pendingUpdate);
  }, [editingCorridor, pendingUpdate]);

  const confirmUpdate = async () => {
    if (!editingCorridor || !pendingUpdate) return;
    setSaving(true);
    try {
      const payload = {
        sourceCountry: pendingUpdate.sourceCountry,
        destinationCountry: pendingUpdate.destinationCountry,
        asset: pendingUpdate.asset,
        kycTier: Number(pendingUpdate.kycTier),
        minAmount: pendingUpdate.minAmount === '' ? null : Number(pendingUpdate.minAmount),
        maxAmount: pendingUpdate.maxAmount === '' ? null : Number(pendingUpdate.maxAmount),
        enabled: pendingUpdate.enabled,
      };
      const response = await api.put(`/admin/corridors/${encodeURIComponent(editingCorridor.id)}`, payload);
      const updated = response?.data ?? response;
      const normalized = normalizeCorridor({
        ...editingCorridor,
        ...payload,
        ...(updated && typeof updated === 'object' ? updated : {}),
      });
      setCorridors((prev) => prev.map((c) => (c.id === editingCorridor.id ? normalized : c)));
      setConfirmOpen(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      showToast('success', 'Corridor updated successfully.');
    } catch (err) {
      showToast('error', err?.message || 'Failed to update corridor.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-corridors">
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0 }}>Corridors</h1>
          <p style={{ margin: '4px 0 0', color: '#667085' }}>
            Manage supported payment corridors, assets and required KYC tiers.
          </p>
        </div>
        <Link to="/admin">Back to overview</Link>
      </header>

      {loading && <p>Loading corridors…</p>}

      {!loading && loadError && (
        <div role="alert" style={{ padding: 12, background: '#fef3f2', borderRadius: 8, marginBottom: 16 }}>
          <p style={{ margin: 0 }}>{loadError}</p>
          <button type="button" onClick={loadCorridors} style={{ marginTop: 8 }}>
            Retry
          </button>
        </div>
      )}

      {!loading && !loadError && (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', padding: 8 }}>Source</th>
              <th style={{ textAlign: 'left', padding: 8 }}>Destination</th>
              <th style={{ textAlign: 'left', padding: 8 }}>Asset</th>
              <th style={{ textAlign: 'left', padding: 8 }}>KYC tier</th>
              <th style={{ textAlign: 'left', padding: 8 }}>Min</th>
              <th style={{ textAlign: 'left', padding: 8 }}>Max</th>
              <th style={{ textAlign: 'left', padding: 8 }}>Status</th>
              <th style={{ textAlign: 'left', padding: 8 }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {corridors.length === 0 && (
              <tr>
                <td colSpan={8} style={{ padding: 16, textAlign: 'center', color: '#667085' }}>
                  No corridors configured.
                </td>
              </tr>
            )}
            {corridors.map((corridor) => (
              <tr key={corridor.id} style={{ borderTop: '1px solid #eaecf0' }}>
                <td style={{ padding: 8 }}>{corridor.sourceCountry}</td>
                <td style={{ padding: 8 }}>{corridor.destinationCountry}</td>
                <td style={{ padding: 8 }}>{corridor.asset}</td>
                <td style={{ padding: 8 }}>{corridor.kycTier}</td>
                <td style={{ padding: 8 }}>{corridor.minAmount || '—'}</td>
                <td style={{ padding: 8 }}>{corridor.maxAmount || '—'}</td>
                <td style={{ padding: 8 }}>{corridor.enabled ? 'Enabled' : 'Disabled'}</td>
                <td style={{ padding: 8 }}>
                  <button type="button" onClick={() => startEdit(corridor)}>
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editingCorridor && (
        <section style={{ marginTop: 24, padding: 16, border: '1px solid #eaecf0', borderRadius: 8 }}>
          <h2 style={{ marginTop: 0 }}>Edit corridor</h2>
          <form onSubmit={handleSubmit} noValidate>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
              <label>
                Source country (ISO alpha-2)
                <input
                  type="text"
                  value={form.sourceCountry}
                  onChange={handleChange('sourceCountry')}
                  maxLength={2}
                  aria-invalid={Boolean(errors.sourceCountry)}
                />
                {errors.sourceCountry && <span style={{ color: '#b42318', display: 'block' }}>{errors.sourceCountry}</span>}
              </label>
              <label>
                Destination country (ISO alpha-2)
                <input
                  type="text"
                  value={form.destinationCountry}
                  onChange={handleChange('destinationCountry')}
                  maxLength={2}
                  aria-invalid={Boolean(errors.destinationCountry)}
                />
                {errors.destinationCountry && (
                  <span style={{ color: '#b42318', display: 'block' }}>{errors.destinationCountry}</span>
                )}
              </label>
              <label>
                Asset
                <select value={form.asset} onChange={handleChange('asset')} aria-invalid={Boolean(errors.asset)}>
                  {ALLOWED_ASSETS.map((asset) => (
                    <option key={asset} value={asset}>
                      {asset}
                    </option>
                  ))}
                </select>
                {errors.asset && <span style={{ color: '#b42318', display: 'block' }}>{errors.asset}</span>}
              </label>
              <label>
                Required KYC tier
                <input
                  type="number"
                  min={0}
                  max={3}
                  step={1}
                  value={form.kycTier}
                  onChange={handleChange('kycTier')}
                  aria-invalid={Boolean(errors.kycTier)}
                />
                {errors.kycTier && <span style={{ color: '#b42318', display: 'block' }}>{errors.kycTier}</span>}
              </label>
              <label>
                Min amount
                <input
                  type="number"
                  min={0}
                  value={form.minAmount}
                  onChange={handleChange('minAmount')}
                  aria-invalid={Boolean(errors.minAmount)}
                />
                {errors.minAmount && <span style={{ color: '#b42318', display: 'block' }}>{errors.minAmount}</span>}
              </label>
              <label>
                Max amount
                <input
                  type="number"
                  min={0}
                  value={form.maxAmount}
                  onChange={handleChange('maxAmount')}
                  aria-invalid={Boolean(errors.maxAmount)}
                />
                {errors.maxAmount && <span style={{ color: '#b42318', display: 'block' }}>{errors.maxAmount}</span>}
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input type="checkbox" checked={form.enabled} onChange={handleChange('enabled')} />
                Enabled
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button type="submit">Review changes</button>
              <button type="button" onClick={cancelEdit}>
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      <ConfirmModal
        open={confirmOpen}
        title="Confirm corridor update"
        diff={diff}
        busy={saving}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={confirmUpdate}
      />

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}