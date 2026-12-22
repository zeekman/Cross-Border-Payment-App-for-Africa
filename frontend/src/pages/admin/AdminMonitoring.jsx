import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../services/api';
import { useToast } from '../../components/ToastProvider';
import ConfirmDialog from '../../components/ConfirmDialog';
import './AdminMonitoring.css';

const PAGE_SIZE = 20;

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'open', label: 'Open' },
  { value: 'in_review', label: 'In review' },
  { value: 'escalated', label: 'Escalated' },
  { value: 'closed', label: 'Closed' },
];

const DISPOSITION_OPTIONS = [
  { value: '', label: 'All dispositions' },
  { value: 'pending', label: 'Pending' },
  { value: 'true_positive', label: 'True positive' },
  { value: 'false_positive', label: 'False positive' },
  { value: 'escalated', label: 'Escalated' },
];

const SEVERITY_OPTIONS = [
  { value: '', label: 'All severities' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'critical', label: 'Critical' },
];

const CASE_STATUSES = ['open', 'in_review', 'escalated', 'closed'];
const CASE_DISPOSITIONS = ['pending', 'true_positive', 'false_positive', 'escalated'];

function formatDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString();
}

function formatSla(caseItem) {
  if (!caseItem) return '—';
  if (caseItem.slaBreached) return 'Breached';
  if (caseItem.slaDueAt) {
    const due = new Date(caseItem.slaDueAt).getTime();
    if (!Number.isNaN(due)) {
      const diffMs = due - Date.now();
      if (diffMs <= 0) return 'Overdue';
      const hours = Math.floor(diffMs / 3600000);
      const mins = Math.floor((diffMs % 3600000) / 60000);
      return `${hours}h ${mins}m remaining`;
    }
  }
  if (caseItem.slaStatus) return String(caseItem.slaStatus);
  return '—';
}

