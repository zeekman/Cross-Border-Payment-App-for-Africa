import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Plus, Webhook, Copy, CheckCheck, RefreshCw, ChevronDown, ChevronUp, X } from 'lucide-react';
import api from '../utils/api';
import toast from 'react-hot-toast';
import WebhookVerifyPanel, { prettyBody } from '../components/WebhookVerifyPanel';
import { useTranslation } from 'react-i18next';
import { apiErrorMessage } from '../utils/apiError';

// Fallback used until GET /webhooks/events (the source of truth) responds.
const FALLBACK_EVENTS = [
  'payment.sent',
  'payment.received',
  'payment.failed',
  'escrow.cancelled',
  'claimable_balance.expired',
  'claimable_balance.expiring_soon',
].map((name) => ({ name, description: '' }));

const HEALTH_STYLES = {
  healthy: 'bg-green-500/20 text-green-400',
  failing: 'bg-yellow-500/20 text-yellow-400',
  disabled: 'bg-red-500/20 text-red-400',
};
const HEALTH_LABELS = { healthy: 'Healthy', failing: 'Failing', disabled: 'Disabled' };
const PAGE_SIZE = 20;
const STATUS_STYLES = {
  delivered: 'bg-green-500/20 text-green-400',
  failed: 'bg-red-500/20 text-red-400',
  pending: 'bg-yellow-500/20 text-yellow-400',
};
const BODY_PREVIEW_CHARS = 1024;
const COUNT_PAGE_SIZE = 100;
const COUNT_MAX_PAGES = 20;
// Header names that could carry a credential. The signature header is deliberately not in this list.
const SECRET_HEADER_RE = /secret|authorization|cookie|api[-_]?key|token/i;

export function healthStatus(wh) {
  if (wh.health?.status) return wh.health.status;
  if (wh.disabled_at || !wh.active) return 'disabled';
  return (wh.consecutive_failures || 0) > 0 ? 'failing' : 'healthy';
}

function statusLabel(d) {
  if (d.status === 'delivered') return 'Success';
  if (d.status === 'failed') return `Failed ${d.status_code || '(no response)'}`;
  return 'Pending';
}

function formatHeaders(headers) {
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${SECRET_HEADER_RE.test(k) ? '[redacted]' : v}`)
    .join('\n');
}

// Counts failed attempts since `sinceMs` by walking the newest-first list. Stops at the first older row.
async function countFailedSince(webhookId, sinceMs) {
  let count = 0;
  let cursor = null;
  for (let i = 0; i < COUNT_MAX_PAGES; i++) {
    const { data } = await api.get(`/webhooks/${webhookId}/deliveries`, {
      params: { status: 'failed', limit: COUNT_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
    });
    const inRange = data.deliveries.filter((d) => new Date(d.created_at).getTime() >= sinceMs);
    count += inRange.length;
    cursor = data.next_cursor;
    if (!cursor || inRange.length < data.deliveries.length) return { count, capped: false };
  }
  return { count, capped: true };
}

// FE-203: per-endpoint health summary.
function EndpointHealth({ wh, onReenable, reenabling, locale }) {
  const status = healthStatus(wh);
  const h = wh.health || {};
  const fmt = (d) => (d ? new Date(d).toLocaleString(locale) : 'Never');
  return (
    <div className="bg-gray-800 rounded-xl px-3 py-2 space-y-1.5" data-testid={`health-${wh.id}`}>
      <div className="flex items-center justify-between">
        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${HEALTH_STYLES[status]}`}>{HEALTH_LABELS[status]}</span>
        <span className="text-xs text-gray-400">
          24h success: {h.success_rate_24h != null ? `${h.success_rate_24h}%` : '—'}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-x-3 text-xs text-gray-500">
        <span>Last success: {fmt(h.last_success_at)}</span>
        <span>Consecutive failures: {h.consecutive_failures ?? wh.consecutive_failures ?? 0}</span>
        {h.pending_deliveries > 0 && <span>Queued for retry: {h.pending_deliveries}</span>}
      </div>
      {status === 'disabled' && (
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-xs text-red-400">
            {wh.disabled_reason || 'Disabled after repeated delivery failures'}
            {wh.disabled_at && ` (${fmt(wh.disabled_at)})`}
          </span>
          <button
            onClick={() => onReenable(wh.id)}
            disabled={reenabling}
            className="shrink-0 text-xs text-primary-400 hover:text-primary-300 disabled:opacity-50 flex items-center gap-1"
          >
            <RefreshCw size={10} className={reenabling ? 'animate-spin' : ''} />
            {reenabling ? 'Testing…' : 'Re-enable'}
          </button>
        </div>
      )}
    </div>
  );
}

