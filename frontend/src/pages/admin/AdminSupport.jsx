import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../../components/ToastProvider';
import { apiFetch } from '../../utils/api';

const STATUS_OPTIONS = ['open', 'pending', 'resolved', 'closed'];
const PRIORITY_OPTIONS = ['low', 'normal', 'high', 'urgent'];

const STATUS_STYLES = {
  open: 'bg-blue-100 text-blue-800',
  pending: 'bg-yellow-100 text-yellow-800',
  resolved: 'bg-green-100 text-green-800',
  closed: 'bg-gray-200 text-gray-700',
};

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function statusBadge(status) {
  const key = String(status || '').toLowerCase();
  const cls = STATUS_STYLES[key] || 'bg-gray-100 text-gray-700';
  return (
    <span className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium ${cls}`}>
      {status || 'unknown'}
    </span>
  );
}

function ConfirmDialog({ open, title, children, confirmLabel, onConfirm, onCancel, busy }) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="w-full max-w-lg rounded-lg bg-white p-6 shadow-xl">
        <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
        <div className="mt-3 text-sm text-gray-700">{children}</div>
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Working…' : confirmLabel || 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
}

function TicketDetailDrawer({ ticketId, onClose, onUpdated }) {
  const { addToast } = useToast();
  const [ticket, setTicket] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [replyBody, setReplyBody] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);
  const [pendingStatus, setPendingStatus] = useState(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const loadTicket = useCallback(async () => {
    if (!ticketId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch(`/admin/support/tickets/${encodeURIComponent(ticketId)}`);
      setTicket(data?.ticket || data);
    } catch (err) {
      setError(err?.message || 'Failed to load ticket');
    } finally {
      setLoading(false);
    }
  }, [ticketId]);

  useEffect(() => {
    loadTicket();
  }, [loadTicket]);

  const messages = useMemo(() => {
    if (!ticket) return [];
    if (Array.isArray(ticket.messages)) return ticket.messages;
    if (Array.isArray(ticket.replies)) return ticket.replies;
    return [];
  }, [ticket]);

  const handleReply = async () => {
    const body = replyBody.trim();
    if (!body) {
      addToast({ type: 'error', message: 'Reply message cannot be empty.' });
      return;
    }
    setReplyBusy(true);
    try {
      await apiFetch(`/admin/support/tickets/${encodeURIComponent(ticketId)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ message: body }),
      });
      addToast({ type: 'success', message: 'Reply sent.' });
      setReplyBody('');
      await loadTicket();
      onUpdated?.();
    } catch (err) {
      addToast({ type: 'error', message: err?.message || 'Failed to send reply.' });
    } finally {
      setReplyBusy(false);
    }
  };

  const handleStatusChange = async () => {
    if (!pendingStatus) return;
    setStatusBusy(true);
    try {
      await apiFetch(`/admin/support/tickets/${encodeURIComponent(ticketId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: pendingStatus }),
      });
      addToast({ type: 'success', message: `Ticket status changed to ${pendingStatus}.` });
      setPendingStatus(null);
      await loadTicket();
      onUpdated?.();
    } catch (err) {
      addToast({ type: 'error', message: err?.message || 'Failed to update status.' });
    } finally {
      setStatusBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" role="dialog" aria-modal="true">
      <div className="flex h-full w-full max-w-xl flex-col bg-white shadow-xl">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h2 className="text-base font-semibold text-gray-900">
            Ticket {ticket?.id || ticketId}
          </h2>
          <button
            type="button"
            className="rounded px-2 py-1 text-sm text-gray-600 hover:bg-gray-100"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {loading && <p className="text-sm text-gray-500">Loading ticket…</p>}
          {error && (
            <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {error}
            </div>
          )}
          {!loading && !error && ticket && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <div className="text-gray-500">Subject</div>
                  <div className="font-medium text-gray-900">{ticket.subject || '—'}</div>
                </div>
                <div>
                  <div className="text-gray-500">Status</div>
                  <div>{statusBadge(ticket.status)}</div>
                </div>
                <div>
                  <div className="text-gray-500">Priority</div>
                  <div className="text-gray-900">{ticket.priority || '—'}</div>
                </div>
                <div>
                  <div className="text-gray-500">Created</div>
                  <div className="text-gray-900">{formatDate(ticket.createdAt || ticket.created_at)}</div>
                </div>
                <div>
                  <div className="text-gray-500">User</div>
                  <div className="text-gray-900">
                    {ticket.userId || ticket.user_id || ticket.user?.id || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-gray-500">Updated</div>
                  <div className="text-gray-900">{formatDate(ticket.updatedAt || ticket.updated_at)}</div>
                </div>
              </div>

              <div>
                <div className="mb-1 text-sm font-medium text-gray-700">Status transition</div>
                <div className="flex flex-wrap gap-2">
                  {STATUS_OPTIONS.filter((s) => s !== String(ticket.status || '').toLowerCase()).map(
                    (s) => (
                      <button
                        key={s}
                        type="button"
                        className="rounded border border-gray-300 px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
                        onClick={() => setPendingStatus(s)}
                      >
                        Mark {s}
                      </button>
                    ),
                  )}
                </div>
              </div>

              <div>
                <div className="mb-1 text-sm font-medium text-gray-700">Conversation</div>
                {messages.length === 0 ? (
                  <p className="text-sm text-gray-500">No messages yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {messages.map((m, idx) => (
                      <li
                        key={m.id || idx}
                        className="rounded border border-gray-200 bg-gray-50 p-3 text-sm"
                      >
                        <div className="mb-1 flex items-center justify-between text-xs text-gray-500">
                          <span>{m.author || m.sender || m.role || 'message'}</span>
                          <span>{formatDate(m.createdAt || m.created_at)}</span>
                        </div>
                        <div className="whitespace-pre-wrap text-gray-800">
                          {m.body || m.message || m.content || ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <label
                  htmlFor="admin-support-reply"
                  className="mb-1 block text-sm font-medium text-gray-700"
                >
                  Reply
                </label>
                <textarea
                  id="admin-support-reply"
                  className="w-full rounded border border-gray-300 p-2 text-sm"
                  rows={4}
                  value={replyBody}
                  onChange={(e) => setReplyBody(e.target.value)}
                  placeholder="Type your reply…"
                />
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    onClick={handleReply}
                    disabled={replyBusy}
                  >
                    {replyBusy ? 'Sending…' : 'Send reply'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingStatus)}
        title="Confirm status change"
        confirmLabel="Change status"
        busy={statusBusy}
        onConfirm={handleStatusChange}
        onCancel={() => setPendingStatus(null)}
      >
        <p>
          Change ticket <strong>{ticketId}</strong> status from{' '}
          <strong>{ticket?.status || 'unknown'}</strong> to <strong>{pendingStatus}</strong>?
        </p>
      </ConfirmDialog>
    </div>
  );
}

export default function AdminSupport() {
  const { addToast } = useToast();
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(null);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (priorityFilter) params.set('priority', priorityFilter);
      const query = params.toString();
      const data = await apiFetch(`/admin/support/tickets${query ? `?${query}` : ''}`);
      const list = Array.isArray(data) ? data : data?.tickets || data?.items || [];
      setTickets(list);
    } catch (err) {
      setError(err?.message || 'Failed to load support tickets');
      addToast({ type: 'error', message: err?.message || 'Failed to load support tickets.' });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, priorityFilter, addToast]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return tickets;
    return tickets.filter((t) => {
      const haystack = [t.id, t.subject, t.userId, t.user_id, t.email]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [tickets, search]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Support</h1>
          <p className="text-sm text-gray-500">Review and respond to support tickets.</p>
        </div>
        <button
          type="button"
          className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
          onClick={loadTickets}
          disabled={loading}
        >
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="support-status-filter" className="block text-xs text-gray-500">
            Status
          </label>
          <select
            id="support-status-filter"
            className="mt-1 rounded border border-gray-300 px-2 py-1.5 text-sm"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="support-priority-filter" className="block text-xs text-gray-500">
            Priority
          </label>
          <select
            id="support-priority-filter"
            className="mt-1 rounded border border-gray-300 px-2 py-1.5 text-sm"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
          >
            <option value="">All</option>
            {PRIORITY_OPTIONS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <div className="flex-1 min-w-[200px]">
          <label htmlFor="support-search" className="block text-xs text-gray-500">
            Search
          </label>
          <input
            id="support-search"
            type="search"
            className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Ticket ID, subject, user…"
          />
        </div>
      </div>

      {error && (
        <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded border border-gray-200">
        <table className="min-w-full divide-y divide-gray-200 text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-3 py-2 text-left font-medium text-gray-600">ID</th>
              <th className="px-3 py-2 text-left font-medium text-gray-600">Subject</th>
              <th className="px-3 py-2 text-left font-medium text-gray-600">Status</th>
              <th className="px-3 py-2 text-left font-medium text-gray-600">Priority</th>
              <th className="px-3 py-2 text-left font-medium text-gray-600">Created</th>
              <th className="px-3 py-2 text-right font-medium text-gray-600">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 bg-white">
            {loading && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                  Loading tickets…
                </td>
              </tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                  No support tickets found.
                </td>
              </tr>
            )}
            {!loading &&
              filtered.map((t) => (
                <tr key={t.id} className="hover:bg-gray-50">
                  <td className="px-3 py-2 font-mono text-xs text-gray-700">{t.id}</td>
                  <td className="px-3 py-2 text-gray-900">{t.subject || '—'}</td>
                  <td className="px-3 py-2">{statusBadge(t.status)}</td>
                  <td className="px-3 py-2 text-gray-700">{t.priority || '—'}</td>
                  <td className="px-3 py-2 text-gray-700">
                    {formatDate(t.createdAt || t.created_at)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-100"
                      onClick={() => setSelectedId(t.id)}
                    >
                      Open
                    </button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      <div className="text-xs text-gray-500">
        <Link to="/admin" className="text-blue-600 hover:underline">
          ← Back to admin overview
        </Link>
      </div>

      {selectedId && (
        <TicketDetailDrawer
          ticketId={selectedId}
          onClose={() => setSelectedId(null)}
          onUpdated={loadTickets}
        />
      )}
    </div>
  );
}