function humanize(value) {
  if (!value) return '—';
  return String(value)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function extractList(payload) {
  if (!payload) return { items: [], total: 0 };
  const data = payload.data ?? payload;
  if (Array.isArray(data)) return { items: data, total: data.length };
  const items = data.items || data.cases || data.results || [];
  const total = data.total ?? data.count ?? items.length;
  return { items, total };
}

export default function AdminMonitoring() {
  const { addToast } = useToast();

  const [filters, setFilters] = useState({
    status: '',
    disposition: '',
    severity: '',
    search: '',
  });
  const [appliedFilters, setAppliedFilters] = useState(filters);
  const [page, setPage] = useState(1);

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);

  const [draftStatus, setDraftStatus] = useState('');
  const [draftDisposition, setDraftDisposition] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const loadCases = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = {
        page,
        limit: PAGE_SIZE,
      };
      if (appliedFilters.status) params.status = appliedFilters.status;
      if (appliedFilters.disposition) params.disposition = appliedFilters.disposition;
      if (appliedFilters.severity) params.severity = appliedFilters.severity;
      if (appliedFilters.search.trim()) params.search = appliedFilters.search.trim();

      const res = await api.get('/admin/tm/cases', { params });
      const { items: list, total: count } = extractList(res);
      setItems(list);
      setTotal(count);
    } catch (err) {
      setError(err?.message || 'Failed to load monitoring cases');
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [page, appliedFilters]);

  useEffect(() => {
    loadCases();
  }, [loadCases]);

  const loadDetail = useCallback(async (id) => {
    if (!id) return;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const res = await api.get(`/admin/tm/cases/${encodeURIComponent(id)}`);
      const data = res?.data ?? res;
      setDetail(data);
      setDraftStatus(data?.status || '');
      setDraftDisposition(data?.disposition || '');
      setDraftNote('');
    } catch (err) {
      setDetailError(err?.message || 'Failed to load case details');
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) {
      loadDetail(selectedId);
    } else {
      setDetail(null);
      setDetailError(null);
    }
  }, [selectedId, loadDetail]);

  const handleApplyFilters = (e) => {
    e.preventDefault();
    setPage(1);
    setAppliedFilters({ ...filters });
  };

  const handleResetFilters = () => {
    const empty = { status: '', disposition: '', severity: '', search: '' };
    setFilters(empty);
    setAppliedFilters(empty);
    setPage(1);
  };

  const openCase = (id) => {
    setSelectedId(id);
  };

  const closeDrawer = () => {
    setSelectedId(null);
    setDetail(null);
    setDetailError(null);
    setConfirmOpen(false);
  };

  const hasChanges = useMemo(() => {
    if (!detail) return false;
    return (
      (draftStatus && draftStatus !== detail.status) ||
      (draftDisposition && draftDisposition !== detail.disposition)
    );
  }, [detail, draftStatus, draftDisposition]);

  const requestSave = () => {
    if (!detail) return;
    if (!hasChanges) {
      addToast({ type: 'info', message: 'No changes to save.' });
      return;
    }
    setConfirmOpen(true);
  };

  const performSave = async () => {
    if (!detail) return;
    setSaving(true);
    try {
      const payload = {};
      if (draftStatus && draftStatus !== detail.status) payload.status = draftStatus;
      if (draftDisposition && draftDisposition !== detail.disposition) {
        payload.disposition = draftDisposition;
      }
      if (draftNote.trim()) payload.note = draftNote.trim();

      const res = await api.patch(
        `/admin/tm/cases/${encodeURIComponent(detail.id)}`,
        payload,
      );
      const updated = res?.data ?? res;
      setDetail((prev) => ({ ...(prev || {}), ...(updated || {}), ...payload }));
      setConfirmOpen(false);
      addToast({ type: 'success', message: 'Case updated successfully.' });
      loadCases();
    } catch (err) {
      addToast({
        type: 'error',
        message: err?.message || 'Failed to update case.',
      });
    } finally {
      setSaving(false);
    }
  };

  const renderDiff = () => {
    if (!detail) return null;
    const rows = [];
    if (draftStatus && draftStatus !== detail.status) {
      rows.push({
        label: 'Status',
        from: humanize(detail.status),
        to: humanize(draftStatus),
      });
    }
    if (draftDisposition && draftDisposition !== detail.disposition) {
      rows.push({
        label: 'Disposition',
        from: humanize(detail.disposition),
        to: humanize(draftDisposition),
      });
    }
    if (draftNote.trim()) {
      rows.push({ label: 'Note', from: '—', to: draftNote.trim() });
    }
    if (rows.length === 0) {
      return <p className="admin-monitoring__diff-empty">No changes.</p>;
    }
    return (
      <table className="admin-monitoring__diff-table">
        <thead>
          <tr>
            <th>Field</th>
            <th>Before</th>
            <th>After</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td>{r.label}</td>
              <td className="admin-monitoring__diff-from">{r.from}</td>
              <td className="admin-monitoring__diff-to">{r.to}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  };

  return (
    <div className="admin-monitoring">
      <header className="admin-monitoring__header">
        <div>
          <h1>Transaction Monitoring Cases</h1>
          <p className="admin-monitoring__subtitle">
            Review and disposition flagged transactions.
          </p>
        </div>
        <Link to="/admin" className="admin-monitoring__back">
          ← Back to admin
        </Link>
      </header>

      <form className="admin-monitoring__filters" onSubmit={handleApplyFilters}>
        <input
          type="text"
          placeholder="Search case ID, user, reference…"
          value={filters.search}
          onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
          aria-label="Search cases"
        />
        <select
          aria-label="Filter by status"
          value={filters.status}
          onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}
        >
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by disposition"
          value={filters.disposition}
          onChange={(e) => setFilters((f) => ({ ...f, disposition: e.target.value }))}
        >
          {DISPOSITION_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by severity"
          value={filters.severity}
          onChange={(e) => setFilters((f) => ({ ...f, severity: e.target.value }))}
        >
          {SEVERITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button type="submit" className="admin-monitoring__btn-primary">
          Apply
        </button>
        <button type="button" onClick={handleResetFilters}>
          Reset
        </button>
      </form>

      {error && (
        <div className="admin-monitoring__error" role="alert">
          {error}
          <button type="button" onClick={loadCases}>
            Retry
          </button>
        </div>
      )}

      <div className="admin-monitoring__table-wrap">
        <table className="admin-monitoring__table">
          <thead>
            <tr>
              <th>Case ID</th>
              <th>Created</th>
              <th>Severity</th>
              <th>Status</th>
              <th>Disposition</th>
              <th>SLA</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={7} className="admin-monitoring__loading">
                  Loading cases…
                </td>
              </tr>
            )}
            {!loading && items.length === 0 && (
              <tr>
                <td colSpan={7} className="admin-monitoring__empty">
                  No cases found.
                </td>
              </tr>
            )}
            {!loading &&
              items.map((c) => (
                <tr key={c.id}>
                  <td>{c.id}</td>
                  <td>{formatDateTime(c.createdAt)}</td>
                  <td>
                    <span className={`admin-monitoring__badge admin-monitoring__badge--${c.severity || 'unknown'}`}>
                      {humanize(c.severity)}
                    </span>
                  </td>
                  <td>{humanize(c.status)}</td>
                  <td>{humanize(c.disposition)}</td>
                  <td>{formatSla(c)}</td>
                  <td>
                    <button type="button" onClick={() => openCase(c.id)}>
                      View
                    </button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      <div className="admin-monitoring__pagination">
        <button
          type="button"
          disabled={page <= 1 || loading}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          Previous
        </button>
        <span>
          Page {page} of {totalPages} ({total} total)
        </span>
        <button
          type="button"
          disabled={page >= totalPages || loading}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </button>
      </div>

      {selectedId && (
        <div className="admin-monitoring__drawer-overlay" onClick={closeDrawer}>
          <aside
            className="admin-monitoring__drawer"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Case details"
          >
            <div className="admin-monitoring__drawer-header">
              <h2>Case {selectedId}</h2>
              <button type="button" onClick={closeDrawer} aria-label="Close">
                ×
              </button>
            </div>

            {detailLoading && <p>Loading details…</p>}
            {detailError && (
              <div className="admin-monitoring__error" role="alert">
                {detailError}
                <button type="button" onClick={() => loadDetail(selectedId)}>
                  Retry
                </button>
              </div>
            )}

            {detail && !detailLoading && (
              <div className="admin-monitoring__drawer-body">
                <dl className="admin-monitoring__meta">
                  <dt>Status</dt>
                  <dd>{humanize(detail.status)}</dd>
                  <dt>Disposition</dt>
                  <dd>{humanize(detail.disposition)}</dd>
                  <dt>Severity</dt>
                  <dd>{humanize(detail.severity)}</dd>
                  <dt>Created</dt>
                  <dd>{formatDateTime(detail.createdAt)}</dd>
                  <dt>Updated</dt>
                  <dd>{formatDateTime(detail.updatedAt)}</dd>
                  <dt>SLA</dt>
                  <dd>{formatSla(detail)}</dd>
                  {detail.slaDueAt && (
                    <>
                      <dt>SLA due</dt>
                      <dd>{formatDateTime(detail.slaDueAt)}</dd>
                    </>
                  )}
                  {detail.ruleName && (
                    <>
                      <dt>Rule</dt>
                      <dd>{detail.ruleName}</dd>
                    </>
                  )}
                  {detail.userId && (
                    <>
                      <dt>User</dt>
                      <dd>{detail.userId}</dd>
                    </>
                  )}
                  {detail.amount != null && (
                    <>
                      <dt>Amount</dt>
                      <dd>
                        {detail.amount} {detail.currency || ''}
                      </dd>
                    </>
                  )}
                </dl>

                {Array.isArray(detail.reasons) && detail.reasons.length > 0 && (
                  <div className="admin-monitoring__reasons">
                    <h3>Reasons</h3>
                    <ul>
                      {detail.reasons.map((r, i) => (
                        <li key={i}>{typeof r === 'string' ? r : JSON.stringify(r)}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="admin-monitoring__actions">
                  <h3>Update case</h3>
                  <label>
                    Status
                    <select
                      value={draftStatus}
                      onChange={(e) => setDraftStatus(e.target.value)}
                    >
                      {CASE_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {humanize(s)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Disposition
                    <select
                      value={draftDisposition}
                      onChange={(e) => setDraftDisposition(e.target.value)}
                    >
                      {CASE_DISPOSITIONS.map((d) => (
                        <option key={d} value={d}>
                          {humanize(d)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Note
                    <textarea
                      rows={3}
                      value={draftNote}
                      onChange={(e) => setDraftNote(e.target.value)}
                      placeholder="Optional note for the audit trail"
                    />
                  </label>
                  <button
                    type="button"
                    className="admin-monitoring__btn-primary"
                    onClick={requestSave}
                    disabled={saving}
                  >
                    Save changes
                  </button>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="Confirm case update"
        confirmLabel={saving ? 'Saving…' : 'Confirm'}
        onConfirm={performSave}
        onCancel={() => setConfirmOpen(false)}
        disabled={saving}
      >
        {renderDiff()}
      </ConfirmDialog>
    </div>
  );
}