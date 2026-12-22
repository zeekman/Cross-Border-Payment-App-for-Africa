import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../services/api';

const PAGE_SIZE = 25;

const ACTION_OPTIONS = [
  '',
  'CREATE',
  'UPDATE',
  'DELETE',
  'LOGIN',
  'LOGOUT',
  'APPROVE',
  'REJECT',
  'ACTIVATE',
  'DEACTIVATE',
  'OVERRIDE',
  'REPLY',
];

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function formatValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function truncateHash(hash) {
  if (!hash) return '—';
  const str = String(hash);
  if (str.length <= 16) return str;
  return `${str.slice(0, 8)}…${str.slice(-8)}`;
}

function extractList(payload) {
  if (!payload) return { items: [], total: 0 };
  if (Array.isArray(payload)) return { items: payload, total: payload.length };
  const items = payload.items || payload.data || payload.logs || payload.auditLogs || [];
  const total =
    typeof payload.total === 'number'
      ? payload.total
      : typeof payload.count === 'number'
        ? payload.count
        : items.length;
  return { items: Array.isArray(items) ? items : [], total };
}

function AuditDetailDrawer({ entry, onClose }) {
  if (!entry) return null;

  const oldValues = entry.oldValues ?? entry.before ?? entry.previousValues ?? null;
  const newValues = entry.newValues ?? entry.after ?? entry.newValues ?? entry.changes ?? null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/40"
      role="dialog"
      aria-modal="true"
      aria-label="Audit log detail"
      onClick={onClose}
    >
      <div
        className="h-full w-full max-w-xl overflow-y-auto bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Audit log entry</h2>
            <p className="text-sm text-gray-500">
              {entry.id !== undefined ? `ID ${entry.id}` : 'No ID'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-2 py-1 text-sm text-gray-600 hover:bg-gray-100"
            aria-label="Close detail drawer"
          >
            Close
          </button>
        </div>

        <dl className="mb-6 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="font-medium text-gray-500">Timestamp</dt>
            <dd className="text-gray-900">{formatDate(entry.createdAt || entry.timestamp)}</dd>
          </div>
          <div>
            <dt className="font-medium text-gray-500">Actor</dt>
            <dd className="text-gray-900">
              {entry.actorEmail || entry.actorId || entry.userId || entry.actor || '—'}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-gray-500">Action</dt>
            <dd className="text-gray-900">{entry.action || '—'}</dd>
          </div>
          <div>
            <dt className="font-medium text-gray-500">Resource</dt>
            <dd className="text-gray-900">
              {entry.resourceType || entry.resource || '—'}
              {entry.resourceId !== undefined && entry.resourceId !== null
                ? ` #${entry.resourceId}`
                : ''}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-gray-500">IP address</dt>
            <dd className="text-gray-900">{entry.ipAddress || entry.ip || '—'}</dd>
          </div>
          <div>
            <dt className="font-medium text-gray-500">Request ID</dt>
            <dd className="break-all text-gray-900">{entry.requestId || '—'}</dd>
          </div>
        </dl>

        <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-semibold text-gray-700">Old values</h3>
            <pre className="max-h-64 overflow-auto rounded bg-gray-50 p-3 text-xs text-gray-800">
              {formatValue(oldValues)}
            </pre>
          </div>
          <div>
            <h3 className="mb-2 text-sm font-semibold text-gray-700">New values</h3>
            <pre className="max-h-64 overflow-auto rounded bg-gray-50 p-3 text-xs text-gray-800">
              {formatValue(newValues)}
            </pre>
          </div>
        </div>

        <div>
          <h3 className="mb-2 text-sm font-semibold text-gray-700">Hash chain</h3>
          <dl className="space-y-2 rounded bg-gray-50 p-3 text-xs">
            <div>
              <dt className="font-medium text-gray-500">Previous hash</dt>
              <dd className="break-all font-mono text-gray-800">
                {entry.previousHash || entry.prevHash || '—'}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-gray-500">Entry hash</dt>
              <dd className="break-all font-mono text-gray-800">
                {entry.hash || entry.entryHash || '—'}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-gray-500">Sequence</dt>
              <dd className="font-mono text-gray-800">
                {entry.sequence ?? entry.seq ?? '—'}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  );
}

