import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../services/api';
import { usePaymentStream } from '../hooks/usePaymentStream';

const STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'open', label: 'Open' },
  { key: 'awaiting_resolution', label: 'Awaiting resolution' },
  { key: 'appeal_window', label: 'Appeal window' },
  { key: 'under_appeal', label: 'Under appeal' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'expired', label: 'Expired' },
];

const PAGE_SIZE = 10;

const STATUS_BADGE_CLASSES = {
  open: 'bg-blue-100 text-blue-800',
  awaiting_resolution: 'bg-yellow-100 text-yellow-800',
  appeal_window: 'bg-purple-100 text-purple-800',
  under_appeal: 'bg-orange-100 text-orange-800',
  resolved: 'bg-green-100 text-green-800',
  expired: 'bg-gray-200 text-gray-700',
};

const STATUS_LABELS = {
  open: 'Open',
  awaiting_resolution: 'Awaiting resolution',
  appeal_window: 'Appeal window',
  under_appeal: 'Under appeal',
  resolved: 'Resolved',
  expired: 'Expired',
};

function normalizeStatus(status) {
  if (!status) return 'open';
  const value = String(status).toLowerCase().replace(/[\s-]+/g, '_');
  if (value === 'appealed') return 'under_appeal';
  if (value === 'claim_expired') return 'expired';
  if (value === 'final') return 'resolved';
  return value;
}

