import React, { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import api from '../../utils/api';
import { getErrorMessage } from '../../utils/apiError';
import { usePushNotifications } from '../../hooks/usePushNotifications';

const SAVE_DEBOUNCE_MS = 600;
const SAVED_VISIBLE_MS = 2000;

// Rows and columns mirror backend/src/services/notificationPreferences.js.
// `lockedChannels` are channels the user cannot turn off for that event.
const EVENT_ROWS = [
  { id: 'payment_received', label: 'Payment received' },
  { id: 'payment_sent', label: 'Payment sent' },
  { id: 'payment_failed', label: 'Payment failed' },
  { id: 'request_received', label: 'Payment request received' },
  { id: 'scheduled_payment_executed', label: 'Scheduled payment executed' },
  { id: 'kyc_status_changed', label: 'KYC status changes' },
  { id: 'escrow_update', label: 'Escrow updates' },
  { id: 'dispute_update', label: 'Dispute updates' },
  { id: 'system_update', label: 'System notices' },
  { id: 'security_alert', label: 'Security alerts', lockedChannels: ['email'] },
  { id: 'marketing', label: 'Marketing (optional)' },
];

const CHANNELS = [
  { id: 'email', label: 'Email' },
  { id: 'sms', label: 'SMS' },
  { id: 'push', label: 'Push' },
  { id: 'inbox', label: 'In-app' },
];

function readPermission() {
  return typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';
}

function flatten(batch) {
  return Object.entries(batch).flatMap(([eventType, channels]) =>
    Object.entries(channels).map(([channel, value]) => ({ eventType, channel, value })),
  );
}

function withCells(matrix, cells) {
  const next = { ...matrix };
  for (const { eventType, channel, value } of cells) {
    next[eventType] = { ...next[eventType], [channel]: value };
  }
  return next;
}

/**
 * Profile → Notifications (#1702). Matrix of event types × channels backed by
 * GET/PUT /notifications/preferences. Toggles update optimistically, saves are
 * debounced, failed cells roll back to the last server-confirmed value.
 */
export default function NotificationPreferences() {
  const { t } = useTranslation();
  const push = usePushNotifications();
  const [matrix, setMatrix] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveState, setSaveState] = useState('idle'); // idle | pending | saving | saved
  const [permission, setPermission] = useState(readPermission);
  const committedRef = useRef(null); // last server-confirmed matrix
  const pendingRef = useRef({}); // { [eventType]: { [channel]: boolean } } not yet sent
  const debounceRef = useRef(null);
  const savedRef = useRef(null);
  const flushRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/notifications/preferences')
      .then(({ data }) => {
        if (cancelled) return;
        committedRef.current = data.preferences;
        setMatrix(data.preferences);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The browser permission can change in site settings; re-read it when the user returns.
  useEffect(() => {
    const refresh = () => setPermission(readPermission());
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const flush = async () => {
    clearTimeout(debounceRef.current);
    const batch = pendingRef.current;
    const cells = flatten(batch);
    if (cells.length === 0) return;
    pendingRef.current = {};
    setSaveState('saving');
    try {
      await api.put('/notifications/preferences', { preferences: batch });
      for (const { eventType, channel, value } of cells) {
        committedRef.current = withCells(committedRef.current, [{ eventType, channel, value }]);
      }
      setSaveState('saved');
      clearTimeout(savedRef.current);
      savedRef.current = setTimeout(() => setSaveState('idle'), SAVED_VISIBLE_MS);
    } catch (err) {
      // Roll back only cells that were not changed again while this request was in flight.
      const reverts = cells
        .filter(({ eventType, channel }) => pendingRef.current[eventType]?.[channel] === undefined)
        .map(({ eventType, channel }) => ({
          eventType,
          channel,
          value: committedRef.current[eventType][channel],
        }));
      setMatrix((prev) => withCells(prev, reverts));
      setSaveState('idle');
      toast.error(getErrorMessage(err, t, 'errors.generic'));
    }
  };
  flushRef.current = flush;

  // Don't lose a pending change if the user leaves Profile within the debounce window.
  useEffect(() => {
    return () => {
      clearTimeout(savedRef.current);
      if (Object.keys(pendingRef.current).length > 0) flushRef.current?.();
      else clearTimeout(debounceRef.current);
    };
  }, []);

  const queueCells = (cells) => {
    setMatrix((prev) => withCells(prev, cells));
    for (const { eventType, channel, value } of cells) {
      pendingRef.current[eventType] = { ...pendingRef.current[eventType], [channel]: value };
    }
    setSaveState('pending');
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => flushRef.current?.(), SAVE_DEBOUNCE_MS);
  };

  const toggle = async (row, channel, nextValue) => {
    if (channel === 'push' && nextValue && permission !== 'granted') {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== 'granted') return;
      if (!push.subscribed) await push.subscribe();
    }
    queueCells([{ eventType: row.id, channel, value: nextValue }]);
  };

  const pushBlocked = permission === 'denied' || permission === 'unsupported';

  const renderCell = (row, channel) => {
    const locked = Boolean(row.lockedChannels?.includes(channel.id));
    const disabled = locked || (channel.id === 'push' && pushBlocked);
    // The push column reflects the browser permission, not just the stored preference.
    const stored = Boolean(matrix[row.id]?.[channel.id]);
    const checked = locked || (channel.id === 'push' ? stored && permission === 'granted' : stored);
    return (
      <td key={channel.id} className="py-2 text-center">
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={`${row.label}: ${channel.label}`}
          disabled={disabled}
          onClick={() => toggle(row, channel.id, !checked)}
          className={`relative inline-flex w-10 h-6 rounded-full transition-colors disabled:opacity-40 ${
            checked ? 'bg-primary-600' : 'bg-gray-700'
          }`}
        >
          <span
            className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
              checked ? 'translate-x-5' : 'translate-x-1'
            }`}
          />
        </button>
      </td>
    );
  };

  let body;
  if (loadFailed) {
    body = <p role="alert" className="text-sm text-red-400">Could not load notification settings. Please refresh.</p>;
  } else if (!matrix) {
    body = <p className="text-sm text-gray-400">Loading…</p>;
  } else {
    body = (
      <>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Notification channels for each event type</caption>
            <thead>
              <tr className="text-xs text-gray-400">
                <th scope="col" className="py-2 text-left font-medium">Event</th>
                {CHANNELS.map((channel) => (
                  <th key={channel.id} scope="col" className="py-2 text-center font-medium">
                    {channel.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {EVENT_ROWS.map((row) => (
                <tr key={row.id}>
                  <th scope="row" className="py-2 pr-2 text-left font-normal text-gray-300">
                    <span className="inline-flex items-center gap-1.5">
                      {row.lockedChannels && <Lock size={12} className="text-primary-400 shrink-0" aria-hidden="true" />}
                      {row.label}
                    </span>
                  </th>
                  {CHANNELS.map((channel) => renderCell(row, channel))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p role="status" aria-live="polite" className="h-4 text-xs text-gray-400">
          {saveState === 'pending' || saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved' : ''}
        </p>
        <div className="space-y-2 text-xs text-gray-500">
          <p>
            <Lock size={11} className="inline mr-1 text-primary-400" aria-hidden="true" />
            Security alerts always stay on for email. They can&apos;t be turned off on every channel, so you are
            always told about activity on your account.
          </p>
          <p>SMS may incur carrier charges.</p>
          {pushBlocked && (
            <p className="text-amber-400">
              {permission === 'unsupported'
                ? 'Push notifications are not supported in this browser.'
                : 'Push notifications are blocked for this site. To turn them on, open your browser’s site settings, set Notifications to Allow for AfriPay, then reload this page.'}
            </p>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="bg-gray-900 rounded-2xl p-5">
      <h3 className="font-semibold text-white mb-3">Notifications</h3>
      {body}
    </div>
  );
}
