import React, { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../../api/client';

// Statuses from GET /api/admin/approvals (multisig_proposals.status).
const PENDING_STATUSES = ['pending', 'approved', 'executing'];
const HISTORY_STATUSES = ['executed', 'rejected', 'expired', 'cancelled', 'failed'];

const OPERATION_LABELS = {
  clawback: 'Clawback',
  issue: 'Issuance',
};

const STATUS_STYLES = {
  pending: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/30',
  approved: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
  executing: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
  executed: 'bg-green-500/10 text-green-300 border-green-500/30',
  rejected: 'bg-red-500/10 text-red-300 border-red-500/30',
  expired: 'bg-gray-700/50 text-gray-300 border-gray-600',
  cancelled: 'bg-gray-700/50 text-gray-300 border-gray-600',
  failed: 'bg-red-500/10 text-red-300 border-red-500/30',
};

/** Render a proposal's stored payload as "label: value" pairs. Unknown operations fall back to every key. */
function describePayload(operation, payload) {
  const p = payload || {};
  if (operation === 'clawback') {
    return [
      ['From', p.from],
      ['Asset', p.asset],
      ['Amount', p.amount],
    ];
  }
  if (operation === 'issue') {
    return [
      ['Recipient', p.recipient],
      ['Amount', p.amount],
    ];
  }
  return Object.entries(p).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
}

function formatCountdown(expiresAt, now) {
  if (!expiresAt) return '—';
  const ms = new Date(expiresAt).getTime() - now;
  if (Number.isNaN(ms)) return '—';
  if (ms <= 0) return 'Expired';
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${minutes}m left`;
  return `${minutes}m left`;
}

function ProposalRow({ proposal, now, busy, onReject, onExecute }) {
  const label = OPERATION_LABELS[proposal.operation] || proposal.operation;
  const isOpen = proposal.status === 'pending';
  const canExecute = proposal.status === 'approved';
  const expiresInMs = proposal.expires_at ? new Date(proposal.expires_at).getTime() - now : null;
  const isExpired = expiresInMs !== null && expiresInMs <= 0 && isOpen;

  return (
    <li className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3" data-testid="approval-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-white">{label}</span>
          <span className="text-xs text-gray-400">#{proposal.id}</span>
        </div>
        <span
          className={`text-xs font-medium px-2 py-1 rounded-full border ${STATUS_STYLES[proposal.status] || STATUS_STYLES.failed}`}
          data-testid="approval-status"
        >
          {proposal.status}
        </span>
      </div>

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
        {describePayload(proposal.operation, proposal.payload).map(([k, v]) => (
          <div key={k} className="flex gap-2 min-w-0">
            <dt className="text-gray-400 shrink-0">{k}:</dt>
            <dd className="text-white font-mono break-all">{v ?? '—'}</dd>
          </div>
        ))}
        <div className="flex gap-2">
          <dt className="text-gray-400">Proposer:</dt>
          <dd className="text-white font-mono break-all">{proposal.proposed_by || '—'}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-gray-400">Approvals so far:</dt>
          <dd className="text-white" data-testid="approval-count">{proposal.approval_count ?? 0}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-gray-400">Expiry:</dt>
          <dd className={isExpired ? 'text-red-300' : 'text-white'} data-testid="approval-expiry">
            {isOpen ? formatCountdown(proposal.expires_at, now) : '—'}
          </dd>
        </div>
      </dl>

      {proposal.last_error && (
        <p className="text-xs text-red-300 break-all">Last error: {proposal.last_error}</p>
      )}

      {isOpen && (
        <div className="flex flex-wrap gap-2 pt-1">
          {/* Approve needs a raw ed25519 signature over the proposal hash (POST /approve).
              The API does not expose that hash yet, and LedgerSignModal signs transaction XDR, so this stays disabled. */}
          <button
            type="button"
            disabled
            title="Approving needs a hash-signing flow that is not available yet"
            className="bg-primary-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold px-4 py-2 rounded-lg"
          >
            Approve
          </button>
          <button
            type="button"
            onClick={() => onReject(proposal)}
            disabled={busy}
            className="bg-gray-800 hover:bg-gray-700 disabled:opacity-50 text-white text-sm font-semibold px-4 py-2 rounded-lg"
          >
            Reject
          </button>
        </div>
      )}

      {proposal.status === 'approved' && (
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={() => onExecute(proposal)}
            disabled={!canExecute || busy}
            className="bg-green-600 hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold px-4 py-2 rounded-lg"
          >
            Execute
          </button>
        </div>
      )}
    </li>
  );
}

export default function AdminApprovals() {
  const [proposals, setProposals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('pending');
  const [busyId, setBusyId] = useState(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.get('/api/admin/approvals');
      setProposals(data?.data || []);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load approvals.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Tick once a second so expiry countdowns stay live.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const visible = useMemo(() => {
    const wanted = tab === 'pending' ? PENDING_STATUSES : HISTORY_STATUSES;
    return proposals.filter((p) => wanted.includes(p.status));
  }, [proposals, tab]);

  const runAction = async (proposal, action, successMessage) => {
    setBusyId(proposal.id);
    try {
      await action();
      toast.success(successMessage);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = (proposal) => {
    if (!window.confirm(`Reject proposal #${proposal.id}? This cannot be undone.`)) return;
    runAction(
      proposal,
      () => api.post(`/api/admin/approvals/${proposal.id}/reject`),
      'Proposal rejected'
    );
  };

  const handleExecute = (proposal) => {
    if (!window.confirm(`Execute proposal #${proposal.id}? This performs the operation on-chain.`)) return;
    runAction(
      proposal,
      () => api.post(`/api/admin/approvals/${proposal.id}/execute`),
      'Proposal executed'
    );
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-white">Multisig approvals</h2>
        <div role="tablist" className="flex gap-2">
          {[
            { key: 'pending', label: 'Pending' },
            { key: 'history', label: 'History' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={`text-sm px-3 py-1.5 rounded-lg border ${
                tab === t.key
                  ? 'bg-gray-800 border-gray-500 text-white'
                  : 'border-gray-700 text-gray-400 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      {loading && <p className="text-sm text-gray-400" role="status">Loading proposals…</p>}

      {!loading && error && (
        <div role="alert" className="flex items-center justify-between gap-3 text-sm text-red-300">
          <span>{error}</span>
          <button type="button" onClick={load} className="underline">Retry</button>
        </div>
      )}

      {!loading && !error && visible.length === 0 && (
        <p className="text-sm text-gray-400" data-testid="approvals-empty">
          {tab === 'pending' ? 'No pending proposals.' : 'No past proposals.'}
        </p>
      )}

      {!loading && !error && visible.length > 0 && (
        <ul className="space-y-3">
          {visible.map((proposal) => (
            <ProposalRow
              key={proposal.id}
              proposal={proposal}
              now={now}
              busy={busyId === proposal.id}
              onReject={handleReject}
              onExecute={handleExecute}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
