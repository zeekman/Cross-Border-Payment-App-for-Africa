import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../services/api';
import { useToast } from '../../context/ToastContext';
import ConfirmDiffModal from '../../components/admin/ConfirmDiffModal';
import AdminSectionNav from '../../components/admin/AdminSectionNav';

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'pending', label: 'Pending' },
  { value: 'expired', label: 'Expired' },
  { value: 'revoked', label: 'Revoked' },
];

const OVERRIDE_ACTIONS = [
  {
    key: 'approve',
    label: 'Approve',
    description: 'Approve this AML override so it takes effect immediately.',
    tone: 'primary',
    method: 'post',
    path: (id) => `/admin/aml/overrides/${encodeURIComponent(id)}/approve`,
  },
  {
    key: 'revoke',
    label: 'Revoke',
    description: 'Revoke this AML override. It will no longer apply to new transactions.',
    tone: 'danger',
    method: 'post',
    path: (id) => `/admin/aml/overrides/${encodeURIComponent(id)}/revoke`,
  },
  {
    key: 'extend',
    label: 'Extend',
    description: 'Extend the expiry of this AML override by 30 days.',
    tone: 'secondary',
    method: 'post',
    path: (id) => `/admin/aml/overrides/${encodeURIComponent(id)}/extend`,
    body: () => ({ days: 30 }),
  },
];

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString();
}

function normalizeList(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.overrides)) return payload.overrides;
  if (Array.isArray(payload.items)) return payload.items;
  return [];
}

function overrideId(override) {
  return override?.id ?? override?.overrideId ?? override?._id ?? '';
}

function overrideStatus(override) {
  return String(override?.status ?? override?.state ?? 'unknown').toLowerCase();
}

function buildDiff(override, action) {
  const id = overrideId(override);
  const rows = [
    { label: 'Override ID', before: id || '—', after: id || '—' },
    { label: 'Status', before: overrideStatus(override), after: action.key === 'approve' ? 'active' : action.key === 'revoke' ? 'revoked' : overrideStatus(override) },
  ];

  if (action.key === 'extend') {
    const currentExpiry = override?.expiresAt ?? override?.expiry ?? null;
    const base = currentExpiry ? new Date(currentExpiry) : new Date();
    const next = new Date(base.getTime() + 30 * 24 * 60 * 60 * 1000);
    rows.push({
      label: 'Expires at',
      before: formatDate(currentExpiry),
      after: formatDate(next.toISOString()),
    });
  }

  return rows;
}

export default function AdminAml() {
  const { addToast } = useToast();
  const [overrides, setOverrides] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [pendingAction, setPendingAction] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const loadOverrides = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = {};
      if (statusFilter) params.status = statusFilter;
      const response = await api.get('/admin/aml/overrides', { params });
      setOverrides(normalizeList(response?.data ?? response));
    } catch (err) {
      const message = err?.response?.data?.message || err?.message || 'Failed to load AML overrides';
      setError(message);
      addToast({ type: 'error', message });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, addToast]);

  useEffect(() => {
    loadOverrides();
  }, [loadOverrides]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return overrides;
    return overrides.filter((item) => {
      const haystack = [
        overrideId(item),
        item?.subject ?? item?.subjectId ?? item?.userId ?? '',
        item?.reason ?? item?.note ?? '',
        item?.rule ?? item?.type ?? '',
        overrideStatus(item),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [overrides, search]);

  const openAction = (override, action) => {
    setPendingAction({ override, action });
  };

  const closeAction = () => {
    if (submitting) return;
    setPendingAction(null);
  };

  const confirmAction = async () => {
    if (!pendingAction) return;
    const { override, action } = pendingAction;
    const id = overrideId(override);
    setSubmitting(true);
    try {
      const body = typeof action.body === 'function' ? action.body(override) : action.body;
      await api.request({
        method: action.method,
        url: action.path(id),
        data: body,
      });
      addToast({ type: 'success', message: `AML override ${action.label.toLowerCase()}d successfully` });
      setPendingAction(null);
      await loadOverrides();
    } catch (err) {
      const message = err?.response?.data?.message || err?.message || `Failed to ${action.label.toLowerCase()} override`;
      addToast({ type: 'error', message });
    } finally {
      setSubmitting(false);
    }
  };

  const diffRows = pendingAction ? buildDiff(pendingAction.override, pendingAction.action) : [];

  return (
    <div className="admin-page admin-aml">
      <AdminSectionNav active="aml" />

      <header className="admin-page__header">
        <div>
          <h1>AML Overrides</h1>
          <p className="admin-page__subtitle">
            Review and manage anti-money-laundering overrides. Every action is audited.
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={loadOverrides} disabled={loading}>
          Refresh
        </button>
      </header>

      <div className="admin-toolbar">
        <label className="admin-toolbar__field">
          <span>Status</span>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            {STATUS_FILTERS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="admin-toolbar__field admin-toolbar__field--grow">
          <span>Search</span>
          <input
            type="search"
            value={search}
            placeholder="Search by ID, subject, reason…"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>

      {loading && <div className="admin-state admin-state--loading">Loading AML overrides…</div>}

      {!loading && error && (
        <div className="admin-state admin-state--error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-secondary" onClick={loadOverrides}>
            Retry
          </button>
        </div>
      )}

      {!loading && !error && filtered.length === 0 && (
        <div className="admin-state admin-state--empty">No AML overrides found.</div>
      )}

      {!loading && !error && filtered.length > 0 && (
        <div className="admin-table-wrapper">
          <table className="admin-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Subject</th>
                <th>Type</th>
                <th>Status</th>
                <th>Reason</th>
                <th>Expires</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((override) => {
                const id = overrideId(override);
                const status = overrideStatus(override);
                return (
                  <tr key={id || JSON.stringify(override)}>
                    <td className="admin-table__mono">{id || '—'}</td>
                    <td>{override?.subject ?? override?.subjectId ?? override?.userId ?? '—'}</td>
                    <td>{override?.type ?? override?.rule ?? '—'}</td>
                    <td>
                      <span className={`badge badge--${status}`}>{status}</span>
                    </td>
                    <td className="admin-table__truncate" title={override?.reason ?? override?.note ?? ''}>
                      {override?.reason ?? override?.note ?? '—'}
                    </td>
                    <td>{formatDate(override?.expiresAt ?? override?.expiry)}</td>
                    <td>
                      <div className="admin-table__actions">
                        {OVERRIDE_ACTIONS.map((action) => {
                          const disabled =
                            (action.key === 'approve' && status === 'active') ||
                            (action.key === 'revoke' && status === 'revoked');
                          return (
                            <button
                              key={action.key}
                              type="button"
                              className={`btn btn-sm btn-${action.tone}`}
                              disabled={disabled}
                              onClick={() => openAction(override, action)}
                            >
                              {action.label}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <footer className="admin-page__footer">
        <Link to="/admin/overview" className="link">
          Back to overview
        </Link>
      </footer>

      {pendingAction && (
        <ConfirmDiffModal
          title={`${pendingAction.action.label} AML override`}
          description={pendingAction.action.description}
          rows={diffRows}
          confirmLabel={pendingAction.action.label}
          confirmTone={pendingAction.action.tone}
          submitting={submitting}
          onConfirm={confirmAction}
          onCancel={closeAction}
        />
      )}
    </div>
  );
}