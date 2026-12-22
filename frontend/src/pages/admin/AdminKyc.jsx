import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFormatters } from '../../hooks/useFormatters';
import { api } from '../../services/api';
import './AdminKyc.css';

const PAGE_SIZE = 10;

const TIERS = ['basic', 'standard', 'enhanced'];
const VALIDITY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
  { value: '365', label: '1 year' },
];

const SORTABLE_COLUMNS = [
  { key: 'user', label: 'User' },
  { key: 'tier', label: 'Tier requested' },
  { key: 'submittedAt', label: 'Submitted' },
  { key: 'country', label: 'Country' },
  { key: 'aml', label: 'AML screening' },
];

function amlSummaryText(aml) {
  if (!aml) return 'Not screened';
  const status = aml.status || aml.result || 'unknown';
  const score = aml.score != null ? ` (score ${aml.score})` : '';
  return `${status}${score}`;
}

function amlBadgeClass(aml) {
  const status = (aml && (aml.status || aml.result)) || '';
  const lower = String(status).toLowerCase();
  if (lower === 'clear' || lower === 'passed' || lower === 'low') return 'kyc-badge kyc-badge--ok';
  if (lower === 'flagged' || lower === 'review' || lower === 'medium') return 'kyc-badge kyc-badge--warn';
  if (lower === 'blocked' || lower === 'failed' || lower === 'high') return 'kyc-badge kyc-badge--danger';
  return 'kyc-badge kyc-badge--muted';
}

function attestationBadgeClass(status) {
  const lower = String(status || '').toLowerCase();
  if (lower === 'attested') return 'kyc-badge kyc-badge--ok';
  if (lower === 'failed') return 'kyc-badge kyc-badge--danger';
  if (lower === 'pending') return 'kyc-badge kyc-badge--warn';
  return 'kyc-badge kyc-badge--muted';
}

function normalizeQueueResponse(data) {
  if (!data) return { items: [], total: 0 };
  if (Array.isArray(data)) return { items: data, total: data.length };
  const items = data.items || data.submissions || data.users || data.data || [];
  const total = data.total != null ? data.total : data.count != null ? data.count : items.length;
  return { items, total };
}

function getUserId(item) {
  return item.userId || item.user_id || (item.user && (item.user.id || item.user.userId)) || item.id;
}

function getUserLabel(item) {
  if (item.user && (item.user.email || item.user.name)) {
    return item.user.email || item.user.name;
  }
  return item.email || item.username || item.userEmail || `User ${getUserId(item)}`;
}

function getRequestedTier(item) {
  return item.tier || item.requestedTier || item.requested_tier || item.kycTier || '—';
}

function getSubmittedAt(item) {
  return item.submittedAt || item.submitted_at || item.createdAt || item.created_at || null;
}

function getCountry(item) {
  return item.country || item.countryCode || item.country_code || (item.user && item.user.country) || '—';
}

function getAml(item) {
  return item.aml || item.amlScreening || item.aml_screening || item.screening || null;
}

function getAttestationStatus(item) {
  return (
    item.attestationStatus ||
    item.attestation_status ||
    (item.attestation && item.attestation.status) ||
    null
  );
}

function getDocumentMeta(item) {
  return item.document || item.documentMeta || item.document_meta || null;
}