function DeliveryDrawer({ delivery, onClose, onRedeliver, redelivering, onVerify }) {
  const { t } = useTranslation();
  const body = prettyBody(delivery.payload);
  const response = delivery.response_body || '';
  const truncated = response.length > BODY_PREVIEW_CHARS;

  const copyBody = () => {
    navigator.clipboard.writeText(body)
      .then(() => toast.success('Copied request body'))
      .catch(() => toast.error(t('webhooks.copyFailed')));
  };

  return (
    <div className="fixed inset-0 z-20 flex justify-end bg-black/60" role="dialog" aria-modal="true" aria-label="Delivery details" onClick={onClose}>
      <div className="bg-gray-900 w-full max-w-md h-full overflow-y-auto p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-mono text-sm text-white break-all">{delivery.event_type}</p>
            <p className="font-mono text-xs text-gray-500 break-all">{delivery.event_id || delivery.id}</p>
          </div>
          <button onClick={onClose} aria-label="Close delivery details" className="text-gray-400 hover:text-white shrink-0">
            <X size={18} />
          </button>
        </div>
        <p className="text-xs text-gray-400">
          {statusLabel(delivery)} · attempt {delivery.attempt}/{delivery.max_attempts}
        </p>

        <section className="space-y-1.5">
          <h4 className="text-xs font-semibold text-gray-300">{t('webhookVerify.requestHeaders')}</h4>
          {delivery.request_headers ? (
            <pre className="bg-gray-800 rounded-xl p-3 text-xs text-gray-300 overflow-x-auto">{formatHeaders(delivery.request_headers)}</pre>
          ) : (
            <p className="text-xs text-gray-500">{t('webhookVerify.headersUnavailable')}</p>
          )}
        </section>

        <section className="space-y-1.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-gray-300">Request body</h4>
            {body && (
              <button onClick={copyBody} className="text-xs text-primary-400 hover:text-primary-300 flex items-center gap-1">
                <Copy size={12} /> Copy
              </button>
            )}
          </div>
          <pre className="bg-gray-800 rounded-xl p-3 text-xs text-gray-300 overflow-x-auto max-h-64">{body || 'Request body was not recorded.'}</pre>
        </section>

        <section className="space-y-1.5">
          <h4 className="text-xs font-semibold text-gray-300">Response</h4>
          <p className="text-xs text-gray-400">HTTP {delivery.status_code ?? '—'}</p>
          {delivery.error_message && <p className="text-xs text-red-400 break-words">{delivery.error_message}</p>}
          {response && (
            <pre className="bg-gray-800 rounded-xl p-3 text-xs text-gray-300 overflow-x-auto max-h-48">
              {truncated ? `${response.slice(0, BODY_PREVIEW_CHARS)}…` : response}
            </pre>
          )}
          {truncated && <p className="text-xs text-gray-500">Truncated to {BODY_PREVIEW_CHARS} characters.</p>}
        </section>

        <div className="flex gap-2 pt-2">
          {delivery.status === 'failed' && (
            <button
              onClick={() => onRedeliver(delivery.id)}
              disabled={redelivering}
              className="flex-1 py-2 rounded-xl bg-primary-500 hover:bg-primary-600 text-white text-sm disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              <RefreshCw size={14} className={redelivering ? 'animate-spin' : ''} /> Redeliver
            </button>
          )}
          <button
            onClick={() => onVerify(delivery)}
            className="flex-1 py-2 rounded-xl bg-gray-800 text-gray-300 text-sm hover:text-white transition-colors"
          >
            Verify this delivery
          </button>
        </div>
      </div>
    </div>
  );
}

