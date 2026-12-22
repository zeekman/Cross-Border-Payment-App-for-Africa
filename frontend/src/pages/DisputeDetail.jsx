import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import api from '../services/api';
import { usePaymentStream } from '../hooks/usePaymentStream';
import { useWallet } from '../hooks/useWallet';
import { useToast } from '../hooks/useToast';
import { shortenAddress } from '../utils/format';
import { getExplorerUrl } from '../utils/stellar';
import '../styles/DisputeDetail.css';

const STATUS_LABELS = {
  open: 'Open',
  awaiting_resolution: 'Awaiting resolution',
  appeal_window: 'Appeal window',
  under_appeal: 'Under appeal',
  appealed: 'Under appeal',
  resolved: 'Resolved',
  expired: 'Expired',
  claim_expired: 'Expired',
};

const TIMELINE_STEPS = [
  { key: 'opened', label: 'Dispute opened' },
  { key: 'evidence', label: 'Evidence submitted' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'appeal_window', label: 'Appeal window' },
  { key: 'appealed', label: 'Under appeal' },
  { key: 'final', label: 'Final' },
];

const MAX_EVIDENCE_SIZE = 10 * 1024 * 1024; // 10 MB
const DEFAULT_EVIDENCE_LIMIT = 5;

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

function formatCountdown(ms) {
  if (ms <= 0) return '0s';
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (!days) parts.push(`${seconds}s`);
  return parts.join(' ');
}

function useCountdown(target) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!target) return undefined;
    const end = new Date(target).getTime();
    if (Number.isNaN(end) || end <= Date.now()) return undefined;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [target]);

  if (!target) return { remaining: 0, expired: true };
  const end = new Date(target).getTime();
  if (Number.isNaN(end)) return { remaining: 0, expired: true };
  const remaining = Math.max(0, end - now);
  return { remaining, expired: remaining <= 0 };
}

