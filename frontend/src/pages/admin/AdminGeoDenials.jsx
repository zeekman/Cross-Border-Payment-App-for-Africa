import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../services/api';

const PAGE_SIZE = 20;

const formatDateTime = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
};

const AdminGeoDenials = () => {
  const [denials, setDenials] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState({ country: '', reason: '', from: '', to: '' });
  const [appliedFilters, setAppliedFilters] = useState({ country: '', reason: '', from: '', to: '' });
  const [selected, setSelected] = useState(null);

  const fetchDenials = useCallback(async (activeFilters, activePage) => {
    setLoading(true);
    setError(null);
    try {
      const params = { page: activePage, limit: PAGE_SIZE };
      if (activeFilters.country) params.country = activeFilters.country.trim().toUpperCase();
      if (activeFilters.reason) params.reason = activeFilters.reason.trim();
      if (activeFilters.from) params.from = activeFilters.from;
      if (activeFilters.to) params.to = activeFilters.to;

      const response = await api.get('/admin/compliance/geo-denials', { params });
      const payload = response.data || {};
      const items = Array.isArray(payload)
        ? payload
        : payload.items || payload.denials || payload.data || [];
      const count =
        typeof payload.total === 'number'
          ? payload.total
          : typeof payload.count === 'number'
            ? payload.count
            : items.length;

      setDenials(items);
      setTotal(count);
    } catch (err) {
      setError(
        err?.response?.data?.message ||
          err?.message ||
          'Failed to load geo denials.'
      );
      setDenials([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDenials(appliedFilters, page);
  }, [fetchDenials, appliedFilters, page]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil(total / PAGE_SIZE)),
    [total]
  );

  const handleFilterChange = (field) => (event) => {
    const { value } = event.target;
    setFilters((prev) => ({ ...prev, [field]: value }));
  };

  const handleApplyFilters = (event) => {
    event.preventDefault();
    setPage(1);
    setAppliedFilters({ ...filters });
  };

  const handleResetFilters = () => {
    const empty = { country: '', reason: '', from: '', to: '' };
    setFilters(empty);
    setAppliedFilters(empty);
    setPage(1);
  };

  const handleRefresh = () => {
    fetchDenials(appliedFilters, page);
  };

  const handleRowKeyDown = (event, denial) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setSelected(denial);
    }
  };

  const closeDrawer = () => setSelected(null);

  const handleDrawerKeyDown = (event) => {
    if (event.key === 'Escape') closeDrawer();
  };

  return (
    <div className="admin-geo-denials">
      <div className="admin-page-header">
        <div>
          <h1>Geo Denials</h1>
          <p className="admin-page-subtitle">
            Requests blocked by geo-restriction compliance rules.
          </p>
        </div>
        <div className="admin-page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleRefresh}
            disabled={loading}
          >
            Refresh
          </button>
        </div>
      </div>

      <nav className="admin-subnav" aria-label="Admin sections">
        <Link to="/admin">Overview</Link>
        <Link to="/admin/kyc">KYC</Link>
        <Link to="/admin/fees">Fees</Link>
        <Link to="/admin/fraud-rules">Fraud rules</Link>
        <Link to="/admin/aml">AML</Link>
        <Link to="/admin/corridors">Corridors</Link>
        <Link to="/admin/monitoring-cases">Monitoring cases</Link>
        <Link to="/admin/audit-log">Audit log</Link>
        <Link to="/admin/geo-denials" className="active" aria-current="page">
          Geo denials
        </Link>
        <Link to="/admin/support">Support</Link>
      </nav>

      <form className="admin-filters" onSubmit={handleApplyFilters}>
        <div className="form-field">
          <label htmlFor="geo-country">Country</label>
          <input
            id="geo-country"
            type="text"
            value={filters.country}
            onChange={handleFilterChange('country')}
            placeholder="e.g. US"
            maxLength={2}
          />
        </div>
        <div className="form-field">
          <label htmlFor="geo-reason">Reason</label>
          <input
            id="geo-reason"
            type="text"
            value={filters.reason}
            onChange={handleFilterChange('reason')}
            placeholder="e.g. sanctioned"
          />
        </div>
        <div className="form-field">
          <label htmlFor="geo-from">From</label>
          <input
            id="geo-from"
            type="date"
            value={filters.from}
            onChange={handleFilterChange('from')}
          />
        </div>
        <div className="form-field">
          <label htmlFor="geo-to">To</label>
          <input
            id="geo-to"
            type="date"
            value={filters.to}
            onChange={handleFilterChange('to')}
          />
        </div>
        <div className="admin-filter-actions">
          <button type="submit" className="btn btn-primary" disabled={loading}>
            Apply
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleResetFilters}
            disabled={loading}
          >
            Reset
          </button>
        </div>
      </form>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="admin-table-wrapper">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Timestamp</th>
              <th scope="col">Country</th>
              <th scope="col">Reason</th>
              <th scope="col">User</th>
              <th scope="col">IP</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={5} className="admin-table-empty">
                  Loading geo denials…
                </td>
              </tr>
            )}
            {!loading && denials.length === 0 && (
              <tr>
                <td colSpan={5} className="admin-table-empty">
                  No geo denials found.
                </td>
              </tr>
            )}
            {!loading &&
              denials.map((denial, index) => {
                const id =
                  denial.id ||
                  denial._id ||
                  `${denial.timestamp || denial.createdAt || 'row'}-${index}`;
                return (
                  <tr
                    key={id}
                    tabIndex={0}
                    role="button"
                    className="admin-table-row-clickable"
                    onClick={() => setSelected(denial)}
                    onKeyDown={(event) => handleRowKeyDown(event, denial)}
                  >
                    <td>{formatDateTime(denial.timestamp || denial.createdAt)}</td>
                    <td>{denial.country || denial.countryCode || '—'}</td>
                    <td>{denial.reason || denial.denialReason || '—'}</td>
                    <td>{denial.userId || denial.userEmail || '—'}</td>
                    <td>{denial.ip || denial.ipAddress || '—'}</td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>

      <div className="admin-pagination">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setPage((p) => Math.max(1, p - 1))}
          disabled={loading || page <= 1}
        >
          Previous
        </button>
        <span className="admin-pagination-info">
          Page {page} of {totalPages} ({total} total)
        </span>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          disabled={loading || page >= totalPages}
        >
          Next
        </button>
      </div>

      {selected && (
        <div
          className="admin-drawer-backdrop"
          onClick={closeDrawer}
          onKeyDown={handleDrawerKeyDown}
          role="presentation"
        >
          <aside
            className="admin-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Geo denial details"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="admin-drawer-header">
              <h2>Geo Denial Details</h2>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={closeDrawer}
                aria-label="Close details"
              >
                Close
              </button>
            </div>
            <dl className="admin-detail-list">
              <dt>Denial reason</dt>
              <dd>{selected.reason || selected.denialReason || '—'}</dd>
              <dt>Country</dt>
              <dd>{selected.country || selected.countryCode || '—'}</dd>
              <dt>Timestamp</dt>
              <dd>{formatDateTime(selected.timestamp || selected.createdAt)}</dd>
              <dt>User</dt>
              <dd>{selected.userId || selected.userEmail || '—'}</dd>
              <dt>IP address</dt>
              <dd>{selected.ip || selected.ipAddress || '—'}</dd>
              <dt>Endpoint</dt>
              <dd>{selected.endpoint || selected.path || '—'}</dd>
              <dt>User agent</dt>
              <dd>{selected.userAgent || '—'}</dd>
              <dt>Request ID</dt>
              <dd>{selected.requestId || selected.id || '—'}</dd>
            </dl>
          </aside>
        </div>
      )}
    </div>
  );
};

export default AdminGeoDenials;