function DeliveryLog({ webhookId, onVerify }) {
  const { t, i18n } = useTranslation();
  const [deliveries, setDeliveries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  // Keyset pagination: `cursor` is the page on screen, `cursorHistory` the pages before it.
  const [cursor, setCursor] = useState(null);
  const [cursorHistory, setCursorHistory] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [selected, setSelected] = useState(null);
  const [redelivering, setRedelivering] = useState(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkSince, setBulkSince] = useState('');
  const [bulkReview, setBulkReview] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const loadDeliveries = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get(`/webhooks/${webhookId}/deliveries`, {
        params: {
          limit: PAGE_SIZE,
          ...(statusFilter ? { status: statusFilter } : {}),
          ...(cursor ? { cursor } : {}),
        },
      });
      setDeliveries(data.deliveries);
      setNextCursor(data.next_cursor || null);
    } catch {
      toast.error(t('webhooks.loadLogsFailed'));
    } finally {
      setLoading(false);
    }
  }, [webhookId, statusFilter, cursor, t]);

  useEffect(() => {
    if (expanded) loadDeliveries();
  }, [expanded, loadDeliveries]);

  const changeStatus = (value) => {
    setStatusFilter(value);
    setCursor(null);
    setCursorHistory([]);
  };
  const goNext = () => {
    setCursorHistory((h) => [...h, cursor]);
    setCursor(nextCursor);
  };
  const goPrev = () => {
    setCursor(cursorHistory[cursorHistory.length - 1] ?? null);
    setCursorHistory((h) => h.slice(0, -1));
  };

  const handleRedeliver = async (deliveryId) => {
    setRedelivering(deliveryId);
    try {
      await api.post(`/webhooks/${webhookId}/deliveries/${deliveryId}/redeliver`);
      toast.success('Redelivery queued');
      setSelected(null);
      await loadDeliveries();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Redelivery failed');
    } finally {
      setRedelivering(null);
    }
  };

  const reviewBulk = async () => {
    const sinceMs = new Date(bulkSince).getTime();
    if (Number.isNaN(sinceMs)) return;
    setBulkBusy(true);
    try {
      const { count, capped } = await countFailedSince(webhookId, sinceMs);
      setBulkReview({ since: new Date(sinceMs).toISOString(), count, capped });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not count failed deliveries');
    } finally {
      setBulkBusy(false);
    }
  };

  const confirmBulk = async () => {
    setBulkBusy(true);
    try {
      const { data } = await api.post(`/webhooks/${webhookId}/redeliver-failed`, null, {
        params: { since: bulkReview.since },
      });
      toast.success(`Queued ${data.enqueued} redeliveries${data.capped ? ` (capped at ${data.cap} events)` : ''}`);
      setBulkReview(null);
      setBulkOpen(false);
      await loadDeliveries();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Bulk redelivery failed');
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="border-t border-gray-700 pt-2 mt-2">
      <button
        onClick={() => setExpanded(s => !s)}
        className="flex items-center gap-2 text-xs text-gray-400 hover:text-gray-300 transition-colors"
      >
        {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        {expanded ? t('webhooks.hideLog') : t('webhooks.showLog')}
        {!expanded && deliveries.length > 0 && (
          <span className="text-gray-600">({deliveries.length})</span>
        )}
      </button>
      {expanded && (
        <div className="mt-2">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <select
              aria-label="Filter deliveries by status"
              value={statusFilter}
              onChange={(e) => changeStatus(e.target.value)}
              className="bg-gray-800 text-xs text-gray-300 rounded-lg px-2 py-1"
            >
              <option value="">All statuses</option>
              <option value="delivered">Success</option>
              <option value="failed">Failed</option>
              <option value="pending">Pending</option>
            </select>
            <button
              onClick={() => { setBulkOpen((o) => !o); setBulkReview(null); }}
              className="ml-auto text-xs text-primary-400 hover:text-primary-300"
            >
              Redeliver all failed since…
            </button>
          </div>

          {bulkOpen && (
            <div className="bg-gray-800 rounded-lg p-3 mb-2 space-y-2 text-xs">
              <label className="block text-gray-400">
                Failed since
                <input
                  type="datetime-local"
                  value={bulkSince}
                  onChange={(e) => { setBulkSince(e.target.value); setBulkReview(null); }}
                  className="mt-1 w-full bg-gray-900 rounded-lg px-2 py-1 text-gray-200"
                />
              </label>
              {!bulkReview ? (
                <button
                  onClick={reviewBulk}
                  disabled={!bulkSince || bulkBusy}
                  className="w-full py-1.5 rounded-lg bg-gray-900 text-gray-300 disabled:opacity-50"
                >
                  {bulkBusy ? 'Counting…' : 'Count failed deliveries'}
                </button>
              ) : (
                <div className="space-y-2">
                  <p className="text-gray-300">
                    Redeliver up to {bulkReview.count}{bulkReview.capped ? '+' : ''} failed attempts since{' '}
                    {new Date(bulkReview.since).toLocaleString(i18n.language)}? Events that already have a delivered
                    attempt are skipped.
                  </p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setBulkReview(null)}
                      disabled={bulkBusy}
                      className="flex-1 py-1.5 rounded-lg bg-gray-900 text-gray-300 disabled:opacity-50"
                    >
                      {t('webhooks.cancel')}
                    </button>
                    <button
                      onClick={confirmBulk}
                      disabled={bulkBusy || bulkReview.count === 0}
                      className="flex-1 py-1.5 rounded-lg bg-primary-500 text-white disabled:opacity-50"
                    >
                      {bulkBusy ? 'Queuing…' : 'Redeliver'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {loading ? (
            <div className="flex justify-center py-4">
              <div className="w-4 h-4 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
            </div>
          ) : deliveries.length === 0 ? (
            <p className="text-xs text-gray-500 py-3 text-center">{t('webhooks.noDeliveries')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left text-gray-400">
                <thead className="text-gray-500">
                  <tr>
                    <th className="font-medium py-1 pr-2">Event</th>
                    <th className="font-medium py-1 pr-2">Event ID</th>
                    <th className="font-medium py-1 pr-2">Status</th>
                    <th className="font-medium py-1 pr-2">Attempts</th>
                    <th className="font-medium py-1 pr-2">Latency</th>
                    <th className="font-medium py-1">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <tr key={d.id} className="border-t border-gray-800">
                      <td className="py-1.5 pr-2">
                        <button onClick={() => setSelected(d)} className="font-mono text-gray-300 hover:text-white text-left break-all">
                          {d.event_type}
                        </button>
                      </td>
                      <td className="py-1.5 pr-2 font-mono max-w-[7rem] truncate" title={d.event_id}>{d.event_id || '—'}</td>
                      <td className="py-1.5 pr-2">
                        <span className={`px-1.5 py-0.5 rounded font-medium whitespace-nowrap ${STATUS_STYLES[d.status] || STATUS_STYLES.pending}`}>
                          {statusLabel(d)}
                        </span>
                      </td>
                      <td className="py-1.5 pr-2 whitespace-nowrap">{d.attempt}/{d.max_attempts}</td>
                      <td className="py-1.5 pr-2 whitespace-nowrap">{d.latency_ms != null ? `${d.latency_ms}ms` : '—'}</td>
                      <td className="py-1.5 whitespace-nowrap">{new Date(d.created_at).toLocaleString(i18n.language)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(cursorHistory.length > 0 || nextCursor) && (
            <div className="flex justify-between mt-2 text-xs">
              <button onClick={goPrev} disabled={cursorHistory.length === 0 || loading} className="text-gray-400 disabled:opacity-40">Previous</button>
              <span className="text-gray-500">Page {cursorHistory.length + 1}</span>
              <button onClick={goNext} disabled={!nextCursor || loading} className="text-gray-400 disabled:opacity-40">Next</button>
            </div>
          )}
          <button
            onClick={loadDeliveries}
            disabled={loading}
            className="text-xs text-gray-500 hover:text-gray-400 mt-2 flex items-center gap-1"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> {t('webhooks.refresh')}
          </button>
        </div>
      )}

      {selected && (
        <DeliveryDrawer
          delivery={selected}
          onClose={() => setSelected(null)}
          onRedeliver={handleRedeliver}
          redelivering={redelivering === selected.id}
          onVerify={(d) => { setSelected(null); onVerify(d); }}
        />
      )}
    </div>
  );
}

export default function Webhooks() {
  const { t, i18n } = useTranslation();
  const [webhooks, setWebhooks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ url: '', events: [] });
  const [submitting, setSubmitting] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState(null);
  const [rotateConfirm, setRotateConfirm] = useState(null);
  const [rotating, setRotating] = useState(null);
  const revealTimerRef = useRef(null);
  const [copied, setCopied] = useState(null);
  const [availableEvents, setAvailableEvents] = useState(FALLBACK_EVENTS);
  const [reenabling, setReenabling] = useState(null);
  const [verifyDelivery, setVerifyDelivery] = useState(null);

  const loadWebhooks = useCallback(() => api.get('/webhooks')
    .then(r => {
      const list = r.data.webhooks.map(({ secret: _secret, ...webhook }) => webhook);
      setWebhooks(list);
      return list;
    }), []);

  useEffect(() => {
    api.get('/webhooks/events')
      .then(r => setAvailableEvents(r.data.events))
      .catch(() => {});
    loadWebhooks()
      .then((list) => {
        // In-app notice when the backend has auto-disabled an endpoint.
        const disabled = list.filter((wh) => healthStatus(wh) === 'disabled' && wh.disabled_at);
        if (disabled.length) {
          toast.error(`${disabled.length} webhook endpoint${disabled.length > 1 ? 's were' : ' was'} disabled after repeated failures.`, { id: 'webhooks-disabled' });
        }
      })
      .catch(() => toast.error(t('webhooks.loadFailed')))
      .finally(() => setLoading(false));
    return () => clearTimeout(revealTimerRef.current);
  }, [t, loadWebhooks]);

  const handleReenable = async (webhookId) => {
    setReenabling(webhookId);
    try {
      await api.post(`/webhooks/${webhookId}/reenable`);
      toast.success('Test delivery succeeded. Endpoint re-enabled.');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Re-enable failed');
    } finally {
      await loadWebhooks().catch(() => {});
      setReenabling(null);
    }
  };

  const revealSecretOnce = (webhookId, secret, overlapHours = null) => {
    clearTimeout(revealTimerRef.current);
    setRevealedSecret({ id: webhookId, secret, overlapHours });
    revealTimerRef.current = setTimeout(() => setRevealedSecret(null), 30000);
  };

  const toggleEvent = (event) => {
    setForm(f => ({
      ...f,
      events: f.events.includes(event) ? f.events.filter(e => e !== event) : [...f.events, event],
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.url.startsWith('https://')) {
      toast.error(t('webhooks.httpsRequired'));
      return;
    }
    if (!form.events.length) {
      toast.error(t('webhooks.selectEvent'));
      return;
    }
    setSubmitting(true);
    try {
      const { data } = await api.post('/webhooks', form);
      const { secret, ...webhook } = data;
      setWebhooks(prev => [webhook, ...prev]);
      revealSecretOnce(data.id, secret);
      setForm({ url: '', events: [] });
      setShowForm(false);
      toast.success(t('webhooks.createdToast'));
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const copySecret = (id, secret) => {
    navigator.clipboard.writeText(secret).catch(() => toast.error(t('webhooks.copyFailed')));
    setCopied(id);
    setTimeout(() => setCopied(null), 2000);
  };

  const rotateSecret = async (webhookId) => {
    setRotating(webhookId);
    try {
      const { data } = await api.post(`/webhooks/${webhookId}/rotate-secret`);
      const { secret, rotation_overlap_hours: overlapHours, ...webhook } = data;
      setWebhooks(prev => prev.map(wh => wh.id === webhookId ? webhook : wh));
      revealSecretOnce(webhookId, secret, overlapHours);
      setRotateConfirm(null);
      toast.success(t('webhooks.rotatedToast', { hours: data.rotation_overlap_hours || 24 }));
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setRotating(null);
    }
  };

  const prefillVerify = (delivery) => {
    setVerifyDelivery(delivery);
    document.getElementById('verify-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="px-4 py-6 max-w-lg mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold text-white">{t('webhooks.title')}</h2>
        <button
          onClick={() => setShowForm(s => !s)}
          className="flex items-center gap-1.5 text-sm bg-primary-500 hover:bg-primary-600 text-white px-3 py-2 rounded-xl transition-colors"
        >
          <Plus size={16} /> {t('webhooks.add')}
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="bg-gray-900 rounded-2xl p-5 space-y-4">
          <div>
            <label className="text-sm text-gray-400 mb-1 block">{t('webhooks.endpointUrl')}</label>
            <input
              type="url"
              required
              placeholder="https://example.com/webhook"
              value={form.url}
              onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
              className="w-full bg-gray-800 rounded-xl px-3 py-2.5 text-white text-sm placeholder-gray-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            />
          </div>
          <div>
            <label className="text-sm text-gray-400 mb-2 block">{t('webhooks.events')}</label>
            <div className="space-y-2">
              {availableEvents.map(({ name: event, description }) => (
                <label key={event} className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.events.includes(event)}
                    onChange={() => toggleEvent(event)}
                    className="accent-primary-500 w-4 h-4"
                  />
                  <span className="text-sm text-gray-300">
                    <span className="font-mono">{event}</span>
                    {description && <span className="block text-xs text-gray-500">{description}</span>}
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="flex-1 py-2.5 rounded-xl bg-gray-800 text-gray-400 text-sm hover:text-white transition-colors"
            >
              {t('webhooks.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 py-2.5 rounded-xl bg-primary-500 hover:bg-primary-600 text-white text-sm font-medium transition-colors disabled:opacity-50"
            >
              {submitting ? t('webhooks.creating') : t('webhooks.create')}
            </button>
          </div>
        </form>
      )}

      <WebhookVerifyPanel delivery={verifyDelivery} onClearDelivery={() => setVerifyDelivery(null)} />

      {loading ? (
        <div className="flex justify-center py-10" role="status" aria-label={t('webhooks.loading')}>
          <div className="w-6 h-6 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : webhooks.length === 0 ? (
        <div className="bg-gray-900 rounded-2xl p-8 text-center">
          <Webhook size={32} className="text-gray-600 mx-auto mb-3" />
          <p className="text-gray-500 text-sm">{t('webhooks.empty')}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {webhooks.map(wh => (
            <div key={wh.id} className="bg-gray-900 rounded-2xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm text-white font-mono break-all">{wh.url}</p>
                <span className={`shrink-0 text-xs px-2 py-0.5 rounded-full font-medium ${wh.active ? 'bg-green-500/20 text-green-400' : 'bg-gray-700 text-gray-400'}`}>
                  {wh.active ? t('webhooks.active') : t('webhooks.inactive')}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {wh.events.map(ev => (
                  <span key={ev} className="text-xs bg-gray-800 text-gray-300 font-mono px-2 py-0.5 rounded-lg">{ev}</span>
                ))}
              </div>
              {(wh.secret || wh.secret_masked) && (
                <div className="bg-gray-800 rounded-xl px-3 py-2 flex items-center gap-2">
                  <span className="text-xs text-gray-400 shrink-0">{t('webhooks.secret')}</span>
                  <span className="text-xs font-mono text-yellow-400 flex-1 truncate">
                    {revealedSecret?.id === wh.id ? revealedSecret.secret : (wh.secret_masked || '****')}
                  </span>
                  <button onClick={() => {
                    setRotateConfirm(wh.id);
                  }} disabled={rotating === wh.id} className="text-gray-500 hover:text-gray-300 shrink-0 flex items-center gap-1 text-xs">
                    <RefreshCw size={14} className={rotating === wh.id ? 'animate-spin' : ''} /> {t('webhooks.rotate')}
                  </button>
                  {revealedSecret?.id === wh.id && (
                    <button onClick={() => copySecret(wh.id, revealedSecret.secret)} aria-label={t('webhooks.copySecret')} className="text-gray-500 hover:text-gray-300 shrink-0">
                      {copied === wh.id ? <CheckCheck size={14} className="text-primary-500" /> : <Copy size={14} />}
                    </button>
                  )}
                  {revealedSecret?.id === wh.id && revealedSecret.overlapHours && (
                    <p className="basis-full text-xs text-yellow-300">
                      {t('webhooks.newSecretShown', { hours: revealedSecret.overlapHours })}
                    </p>
                  )}
                  {rotateConfirm === wh.id && (
                    <div className="fixed inset-0 z-10 flex items-center justify-center bg-black/60 px-4">
                      <div className="bg-gray-900 rounded-xl p-5 max-w-sm w-full space-y-3">
                        <p className="text-sm text-white font-medium">{t('webhooks.rotateTitle')}</p>
                        <p className="text-xs text-gray-400">{t('webhooks.rotateBody')}</p>
                        <div className="flex gap-2">
                          <button onClick={() => setRotateConfirm(null)} className="flex-1 py-2 rounded-lg bg-gray-800 text-gray-300 text-sm">{t('webhooks.cancel')}</button>
                          <button onClick={() => rotateSecret(wh.id)} disabled={rotating === wh.id} className="flex-1 py-2 rounded-lg bg-primary-500 text-white text-sm disabled:opacity-50">{rotating === wh.id ? t('webhooks.rotating') : t('webhooks.rotateConfirm')}</button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
              <div className="flex items-center justify-between">
                <p className="text-xs text-gray-600">{t('webhooks.created', { date: new Date(wh.created_at).toLocaleDateString(i18n.language) })}</p>
              </div>
              <EndpointHealth wh={wh} onReenable={handleReenable} reenabling={reenabling === wh.id} locale={i18n.language} />
              <DeliveryLog webhookId={wh.id} onVerify={prefillVerify} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