export default function AdminAuditLog() {
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);

  const [filters, setFilters] = useState({
    actor: '',
    action: '',
    resourceType: '',
    from: '',
    to: '',
  });
  const [appliedFilters, setAppliedFilters] = useState(filters);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil(total / PAGE_SIZE)),
    [total]
  );

  const load = useCallback(async (currentPage, currentFilters) => {
    setLoading(true);
    setError(null);
    try {
      const params = {
        page: currentPage,
        limit: PAGE_SIZE,
      };
      if (currentFilters.actor.trim()) params.actor = currentFilters.actor.trim();
      if (currentFilters.action) params.action = currentFilters.action;
      if (currentFilters.resourceType.trim()) {
        params.resourceType = currentFilters.resourceType.trim();
      }
      if (currentFilters.from) params.from = currentFilters.from;
      if (currentFilters.to) params.to = currentFilters.to;

      const response = await api.get('/admin/audit-logs', { params });
      const { items: list, total: count } = extractList(response?.data ?? response);
      setItems(list);
      setTotal(count);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load audit logs');
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(page, appliedFilters);
  }, [load, page, appliedFilters]);

  const handleFilterChange = (field) => (event) => {
    setFilters((prev) => ({ ...prev, [field]: event.target.value }));
  };

  const handleApplyFilters = (event) => {
    event.preventDefault();
    setPage(1);
    setAppliedFilters({ ...filters });
  };

  const handleResetFilters = () => {
    const empty = { actor: '', action: '', resourceType: '', from: '', to: '' };
    setFilters(empty);
    setAppliedFilters(empty);
    setPage(1);
  };

  return (
    <div className="p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Audit log</h1>
          <p className="text-sm text-gray-500">
            Immutable record of administrative actions with hash-chain verification.
          </p>
        </div>
        <Link
          to="/admin"
          className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
        >
          Back to overview
        </Link>
      </div>

      <form
        onSubmit={handleApplyFilters}
        className="mb-4 grid grid-cols-1 gap-3 rounded-lg border border-gray-200 bg-white p-4 md:grid-cols-5"
      >
        <label className="flex flex-col text-sm">
          <span className="mb-1 font-medium text-gray-600">Actor</span>
          <input
            type="text"
            value={filters.actor}
            onChange={handleFilterChange('actor')}
            placeholder="Email or user ID"
            className="rounded border border-gray-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col text-sm">
          <span className="mb-1 font-medium text-gray-600">Action</span>
          <select
            value={filters.action}
            onChange={handleFilterChange('action')}
            className="rounded border border-gray-300 px-2 py-1.5 text-sm"
          >
            {ACTION_OPTIONS.map((option) => (
              <option key={option || 'all'} value={option}>
                {option || 'All actions'}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-sm">
          <span className="mb-1 font-medium text-gray-600">Resource type</span>
          <input
            type="text"
            value={filters.resourceType}
            onChange={handleFilterChange('resourceType')}
            placeholder="e.g. fee_config"
            className="rounded border border-gray-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col text-sm">
          <span className="mb-1 font-medium text-gray-600">From</span>
          <input
            type="date"
            value={filters.from}
            onChange={handleFilterChange('from')}
            className="rounded border border-gray-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col text-sm">
          <span className="mb-1 font-medium text-gray-600">To</span>
          <input
            type="date"
            value={filters.to}
            onChange={handleFilterChange('to')}
            className="rounded border border-gray-300 px-2 py-1.5 text-sm"
          />
        </label>
        <div className="flex items-end gap-2 md:col-span-5">
          <button
            type="submit"
            className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            Apply filters
          </button>
          <button
            type="button"
            onClick={handleResetFilters}
            className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
          >
            Reset
          </button>
        </div>
      </form>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="min-w-full divide-y divide-gray-200 text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-2 text-left font-medium text-gray-600">Timestamp</th>
              <th className="px-4 py-2 text-left font-medium text-gray-600">Actor</th>
              <th className="px-4 py-2 text-left font-medium text-gray-600">Action</th>
              <th className="px-4 py-2 text-left font-medium text-gray-600">Resource</th>
              <th className="px-4 py-2 text-left font-medium text-gray-600">Hash</th>
              <th className="px-4 py-2 text-left font-medium text-gray-600">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {loading && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-gray-500">
                  Loading audit logs…
                </td>
              </tr>
            )}
            {!loading && items.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-gray-500">
                  No audit log entries match the current filters.
                </td>
              </tr>
            )}
            {!loading &&
              items.map((entry, index) => (
                <tr key={entry.id ?? `${entry.createdAt}-${index}`} className="hover:bg-gray-50">
                  <td className="whitespace-nowrap px-4 py-2 text-gray-700">
                    {formatDate(entry.createdAt || entry.timestamp)}
                  </td>
                  <td className="px-4 py-2 text-gray-700">
                    {entry.actorEmail || entry.actorId || entry.userId || entry.actor || '—'}
                  </td>
                  <td className="px-4 py-2 text-gray-700">{entry.action || '—'}</td>
                  <td className="px-4 py-2 text-gray-700">
                    {entry.resourceType || entry.resource || '—'}
                    {entry.resourceId !== undefined && entry.resourceId !== null
                      ? ` #${entry.resourceId}`
                      : ''}
                  </td>
                  <td className="px-4 py-2 font-mono text-xs text-gray-600">
                    {truncateHash(entry.hash || entry.entryHash)}
                  </td>
                  <td className="px-4 py-2">
                    <button
                      type="button"
                      onClick={() => setSelected(entry)}
                      className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-100"
                    >
                      View
                    </button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex items-center justify-between text-sm text-gray-600">
        <span>
          Page {page} of {totalPages} · {total} total
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || loading}
            className="rounded border border-gray-300 px-3 py-1 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Previous
          </button>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages || loading}
            className="rounded border border-gray-300 px-3 py-1 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Next
          </button>
        </div>
      </div>

      <AuditDetailDrawer entry={selected} onClose={() => setSelected(null)} />
    </div>
  );
}