function shortenAddress(address) {
  if (!address) return '';
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

function extractDisputes(payload) {
  if (!payload) return { items: [], total: 0 };
  if (Array.isArray(payload)) return { items: payload, total: payload.length };
  const items = payload.disputes || payload.items || payload.data || [];
  const total =
    typeof payload.total === 'number'
      ? payload.total
      : typeof payload.count === 'number'
        ? payload.count
        : items.length;
  return { items: Array.isArray(items) ? items : [], total };
}

export default function Disputes() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialStatus = searchParams.get('status') || 'all';
  const initialPage = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
  const initialSearch = searchParams.get('q') || '';

  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [search, setSearch] = useState(initialSearch);
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch);
  const [page, setPage] = useState(initialPage);
  const [disputes, setDisputes] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const { lastEvent } = usePaymentStream ? usePaymentStream() : { lastEvent: null };

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const params = {};
    if (statusFilter && statusFilter !== 'all') params.status = statusFilter;
    if (page > 1) params.page = String(page);
    if (debouncedSearch) params.q = debouncedSearch;
    setSearchParams(params, { replace: true });
  }, [statusFilter, page, debouncedSearch, setSearchParams]);

  const fetchDisputes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = { page, limit: PAGE_SIZE };
      if (statusFilter && statusFilter !== 'all') params.status = statusFilter;
      if (debouncedSearch) params.q = debouncedSearch;

      const response = await api.get('/api/disputes', { params });
      const payload = response?.data ?? response;
      const { items, total: totalCount } = extractDisputes(payload);
      setDisputes(items);
      setTotal(totalCount);
    } catch (err) {
      setError(
        err?.response?.data?.message ||
          err?.message ||
          'Failed to load disputes. Please try again.'
      );
      setDisputes([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, debouncedSearch]);

  useEffect(() => {
    fetchDisputes();
  }, [fetchDisputes, refreshTick]);

  useEffect(() => {
    const onFocus = () => setRefreshTick((t) => t + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    if (!lastEvent) return;
    const type = lastEvent.type || lastEvent.event || '';
    if (typeof type === 'string' && type.toLowerCase().includes('dispute')) {
      setRefreshTick((t) => t + 1);
    }
  }, [lastEvent]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil(total / PAGE_SIZE)),
    [total]
  );

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const handleStatusChange = (key) => {
    setStatusFilter(key);
    setPage(1);
  };

  const handleSearchChange = (e) => {
    setSearch(e.target.value);
    setPage(1);
  };

  const hasActiveFilters = statusFilter !== 'all' || debouncedSearch.length > 0;

  const clearFilters = () => {
    setStatusFilter('all');
    setSearch('');
    setPage(1);
  };

  const renderEmptyState = () => {
    if (hasActiveFilters) {
      return (
        <div className="text-center py-16 px-4">
          <div className="mx-auto w-16 h-16 rounded-full bg-gray-100 flex items-center justify-center mb-4">
            <svg
              className="w-8 h-8 text-gray-400"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z"
              />
            </svg>
          </div>
          <h3 className="text-lg font-semibold text-gray-900">No matching disputes</h3>
          <p className="mt-1 text-sm text-gray-500">
            Try adjusting your filters or search query.
          </p>
          <button
            type="button"
            onClick={clearFilters}
            className="mt-4 inline-flex items-center px-4 py-2 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700"
          >
            Clear filters
          </button>
        </div>
      );
    }

    return (
      <div className="text-center py-16 px-4">
        <div className="mx-auto w-16 h-16 rounded-full bg-gray-100 flex items-center justify-center mb-4">
          <svg
            className="w-8 h-8 text-gray-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
            />
          </svg>
        </div>
        <h3 className="text-lg font-semibold text-gray-900">No disputes yet</h3>
        <p className="mt-1 text-sm text-gray-500">
          Disputes you open or are involved in will appear here.
        </p>
        <Link
          to="/escrow"
          className="mt-4 inline-flex items-center px-4 py-2 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700"
        >
          Go to escrows
        </Link>
      </div>
    );
  };

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Disputes</h1>
          <p className="mt-1 text-sm text-gray-500">
            Track disputes, evidence, appeals and resolutions.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setRefreshTick((t) => t + 1)}
            className="inline-flex items-center px-3 py-2 rounded-md border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50"
            disabled={loading}
          >
            Refresh
          </button>
        </div>
      </div>

      <div className="mb-4">
        <label htmlFor="dispute-search" className="sr-only">
          Search disputes
        </label>
        <input
          id="dispute-search"
          type="search"
          value={search}
          onChange={handleSearchChange}
          placeholder="Search by dispute ID, address or transaction…"
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
      </div>

      <div
        className="flex flex-wrap gap-2 mb-6"
        role="tablist"
        aria-label="Filter disputes by status"
      >
        {STATUS_FILTERS.map((filter) => {
          const active = statusFilter === filter.key;
          return (
            <button
              key={filter.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => handleStatusChange(filter.key)}
              className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors ${
                active
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
              }`}
            >
              {filter.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-between"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setRefreshTick((t) => t + 1)}
            className="ml-4 font-medium underline"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="space-y-3" aria-busy="true" aria-live="polite">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div
              key={idx}
              className="animate-pulse rounded-lg border border-gray-200 bg-white p-4"
            >
              <div className="h-4 w-1/3 bg-gray-200 rounded mb-2" />
              <div className="h-3 w-2/3 bg-gray-100 rounded" />
            </div>
          ))}
        </div>
      ) : disputes.length === 0 ? (
        renderEmptyState()
      ) : (
        <>
          <ul className="space-y-3">
            {disputes.map((dispute) => {
              const id = dispute.id ?? dispute.dispute_id ?? dispute.disputeId;
              const status = normalizeStatus(dispute.status);
              const badgeClass =
                STATUS_BADGE_CLASSES[status] || 'bg-gray-100 text-gray-800';
              const label = STATUS_LABELS[status] || dispute.status || 'Unknown';
              const createdAt = dispute.created_at || dispute.createdAt;
              const deadline =
                dispute.evidence_deadline ||
                dispute.evidenceDeadline ||
                dispute.appeal_deadline ||
                dispute.appealDeadline;
              const sender =
                dispute.sender || dispute.sender_address || dispute.senderAddress;
              const recipient =
                dispute.recipient ||
                dispute.recipient_address ||
                dispute.recipientAddress;

              return (
                <li key={id}>
                  <Link
                    to={`/disputes/${id}`}
                    className="block rounded-lg border border-gray-200 bg-white p-4 hover:border-indigo-300 hover:shadow-sm transition"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-gray-900">
                            Dispute #{id}
                          </span>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${badgeClass}`}
                          >
                            {label}
                          </span>
                        </div>
                        <div className="mt-1 text-sm text-gray-600 truncate">
                          {dispute.reason || dispute.title || 'No reason provided'}
                        </div>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                          {sender && (
                            <span>
                              Sender: <span className="font-mono">{shortenAddress(sender)}</span>
                            </span>
                          )}
                          {recipient && (
                            <span>
                              Recipient:{' '}
                              <span className="font-mono">{shortenAddress(recipient)}</span>
                            </span>
                          )}
                          {createdAt && <span>Opened: {formatDate(createdAt)}</span>}
                          {deadline && <span>Deadline: {formatDate(deadline)}</span>}
                        </div>
                      </div>
                      <span className="text-indigo-600 text-sm font-medium whitespace-nowrap">
                        View →
                      </span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>

          <div className="mt-6 flex items-center justify-between">
            <p className="text-sm text-gray-500">
              Showing {(page - 1) * PAGE_SIZE + 1}–
              {Math.min(page * PAGE_SIZE, total)} of {total}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
                className="px-3 py-1.5 rounded-md border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Previous
              </button>
              <span className="text-sm text-gray-600">
                Page {page} of {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || loading}
                className="px-3 py-1.5 rounded-md border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}