export default function AdminKyc() {
  const navigate = useNavigate();
  const { formatDate, formatDateTime } = useFormatters();

  const [queue, setQueue] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState('submittedAt');
  const [sortDir, setSortDir] = useState('asc');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [forbidden, setForbidden] = useState(false);

  const [selected, setSelected] = useState(null);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);

  const [docUrl, setDocUrl] = useState(null);
  const [docType, setDocType] = useState(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState(null);
  const docUrlRef = useRef(null);

  const [modal, setModal] = useState(null); // { type: 'approve' | 'revoke', item }
  const [approveTier, setApproveTier] = useState('standard');
  const [approveValidity, setApproveValidity] = useState('365');
  const [revokeReason, setRevokeReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState(null);

  const [auditTrail, setAuditTrail] = useState([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState(null);

  const [retryingAttestation, setRetryingAttestation] = useState(false);
  const [attestationError, setAttestationError] = useState(null);

  const revokeDocUrl = useCallback(() => {
    if (docUrlRef.current) {
      URL.revokeObjectURL(docUrlRef.current);
      docUrlRef.current = null;
    }
    setDocUrl(null);
    setDocType(null);
  }, []);

  useEffect(() => {
    return () => {
      if (docUrlRef.current) {
        URL.revokeObjectURL(docUrlRef.current);
        docUrlRef.current = null;
      }
    };
  }, []);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const params = new URLSearchParams();
      params.set('status', 'pending');
      params.set('page', String(page));
      params.set('limit', String(PAGE_SIZE));
      params.set('sortBy', sortKey);
      params.set('sortDir', sortDir);
      const data = await api.get(`/admin/kyc/queue?${params.toString()}`);
      const { items, total: count } = normalizeQueueResponse(data);
      setQueue(items);
      setTotal(count);
    } catch (err) {
      const status = err && (err.status || (err.response && err.response.status));
      if (status === 403 || status === 401) {
        setForbidden(true);
      } else {
        setError((err && err.message) || 'Failed to load KYC queue');
      }
      setQueue([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [page, sortKey, sortDir]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const loadAuditTrail = useCallback(async (userId) => {
    if (!userId) {
      setAuditTrail([]);
      return;
    }
    setAuditLoading(true);
    setAuditError(null);
    try {
      const data = await api.get(`/admin/kyc/${encodeURIComponent(userId)}/audit`);
      const entries = Array.isArray(data)
        ? data
        : (data && (data.entries || data.items || data.audit || data.data)) || [];
      setAuditTrail(entries);
    } catch (err) {
      setAuditError((err && err.message) || 'Failed to load audit trail');
      setAuditTrail([]);
    } finally {
      setAuditLoading(false);
    }
  }, []);

  const loadDocument = useCallback(
    async (userId) => {
      revokeDocUrl();
      setDocError(null);
      setDocLoading(true);
      try {
        const blob = await api.getBlob(`/admin/kyc/${encodeURIComponent(userId)}/document`);
        if (!blob) {
          throw new Error('Document not available');
        }
        const type = blob.type || '';
        const url = URL.createObjectURL(blob);
        docUrlRef.current = url;
        setDocUrl(url);
        setDocType(type);
      } catch (err) {
        const status = err && (err.status || (err.response && err.response.status));
        if (status === 404) {
          setDocError('No document was submitted for this user.');
        } else {
          setDocError((err && err.message) || 'Failed to load document');
        }
      } finally {
        setDocLoading(false);
      }
    },
    [revokeDocUrl]
  );

  const openReview = useCallback(
    async (item) => {
      const userId = getUserId(item);
      setSelected(item);
      setSelectedDetail(null);
      setDetailError(null);
      setDetailLoading(true);
      setAttestationError(null);
      setAuditTrail([]);
      revokeDocUrl();

      loadDocument(userId);
      loadAuditTrail(userId);

      try {
        const detail = await api.get(`/admin/kyc/${encodeURIComponent(userId)}`);
        setSelectedDetail(detail || null);
      } catch (err) {
        // Detail endpoint is optional; fall back to the queue row.
        setSelectedDetail(null);
        const status = err && (err.status || (err.response && err.response.status));
        if (status && status !== 404) {
          setDetailError((err && err.message) || 'Failed to load submission details');
        }
      } finally {
        setDetailLoading(false);
      }
    },
    [loadDocument, loadAuditTrail, revokeDocUrl]
  );

  const closeReview = useCallback(() => {
    setSelected(null);
    setSelectedDetail(null);
    setDetailError(null);
    setAuditTrail([]);
    setAuditError(null);
    setAttestationError(null);
    revokeDocUrl();
  }, [revokeDocUrl]);

  const handleSort = (key) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
    setPage(1);
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const sortedQueue = useMemo(() => {
    // Server-side sorting is requested; sort client-side as a fallback for
    // endpoints that ignore sort params.
    const items = [...queue];
    const dir = sortDir === 'asc' ? 1 : -1;
    items.sort((a, b) => {
      let av;
      let bv;
      switch (sortKey) {
        case 'user':
          av = String(getUserLabel(a)).toLowerCase();
          bv = String(getUserLabel(b)).toLowerCase();
          break;
        case 'tier':
          av = String(getRequestedTier(a)).toLowerCase();
          bv = String(getRequestedTier(b)).toLowerCase();
          break;
        case 'country':
          av = String(getCountry(a)).toLowerCase();
          bv = String(getCountry(b)).toLowerCase();
          break;
        case 'aml':
          av = amlSummaryText(getAml(a)).toLowerCase();
          bv = amlSummaryText(getAml(b)).toLowerCase();
          break;
        case 'submittedAt':
        default: {
          const ad = getSubmittedAt(a);
          const bd = getSubmittedAt(b);
          av = ad ? new Date(ad).getTime() : 0;
          bv = bd ? new Date(bd).getTime() : 0;
          break;
        }
      }
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
    return items;
  }, [queue, sortKey, sortDir]);

  const openApproveModal = (item) => {
    setModal({ type: 'approve', item });
    setApproveTier(getRequestedTier(item) !== '—' ? getRequestedTier(item) : 'standard');
    setApproveValidity('365');
    setActionError(null);
  };

  const openRevokeModal = (item) => {
    setModal({ type: 'revoke', item });
    setRevokeReason('');
    setActionError(null);
  };

  const closeModal = () => {
    if (actionBusy) return;
    setModal(null);
    setActionError(null);
  };

  const refreshAfterAction = useCallback(
    async (userId) => {
      await loadQueue();
      if (selected && getUserId(selected) === userId) {
        loadAuditTrail(userId);
      }
    },
    [loadQueue, loadAuditTrail, selected]
  );

  const submitApprove = async () => {
    if (!modal || modal.type !== 'approve') return;
    const userId = getUserId(modal.item);
    setActionBusy(true);
    setActionError(null);
    try {
      await api.post(`/admin/kyc/${encodeURIComponent(userId)}/approve`, {
        tier: approveTier,
        validityDays: Number(approveValidity),
      });
      setModal(null);
      await refreshAfterAction(userId);
      if (selected && getUserId(selected) === userId) {
        closeReview();
      }
    } catch (err) {
      setActionError((err && err.message) || 'Failed to approve submission');
    } finally {
      setActionBusy(false);
    }
  };

  const submitRevoke = async () => {
    if (!modal || modal.type !== 'revoke') return;
    const reason = revokeReason.trim();
    if (!reason) {
      setActionError('A reason is required to reject or revoke.');
      return;
    }
    const userId = getUserId(modal.item);
    setActionBusy(true);
    setActionError(null);
    try {
      await api.post(`/admin/kyc/${encodeURIComponent(userId)}/revoke`, { reason });
      setModal(null);
      await refreshAfterAction(userId);
      if (selected && getUserId(selected) === userId) {
        closeReview();
      }
    } catch (err) {
      setActionError((err && err.message) || 'Failed to revoke submission');
    } finally {
      setActionBusy(false);
    }
  };

  const retryAttestation = async () => {
    if (!selected) return;
    const userId = getUserId(selected);
    setRetryingAttestation(true);
    setAttestationError(null);
    try {
      await api.post(`/admin/kyc/${encodeURIComponent(userId)}/attest`, {});
      const detail = await api.get(`/admin/kyc/${encodeURIComponent(userId)}`);
      setSelectedDetail(detail || null);
      loadAuditTrail(userId);
      loadQueue();
    } catch (err) {
      setAttestationError((err && err.message) || 'Failed to retry attestation');
    } finally {
      setRetryingAttestation(false);
    }
  };

  const detailSource = selectedDetail || selected;
  const attestationStatus = detailSource ? getAttestationStatus(detailSource) : null;
  const documentMeta = detailSource ? getDocumentMeta(detailSource) : null;

  const submittedFields = useMemo(() => {
    if (!detailSource) return [];
    const fields = detailSource.fields || detailSource.submittedFields || detailSource.submitted_fields;
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
      return Object.entries(fields).map(([key, value]) => ({ key, value }));
    }
    if (Array.isArray(fields)) {
      return fields.map((f, i) => ({
        key: f.key || f.name || `field_${i}`,
        value: f.value,
      }));
    }
    const known = [
      ['Full name', detailSource.fullName || detailSource.full_name || (detailSource.user && detailSource.user.name)],
      ['Email', detailSource.email || (detailSource.user && detailSource.user.email)],
      ['Country', getCountry(detailSource)],
      ['Date of birth', detailSource.dateOfBirth || detailSource.date_of_birth],
      ['Document type', detailSource.documentType || detailSource.document_type],
      ['Document number', detailSource.documentNumber || detailSource.document_number],
      ['Address', detailSource.address],
    ];
    return known
      .filter(([, value]) => value != null && value !== '')
      .map(([key, value]) => ({ key, value }));
  }, [detailSource]);

  if (forbidden) {
    return (
      <div className="admin-kyc admin-kyc--forbidden" role="alert">
        <h1>KYC Review</h1>
        <p>You do not have permission to access KYC review. Admin access is required.</p>
        <button type="button" className="kyc-btn" onClick={() => navigate('/admin')}>
          Back to Admin Dashboard
        </button>
      </div>
    );
  }

  return (
    <div className="admin-kyc">
      <header className="admin-kyc__header">
        <div>
          <h1>KYC Review</h1>
          <p className="admin-kyc__subtitle">
            Pending submissions awaiting compliance review.
          </p>
        </div>
        <button type="button" className="kyc-btn" onClick={() => navigate('/admin')}>
          Back to Dashboard
        </button>
      </header>

      {error && (
        <div className="kyc-alert kyc-alert--error" role="alert">
          {error}
          <button type="button" className="kyc-btn kyc-btn--small" onClick={loadQueue}>
            Retry
          </button>
        </div>
      )}

      <div className="admin-kyc__layout">
        <section className="admin-kyc__queue" aria-label="Pending KYC submissions">
          <div className="kyc-table-wrap">
            <table className="kyc-table">
              <thead>
                <tr>
                  {SORTABLE_COLUMNS.map((col) => (
                    <th key={col.key} scope="col">
                      <button
                        type="button"
                        className="kyc-sort-btn"
                        onClick={() => handleSort(col.key)}
                        aria-sort={
                          sortKey === col.key
                            ? sortDir === 'asc'
                              ? 'ascending'
                              : 'descending'
                            : 'none'
                        }
                      >
                        {col.label}
                        {sortKey === col.key && (
                          <span aria-hidden="true">{sortDir === 'asc' ? ' ▲' : ' ▼'}</span>
                        )}
                      </button>
                    </th>
                  ))}
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={SORTABLE_COLUMNS.length + 1} className="kyc-table__empty">
                      Loading pending submissions…
                    </td>
                  </tr>
                )}
                {!loading && sortedQueue.length === 0 && (
                  <tr>
                    <td colSpan={SORTABLE_COLUMNS.length + 1} className="kyc-table__empty">
                      No pending KYC submissions.
                    </td>
                  </tr>
                )}
                {!loading &&
                  sortedQueue.map((item) => {
                    const userId = getUserId(item);
                    const submittedAt = getSubmittedAt(item);
                    const aml = getAml(item);
                    const isSelected = selected && getUserId(selected) === userId;
                    return (
                      <tr
                        key={userId}
                        className={isSelected ? 'kyc-table__row kyc-table__row--selected' : 'kyc-table__row'}
                      >
                        <td>{getUserLabel(item)}</td>
                        <td>{getRequestedTier(item)}</td>
                        <td>{submittedAt ? formatDate(submittedAt) : '—'}</td>
                        <td>{getCountry(item)}</td>
                        <td>
                          <span className={amlBadgeClass(aml)}>{amlSummaryText(aml)}</span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="kyc-btn kyc-btn--small"
                            onClick={() => openReview(item)}
                          >
                            Review
                          </button>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          <div className="kyc-pagination">
            <button
              type="button"
              className="kyc-btn kyc-btn--small"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <span>
              Page {page} of {totalPages} ({total} pending)
            </span>
            <button
              type="button"
              className="kyc-btn kyc-btn--small"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Next
            </button>
          </div>
        </section>

        {selected && (
          <aside className="admin-kyc__review" aria-label="KYC review panel">
            <div className="kyc-review__header">
              <h2>Review: {getUserLabel(selected)}</h2>
              <button
                type="button"
                className="kyc-btn kyc-btn--small"
                onClick={closeReview}
                aria-label="Close review panel"
              >
                Close
              </button>
            </div>

            {detailLoading && <p className="kyc-muted">Loading submission details…</p>}
            {detailError && (
              <div className="kyc-alert kyc-alert--error" role="alert">
                {detailError}
              </div>
            )}

            <section className="kyc-review__section">
              <h3>Submitted fields</h3>
              {submittedFields.length === 0 ? (
                <p className="kyc-muted">No submitted fields available.</p>
              ) : (
                <dl className="kyc-fields">
                  {submittedFields.map(({ key, value }) => (
                    <div key={key} className="kyc-fields__row">
                      <dt>{key}</dt>
                      <dd>{value != null && value !== '' ? String(value) : '—'}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>

            <section className="kyc-review__section">
              <h3>Document</h3>
              {docLoading && <p className="kyc-muted">Loading document…</p>}
              {docError && (
                <div className="kyc-alert kyc-alert--error" role="alert">
                  {docError}
                </div>
              )}
              {!docLoading && !docError && docUrl && (
                <div className="kyc-document-viewer">
                  {docType && docType.startsWith('image/') && (
                    <img
                      src={docUrl}
                      alt={`Submitted document for ${getUserLabel(selected)}`}
                      className="kyc-document-viewer__image"
                    />
                  )}
                  {docType && docType === 'application/pdf' && (
                    <iframe
                      src={docUrl}
                      title={`Submitted document for ${getUserLabel(selected)}`}
                      className="kyc-document-viewer__pdf"
                    />
                  )}
                  {docType && !docType.startsWith('image/') && docType !== 'application/pdf' && (
                    <p className="kyc-muted">
                      Unsupported document type ({docType}).{' '}
                      <a href={docUrl} download>
                        Download
                      </a>
                    </p>
                  )}
                  {!docType && (
                    <p className="kyc-muted">
                      Document loaded.{' '}
                      <a href={docUrl} download>
                        Download
                      </a>
                    </p>
                  )}
                </div>
              )}
              {!docLoading && !docError && !docUrl && (
                <p className="kyc-muted">
                  {documentMeta && documentMeta.name
                    ? `Document: ${documentMeta.name}`
                    : 'No document loaded.'}
                </p>
              )}
            </section>

            <section className="kyc-review__section">
              <h3>On-chain attestation</h3>
              <div className="kyc-attestation">
                <span className={attestationBadgeClass(attestationStatus)}>
                  {attestationStatus ? String(attestationStatus) : 'not started'}
                </span>
                {String(attestationStatus || '').toLowerCase() === 'failed' && (
                  <button
                    type="button"
                    className="kyc-btn kyc-btn--small"
                    onClick={retryAttestation}
                    disabled={retryingAttestation}
                  >
                    {retryingAttestation ? 'Retrying…' : 'Retry attestation'}
                  </button>
                )}
              </div>
              {attestationError && (
                <div className="kyc-alert kyc-alert--error" role="alert">
                  {attestationError}
                </div>
              )}
            </section>

            <section className="kyc-review__section kyc-review__actions">
              <button
                type="button"
                className="kyc-btn kyc-btn--primary"
                onClick={() => openApproveModal(selected)}
              >
                Approve
              </button>
              <button
                type="button"
                className="kyc-btn kyc-btn--danger"
                onClick={() => openRevokeModal(selected)}
              >
                Reject / Revoke
              </button>
            </section>

            <section className="kyc-review__section">
              <h3>Audit trail</h3>
              {auditLoading && <p className="kyc-muted">Loading audit trail…</p>}
              {auditError && (
                <div className="kyc-alert kyc-alert--error" role="alert">
                  {auditError}
                </div>
              )}
              {!auditLoading && !auditError && auditTrail.length === 0 && (
                <p className="kyc-muted">No audit entries yet.</p>
              )}
              {!auditLoading && auditTrail.length > 0 && (
                <ul className="kyc-audit">
                  {auditTrail.map((entry, idx) => (
                    <li key={entry.id || idx} className="kyc-audit__item">
                      <span className="kyc-audit__action">{entry.action || entry.event || 'event'}</span>
                      {entry.actor && <span className="kyc-audit__actor"> by {entry.actor}</span>}
                      {entry.reason && <span className="kyc-audit__reason"> — {entry.reason}</span>}
                      <span className="kyc-audit__time">
                        {' '}
                        {entry.createdAt || entry.timestamp
                          ? formatDateTime(entry.createdAt || entry.timestamp)
                          : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        )}
      </div>

      {modal && (
        <div className="kyc-modal__backdrop" role="presentation" onClick={closeModal}>
          <div
            className="kyc-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="kyc-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="kyc-modal-title">
              {modal.type === 'approve' ? 'Approve KYC submission' : 'Reject / Revoke KYC submission'}
            </h2>
            <p className="kyc-modal__subject">
              {getUserLabel(modal.item)}
            </p>

            {modal.type === 'approve' && (
              <div className="kyc-modal__form">
                <label htmlFor="kyc-approve-tier">
                  Tier
                  <select
                    id="kyc-approve-tier"
                    value={approveTier}
                    onChange={(e) => setApproveTier(e.target.value)}
                    disabled={actionBusy}
                  >
                    {TIERS.map((tier) => (
                      <option key={tier} value={tier}>
                        {tier}
                      </option>
                    ))}
                  </select>
                </label>
                <label htmlFor="kyc-approve-validity">
                  Validity
                  <select
                    id="kyc-approve-validity"
                    value={approveValidity}
                    onChange={(e) => setApproveValidity(e.target.value)}
                    disabled={actionBusy}
                  >
                    {VALIDITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            {modal.type === 'revoke' && (
              <div className="kyc-modal__form">
                <label htmlFor="kyc-revoke-reason">
                  Reason (required)
                  <textarea
                    id="kyc-revoke-reason"
                    value={revokeReason}
                    onChange={(e) => setRevokeReason(e.target.value)}
                    disabled={actionBusy}
                    rows={3}
                    required
                  />
                </label>
              </div>
            )}

            {actionError && (
              <div className="kyc-alert kyc-alert--error" role="alert">
                {actionError}
              </div>
            )}

            <div className="kyc-modal__actions">
              <button
                type="button"
                className="kyc-btn"
                onClick={closeModal}
                disabled={actionBusy}
              >
                Cancel
              </button>
              <button
                type="button"
                className={modal.type === 'approve' ? 'kyc-btn kyc-btn--primary' : 'kyc-btn kyc-btn--danger'}
                onClick={modal.type === 'approve' ? submitApprove : submitRevoke}
                disabled={actionBusy || (modal.type === 'revoke' && !revokeReason.trim())}
              >
                {actionBusy
                  ? 'Working…'
                  : modal.type === 'approve'
                  ? 'Confirm approval'
                  : 'Confirm rejection'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}