function CopyButton({ value, label = 'Copy' }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const el = document.createElement('textarea');
        el.value = value;
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <button
      type="button"
      className="dispute-copy-btn"
      onClick={handleCopy}
      aria-label={`${label} ${value}`}
      title={copied ? 'Copied!' : label}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function PartyRow({ role, address }) {
  if (!address) return null;
  return (
    <div className="dispute-party">
      <span className="dispute-party-role">{role}</span>
      <span className="dispute-party-address" title={address}>
        {shortenAddress(address)}
      </span>
      <CopyButton value={address} label={`Copy ${role} address`} />
    </div>
  );
}

function IntegrityBadge({ status }) {
  const normalized = (status || 'unknown').toLowerCase();
  const label =
    normalized === 'verified' || normalized === 'valid'
      ? 'Verified'
      : normalized === 'tampered' || normalized === 'invalid' || normalized === 'mismatch'
      ? 'Integrity failed'
      : normalized === 'pending'
      ? 'Pending verification'
      : 'Unknown';
  return <span className={`integrity-badge integrity-${normalized}`}>{label}</span>;
}

function StatusTimeline({ dispute }) {
  const completed = useMemo(() => {
    const set = new Set();
    set.add('opened');
    if (dispute.evidence?.length) set.add('evidence');
    const status = (dispute.status || '').toLowerCase();
    if (status === 'resolved' || status === 'appeal_window' || status === 'under_appeal' || status === 'appealed' || status === 'final' || status === 'claim_expired') {
      set.add('resolved');
    }
    if (status === 'appeal_window' || status === 'under_appeal' || status === 'appealed' || status === 'final') {
      set.add('appeal_window');
    }
    if (status === 'under_appeal' || status === 'appealed' || status === 'final') {
      set.add('appealed');
    }
    if (status === 'final') set.add('final');
    return set;
  }, [dispute]);

  const timestamps = useMemo(() => {
    const map = {};
    if (dispute.created_at) map.opened = dispute.created_at;
    if (dispute.evidence?.length) {
      const latest = dispute.evidence.reduce((acc, item) => {
        const t = new Date(item.created_at || item.submitted_at || 0).getTime();
        return t > acc ? t : acc;
      }, 0);
      if (latest) map.evidence = new Date(latest).toISOString();
    }
    if (dispute.resolved_at) map.resolved = dispute.resolved_at;
    if (dispute.appealed_at) map.appealed = dispute.appealed_at;
    if (dispute.finalized_at) map.final = dispute.finalized_at;
    return map;
  }, [dispute]);

  return (
    <ol className="dispute-timeline">
      {TIMELINE_STEPS.map((step) => {
        const isDone = completed.has(step.key);
        return (
          <li key={step.key} className={`timeline-step ${isDone ? 'done' : 'pending'}`}>
            <span className="timeline-dot" aria-hidden="true" />
            <div className="timeline-content">
              <span className="timeline-label">{step.label}</span>
              {timestamps[step.key] && (
                <span className="timeline-date">{formatDate(timestamps[step.key])}</span>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export default function DisputeDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { address: walletAddress } = useWallet();
  const { addToast } = useToast();

  const [dispute, setDispute] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState(null);
  const [actionPending, setActionPending] = useState(null);
  const fileInputRef = useRef(null);

  const fetchDispute = useCallback(async () => {
    if (!id) return;
    try {
      const data = await api.get(`/api/disputes/${id}`);
      setDispute(data);
      setError(null);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load dispute');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    fetchDispute();
  }, [fetchDispute]);

  // Refresh on window focus
  useEffect(() => {
    const onFocus = () => {
      fetchDispute();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [fetchDispute]);

  // Real-time updates via payment stream / socket
  const handleStreamEvent = useCallback(
    (event) => {
      if (!event) return;
      const eventDisputeId = event.disputeId || event.dispute_id || event.id;
      if (eventDisputeId && String(eventDisputeId) !== String(id)) return;
      const type = event.type || event.event || '';
      if (
        type.includes('dispute') ||
        type.includes('evidence') ||
        type.includes('appeal') ||
        type.includes('claim')
      ) {
        fetchDispute();
      }
    },
    [id, fetchDispute]
  );

  usePaymentStream(handleStreamEvent);

  const status = (dispute?.status || '').toLowerCase();
  const evidence = dispute?.evidence || [];
  const evidenceLimit = dispute?.evidence_limit ?? DEFAULT_EVIDENCE_LIMIT;
  const evidenceCount = evidence.length;
  const evidenceDeadline = dispute?.evidence_deadline || dispute?.evidence_deadline_at;
  const appealDeadline = dispute?.appeal_deadline || dispute?.appeal_deadline_at;

  const evidenceCountdown = useCountdown(evidenceDeadline);
  const appealCountdown = useCountdown(appealDeadline);

  const isParty = useMemo(() => {
    if (!walletAddress || !dispute) return false;
    const parties = [
      dispute.sender,
      dispute.recipient,
      dispute.agent,
      dispute.claimant,
      dispute.respondent,
    ].filter(Boolean);
    return parties.some((p) => String(p).toLowerCase() === String(walletAddress).toLowerCase());
  }, [walletAddress, dispute]);

  const canAddEvidence = useMemo(() => {
    if (!dispute) return false;
    if (status === 'resolved' || status === 'final' || status === 'claim_expired' || status === 'expired') {
      return false;
    }
    if (evidenceDeadline && evidenceCountdown.expired) return false;
    if (evidenceCount >= evidenceLimit) return false;
    return isParty;
  }, [dispute, status, evidenceDeadline, evidenceCountdown.expired, evidenceCount, evidenceLimit, isParty]);

  const canAppeal = useMemo(() => {
    if (!dispute) return false;
    if (status !== 'appeal_window' && status !== 'resolved') return false;
    if (!appealDeadline) return false;
    if (appealCountdown.expired) return false;
    if (dispute.appealed) return false;
    return isParty;
  }, [dispute, status, appealDeadline, appealCountdown.expired, isParty]);

  const canClaim = useMemo(() => {
    if (!dispute) return false;
    return Boolean(dispute.claim_expired) || status === 'claim_expired';
  }, [dispute, status]);

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);

    if (file.size > MAX_EVIDENCE_SIZE) {
      setUploadError(`File is too large. Maximum size is ${MAX_EVIDENCE_SIZE / (1024 * 1024)} MB.`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (evidenceCount >= evidenceLimit) {
      setUploadError(`Evidence limit reached (${evidenceLimit} items).`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    try {
      const formData = new FormData();
      formData.append('file', file);
      await api.post(`/api/disputes/${id}/evidence`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (progressEvent) => {
          if (progressEvent.total) {
            const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
            setUploadProgress(percent);
          }
        },
      });
      addToast?.('Evidence uploaded successfully', 'success');
      await fetchDispute();
    } catch (err) {
      const message =
        err?.response?.data?.message || err?.message || 'Failed to upload evidence';
      setUploadError(message);
      addToast?.(message, 'error');
    } finally {
      setUploading(false);
      setUploadProgress(0);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAppeal = async () => {
    setActionPending('appeal');
    try {
      await api.post(`/api/disputes/${id}/appeal`, {});
      addToast?.('Appeal submitted', 'success');
      await fetchDispute();
    } catch (err) {
      const message = err?.response?.data?.message || err?.message || 'Failed to submit appeal';
      addToast?.(message, 'error');
    } finally {
      setActionPending(null);
    }
  };

  const handleClaim = async () => {
    setActionPending('claim');
    try {
      await api.post(`/api/disputes/${id}/claim`, {});
      addToast?.('Claim submitted', 'success');
      await fetchDispute();
    } catch (err) {
      const message = err?.response?.data?.message || err?.message || 'Failed to claim';
      addToast?.(message, 'error');
    } finally {
      setActionPending(null);
    }
  };

  if (loading) {
    return (
      <div className="dispute-detail-page">
        <div className="dispute-loading">Loading dispute…</div>
      </div>
    );
  }

  if (error || !dispute) {
    return (
      <div className="dispute-detail-page">
        <div className="dispute-error">
          <p>{error || 'Dispute not found.'}</p>
          <button type="button" onClick={() => navigate('/disputes')}>
            Back to disputes
          </button>
        </div>
      </div>
    );
  }

  const outcome = dispute.outcome || dispute.resolution;
  const fundMovement = dispute.fund_movement || dispute.funds || dispute.transfers || [];
  const txHash = dispute.tx_hash || dispute.transaction_hash || dispute.resolution_tx_hash;

  return (
    <div className="dispute-detail-page">
      <header className="dispute-header">
        <div>
          <Link to="/disputes" className="dispute-back-link">
            ← All disputes
          </Link>
          <h1>Dispute #{dispute.id}</h1>
          <span className={`dispute-status status-${status || 'unknown'}`}>
            {STATUS_LABELS[status] || dispute.status || 'Unknown'}
          </span>
        </div>
        <div className="dispute-header-meta">
          <span>Opened {formatDate(dispute.created_at)}</span>
          {dispute.contract_id && (
            <span>
              Contract:{' '}
              <a
                href={getExplorerUrl('contract', dispute.contract_id)}
                target="_blank"
                rel="noopener noreferrer"
              >
                {shortenAddress(dispute.contract_id)}
              </a>
            </span>
          )}
        </div>
      </header>

      <section className="dispute-section">
        <h2>Timeline</h2>
        <StatusTimeline dispute={dispute} />
      </section>

      <section className="dispute-section">
        <h2>Parties</h2>
        <div className="dispute-parties">
          <PartyRow role="Sender" address={dispute.sender} />
          <PartyRow role="Recipient" address={dispute.recipient} />
          <PartyRow role="Agent" address={dispute.agent} />
        </div>
      </section>

      <section className="dispute-section">
        <h2>Evidence ({evidenceCount}/{evidenceLimit})</h2>
        {evidence.length === 0 ? (
          <p className="dispute-empty">No evidence has been submitted yet.</p>
        ) : (
          <ul className="evidence-list">
            {evidence.map((item, index) => (
              <li key={item.id || index} className="evidence-item">
                <div className="evidence-meta">
                  <span className="evidence-submitter">
                    Submitted by {shortenAddress(item.submitter || item.submitted_by || '')}
                  </span>
                  <span className="evidence-date">
                    {formatDate(item.created_at || item.submitted_at)}
                  </span>
                  <IntegrityBadge status={item.integrity_status || item.integrity} />
                </div>
                <div className="evidence-actions">
                  {item.filename && <span className="evidence-filename">{item.filename}</span>}
                  {(item.download_url || item.url) && (
                    <a
                      href={item.download_url || item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      download
                    >
                      Download
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {canAddEvidence && (
          <div className="evidence-upload">
            <label htmlFor="evidence-file" className="evidence-upload-label">
              Add evidence
            </label>
            <input
              id="evidence-file"
              ref={fileInputRef}
              type="file"
              onChange={handleFileChange}
              disabled={uploading}
            />
            {evidenceDeadline && !evidenceCountdown.expired && (
              <span className="countdown">
                Deadline in {formatCountdown(evidenceCountdown.remaining)}
              </span>
            )}
            {uploading && (
              <div className="upload-progress" role="progressbar" aria-valuenow={uploadProgress} aria-valuemin={0} aria-valuemax={100}>
                <div className="upload-progress-bar" style={{ width: `${uploadProgress}%` }} />
                <span>{uploadProgress}%</span>
              </div>
            )}
            {uploadError && <p className="upload-error">{uploadError}</p>}
          </div>
        )}

        {!canAddEvidence && evidenceCount >= evidenceLimit && (
          <p className="dispute-note">Evidence limit reached ({evidenceLimit} items).</p>
        )}
        {!canAddEvidence && evidenceDeadline && evidenceCountdown.expired && (
          <p className="dispute-note">The evidence submission deadline has passed.</p>
        )}
      </section>

      {(canAppeal || canClaim) && (
        <section className="dispute-section dispute-actions">
          <h2>Actions</h2>
          {canAppeal && (
            <div className="action-block">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleAppeal}
                disabled={actionPending === 'appeal'}
              >
                {actionPending === 'appeal' ? 'Submitting appeal…' : 'Appeal'}
              </button>
              <span className="countdown">
                Appeal window closes in {formatCountdown(appealCountdown.remaining)}
              </span>
            </div>
          )}
          {canClaim && (
            <div className="action-block">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleClaim}
                disabled={actionPending === 'claim'}
              >
                {actionPending === 'claim' ? 'Claiming…' : 'Claim'}
              </button>
              <span className="dispute-note">
                The dispute deadline has expired and funds can be claimed.
              </span>
            </div>
          )}
        </section>
      )}

      {(outcome || fundMovement.length > 0 || txHash) && (
        <section className="dispute-section">
          <h2>Outcome</h2>
          {outcome && (
            <p className="dispute-outcome">
              {typeof outcome === 'string' ? outcome : outcome.label || JSON.stringify(outcome)}
            </p>
          )}
          {fundMovement.length > 0 && (
            <ul className="fund-movement-list">
              {fundMovement.map((move, index) => (
                <li key={index} className="fund-movement-item">
                  <span>
                    {shortenAddress(move.from || '')} → {shortenAddress(move.to || '')}
                  </span>
                  <span className="fund-amount">
                    {move.amount} {move.asset || ''}
                  </span>
                  {(move.tx_hash || move.transaction_hash) && (
                    <a
                      href={getExplorerUrl('tx', move.tx_hash || move.transaction_hash)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      View on Stellar Explorer
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
          {txHash && (
            <a
              href={getExplorerUrl('tx', txHash)}
              target="_blank"
              rel="noopener noreferrer"
              className="explorer-link"
            >
              View resolution transaction on Stellar Explorer
            </a>
          )}
        </section>
      )}
    </div>
  );
}