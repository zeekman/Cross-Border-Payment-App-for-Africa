import React, { useEffect, useMemo, useState } from 'react';

const formatValue = (value) => {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  if (value === '') return '(empty)';
  return String(value);
};

const normalizeEntries = (diff) => {
  if (!diff) return [];
  if (Array.isArray(diff)) {
    return diff.map((entry, index) => ({
      key: entry.key ?? entry.field ?? entry.name ?? `field-${index}`,
      label: entry.label ?? entry.key ?? entry.field ?? entry.name ?? `Field ${index + 1}`,
      before: entry.before ?? entry.old ?? entry.from ?? entry.previous,
      after: entry.after ?? entry.new ?? entry.to ?? entry.next,
    }));
  }
  return Object.keys(diff).map((key) => {
    const entry = diff[key];
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && ('before' in entry || 'after' in entry || 'old' in entry || 'new' in entry)) {
      return {
        key,
        label: entry.label ?? key,
        before: entry.before ?? entry.old ?? entry.from ?? entry.previous,
        after: entry.after ?? entry.new ?? entry.to ?? entry.next,
      };
    }
    return {
      key,
      label: key,
      before: undefined,
      after: entry,
    };
  });
};

const AdminConfirmDiffModal = ({
  isOpen,
  title = 'Confirm change',
  description,
  diff,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  loading = false,
  error = null,
  requireTypedConfirmation = false,
  confirmationPhrase = 'CONFIRM',
  children,
}) => {
  const [typed, setTyped] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);

  const entries = useMemo(() => normalizeEntries(diff), [diff]);

  useEffect(() => {
    if (isOpen) {
      setTyped('');
      setAcknowledged(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !loading) {
        onCancel?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, loading, onCancel]);

  if (!isOpen) return null;

  const typedOk = !requireTypedConfirmation || typed.trim() === confirmationPhrase;
  const canConfirm = !loading && typedOk && acknowledged;

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm?.();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-confirm-diff-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-lg bg-white shadow-xl">
        <div className="border-b border-gray-200 px-6 py-4">
          <h2 id="admin-confirm-diff-title" className="text-lg font-semibold text-gray-900">
            {title}
          </h2>
          {description && <p className="mt-1 text-sm text-gray-600">{description}</p>}
        </div>

        <div className="px-6 py-4">
          {entries.length > 0 ? (
            <div className="overflow-hidden rounded-md border border-gray-200">
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-left font-medium text-gray-700">
                      Field
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium text-gray-700">
                      Before
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-medium text-gray-700">
                      After
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {entries.map((entry) => {
                    const changed = formatValue(entry.before) !== formatValue(entry.after);
                    return (
                      <tr key={entry.key} className={changed ? '' : 'opacity-70'}>
                        <td className="px-3 py-2 align-top font-medium text-gray-800">{entry.label}</td>
                        <td className="px-3 py-2 align-top">
                          <pre className="whitespace-pre-wrap break-words text-xs text-red-700">
                            {formatValue(entry.before)}
                          </pre>
                        </td>
                        <td className="px-3 py-2 align-top">
                          <pre className="whitespace-pre-wrap break-words text-xs text-green-700">
                            {formatValue(entry.after)}
                          </pre>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-gray-600">No field changes to display.</p>
          )}

          {children && <div className="mt-4">{children}</div>}

          {error && (
            <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {error}
            </div>
          )}

          <div className="mt-4 space-y-3">
            <label className="flex items-start gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 rounded border-gray-300"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                disabled={loading}
              />
              <span>I have reviewed the changes above and want to apply them.</span>
            </label>

            {requireTypedConfirmation && (
              <div>
                <label htmlFor="admin-confirm-diff-phrase" className="block text-sm font-medium text-gray-700">
                  Type <span className="font-mono">{confirmationPhrase}</span> to confirm
                </label>
                <input
                  id="admin-confirm-diff-phrase"
                  type="text"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  disabled={loading}
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  autoComplete="off"
                />
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-gray-200 px-6 py-4">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!canConfirm}
            className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export default AdminConfirmDiffModal;