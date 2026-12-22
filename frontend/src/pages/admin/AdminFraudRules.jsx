import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../services/api';
import { useToast } from '../../context/ToastContext';
import ConfirmDiffModal from '../../components/admin/ConfirmDiffModal';
import './AdminFraudRules.css';

const EMPTY_RULE = {
  name: '',
  description: '',
  condition: '',
  action: 'BLOCK',
  severity: 'MEDIUM',
  shadowMode: false,
  enabled: true,
};

const ACTIONS = ['BLOCK', 'REVIEW', 'FLAG', 'ALLOW'];
const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

function normalizeRule(rule) {
  return {
    id: rule.id ?? rule._id,
    name: rule.name ?? '',
    description: rule.description ?? '',
    condition: rule.condition ?? rule.expression ?? '',
    action: rule.action ?? 'BLOCK',
    severity: rule.severity ?? 'MEDIUM',
    shadowMode: Boolean(rule.shadowMode ?? rule.shadow_mode),
    enabled: rule.enabled !== undefined ? Boolean(rule.enabled) : true,
    updatedAt: rule.updatedAt ?? rule.updated_at ?? null,
  };
}

function diffFields(before, after) {
  const fields = ['name', 'description', 'condition', 'action', 'severity', 'shadowMode', 'enabled'];
  const changes = [];
  fields.forEach((field) => {
    const prev = before ? before[field] : undefined;
    const next = after ? after[field] : undefined;
    if (String(prev ?? '') !== String(next ?? '')) {
      changes.push({
        field,
        before: prev === undefined || prev === '' ? '—' : String(prev),
        after: next === undefined || next === '' ? '—' : String(next),
      });
    }
  });
  return changes;
}

function validateRule(rule) {
  const errors = {};
  if (!rule.name || !rule.name.trim()) errors.name = 'Name is required';
  if (!rule.condition || !rule.condition.trim()) errors.condition = 'Condition is required';
  if (!ACTIONS.includes(rule.action)) errors.action = 'Select a valid action';
  if (!SEVERITIES.includes(rule.severity)) errors.severity = 'Select a valid severity';
  return errors;
}

export default function AdminFraudRules() {
  const { addToast } = useToast();
  const [rules, setRules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [editing, setEditing] = useState(null); // null | { mode: 'create'|'edit', rule }
  const [form, setForm] = useState(EMPTY_RULE);
  const [formErrors, setFormErrors] = useState({});
  const [saving, setSaving] = useState(false);

  const [pendingConfirm, setPendingConfirm] = useState(null); // { title, changes, onConfirm }
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [shadowReport, setShadowReport] = useState(null);
  const [shadowLoading, setShadowLoading] = useState(false);
  const [shadowError, setShadowError] = useState(null);
  const [showShadow, setShowShadow] = useState(false);

  const loadRules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get('/admin/fraud-rules');
      const data = res?.data ?? res;
      const list = Array.isArray(data) ? data : data?.rules ?? data?.items ?? [];
      setRules(list.map(normalizeRule));
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load fraud rules');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const loadShadowReport = useCallback(async () => {
    setShadowLoading(true);
    setShadowError(null);
    try {
      const res = await api.get('/admin/fraud-rules/shadow-report');
      const data = res?.data ?? res;
      setShadowReport(data);
    } catch (err) {
      setShadowError(err?.response?.data?.message || err?.message || 'Failed to load shadow report');
    } finally {
      setShadowLoading(false);
    }
  }, []);

  const openCreate = () => {
    setEditing({ mode: 'create', rule: null });
    setForm({ ...EMPTY_RULE });
    setFormErrors({});
  };

  const openEdit = (rule) => {
    setEditing({ mode: 'edit', rule });
    setForm({ ...rule });
    setFormErrors({});
  };

  const closeEditor = () => {
    setEditing(null);
    setForm(EMPTY_RULE);
    setFormErrors({});
  };

  const handleFieldChange = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setFormErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const submitForm = (e) => {
    e.preventDefault();
    const errors = validateRule(form);
    setFormErrors(errors);
    if (Object.keys(errors).length > 0) {
      addToast('Please fix the highlighted fields', 'error');
      return;
    }

    const isEdit = editing?.mode === 'edit';
    const before = isEdit ? editing.rule : null;
    const payload = {
      name: form.name.trim(),
      description: form.description.trim(),
      condition: form.condition.trim(),
      action: form.action,
      severity: form.severity,
      shadowMode: Boolean(form.shadowMode),
      enabled: Boolean(form.enabled),
    };

    const changes = diffFields(before, payload);
    if (isEdit && changes.length === 0) {
      addToast('No changes to save', 'info');
      return;
    }

    setPendingConfirm({
      title: isEdit ? `Update fraud rule "${payload.name}"` : `Create fraud rule "${payload.name}"`,
      changes,
      onConfirm: async () => {
        setSaving(true);
        try {
          if (isEdit) {
            await api.post('/admin/fraud-rules', { ...payload, id: before.id });
            addToast('Fraud rule updated', 'success');
          } else {
            await api.post('/admin/fraud-rules', payload);
            addToast('Fraud rule created', 'success');
          }
          closeEditor();
          await loadRules();
        } catch (err) {
          addToast(err?.response?.data?.message || err?.message || 'Failed to save fraud rule', 'error');
        } finally {
          setSaving(false);
        }
      },
    });
  };

  const requestToggleShadow = (rule) => {
    const next = { ...rule, shadowMode: !rule.shadowMode };
    setPendingConfirm({
      title: `${next.shadowMode ? 'Enable' : 'Disable'} shadow mode for "${rule.name}"`,
      changes: diffFields(rule, next),
      onConfirm: async () => {
        try {
          await api.post('/admin/fraud-rules', {
            id: rule.id,
            name: rule.name,
            description: rule.description,
            condition: rule.condition,
            action: rule.action,
            severity: rule.severity,
            shadowMode: next.shadowMode,
            enabled: rule.enabled,
          });
          addToast(`Shadow mode ${next.shadowMode ? 'enabled' : 'disabled'}`, 'success');
          await loadRules();
        } catch (err) {
          addToast(err?.response?.data?.message || err?.message || 'Failed to update shadow mode', 'error');
        }
      },
    });
  };

  const requestToggleEnabled = (rule) => {
    const next = { ...rule, enabled: !rule.enabled };
    setPendingConfirm({
      title: `${next.enabled ? 'Enable' : 'Disable'} rule "${rule.name}"`,
      changes: diffFields(rule, next),
      onConfirm: async () => {
        try {
          await api.post('/admin/fraud-rules', {
            id: rule.id,
            name: rule.name,
            description: rule.description,
            condition: rule.condition,
            action: rule.action,
            severity: rule.severity,
            shadowMode: rule.shadowMode,
            enabled: next.enabled,
          });
          addToast(`Rule ${next.enabled ? 'enabled' : 'disabled'}`, 'success');
          await loadRules();
        } catch (err) {
          addToast(err?.response?.data?.message || err?.message || 'Failed to update rule', 'error');
        }
      },
    });
  };

  const handleConfirm = async () => {
    if (!pendingConfirm) return;
    setConfirmBusy(true);
    try {
      await pendingConfirm.onConfirm();
    } finally {
      setConfirmBusy(false);
      setPendingConfirm(null);
    }
  };

  const toggleShadowReport = () => {
    const next = !showShadow;
    setShowShadow(next);
    if (next && !shadowReport) {
      loadShadowReport();
    }
  };

  const shadowRows = useMemo(() => {
    if (!shadowReport) return [];
    const source = Array.isArray(shadowReport)
      ? shadowReport
      : shadowReport.rules ?? shadowReport.items ?? shadowReport.results ?? [];
    return source.map((item) => ({
      id: item.ruleId ?? item.id ?? item.rule_id ?? item.name,
      name: item.name ?? item.ruleName ?? item.rule_name ?? '—',
      wouldHaveBlocked:
        item.wouldHaveBlocked ?? item.would_have_blocked ?? item.blockedCount ?? item.count ?? 0,
      evaluated: item.evaluated ?? item.evaluatedCount ?? item.total ?? null,
    }));
  }, [shadowReport]);

  return (
    <div className="admin-fraud-rules">
      <div className="admin-page-header">
        <div>
          <h1>Fraud Rules</h1>
          <p className="admin-page-subtitle">
            Manage fraud detection rules, shadow mode, and review would-have-blocked counts.
          </p>
        </div>
        <div className="admin-page-actions">
          <button type="button" className="btn btn-secondary" onClick={toggleShadowReport}>
            {showShadow ? 'Hide shadow report' : 'View shadow report'}
          </button>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            New rule
          </button>
        </div>
      </div>

      {showShadow && (
        <section className="admin-card shadow-report" aria-label="Shadow report">
          <div className="admin-card-header">
            <h2>Shadow report</h2>
            <button
              type="button"
              className="btn btn-link"
              onClick={loadShadowReport}
              disabled={shadowLoading}
            >
              {shadowLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
          {shadowError && <div className="admin-error">{shadowError}</div>}
          {shadowLoading && !shadowReport ? (
            <div className="admin-loading">Loading shadow report…</div>
          ) : shadowRows.length === 0 ? (
            <div className="admin-empty">No shadow-mode activity recorded yet.</div>
          ) : (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Would have blocked</th>
                  <th>Evaluated</th>
                </tr>
              </thead>
              <tbody>
                {shadowRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <td>{row.wouldHaveBlocked}</td>
                    <td>{row.evaluated ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {editing && (
        <section className="admin-card rule-editor" aria-label="Rule editor">
          <div className="admin-card-header">
            <h2>{editing.mode === 'edit' ? `Edit rule: ${editing.rule.name}` : 'Create fraud rule'}</h2>
            <button type="button" className="btn btn-link" onClick={closeEditor} disabled={saving}>
              Cancel
            </button>
          </div>
          <form onSubmit={submitForm} className="admin-form">
            <div className="form-row">
              <label htmlFor="rule-name">Name</label>
              <input
                id="rule-name"
                type="text"
                value={form.name}
                onChange={(e) => handleFieldChange('name', e.target.value)}
                className={formErrors.name ? 'input-error' : ''}
                disabled={saving}
              />
              {formErrors.name && <span className="field-error">{formErrors.name}</span>}
            </div>

            <div className="form-row">
              <label htmlFor="rule-description">Description</label>
              <input
                id="rule-description"
                type="text"
                value={form.description}
                onChange={(e) => handleFieldChange('description', e.target.value)}
                disabled={saving}
              />
            </div>

            <div className="form-row">
              <label htmlFor="rule-condition">Condition</label>
              <textarea
                id="rule-condition"
                rows={3}
                value={form.condition}
                onChange={(e) => handleFieldChange('condition', e.target.value)}
                className={formErrors.condition ? 'input-error' : ''}
                disabled={saving}
              />
              {formErrors.condition && <span className="field-error">{formErrors.condition}</span>}
            </div>

            <div className="form-grid">
              <div className="form-row">
                <label htmlFor="rule-action">Action</label>
                <select
                  id="rule-action"
                  value={form.action}
                  onChange={(e) => handleFieldChange('action', e.target.value)}
                  className={formErrors.action ? 'input-error' : ''}
                  disabled={saving}
                >
                  {ACTIONS.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
                {formErrors.action && <span className="field-error">{formErrors.action}</span>}
              </div>

              <div className="form-row">
                <label htmlFor="rule-severity">Severity</label>
                <select
                  id="rule-severity"
                  value={form.severity}
                  onChange={(e) => handleFieldChange('severity', e.target.value)}
                  className={formErrors.severity ? 'input-error' : ''}
                  disabled={saving}
                >
                  {SEVERITIES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                {formErrors.severity && <span className="field-error">{formErrors.severity}</span>}
              </div>
            </div>

            <div className="form-checks">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={form.shadowMode}
                  onChange={(e) => handleFieldChange('shadowMode', e.target.checked)}
                  disabled={saving}
                />
                Shadow mode (log only, do not enforce)
              </label>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => handleFieldChange('enabled', e.target.checked)}
                  disabled={saving}
                />
                Enabled
              </label>
            </div>

            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving…' : editing.mode === 'edit' ? 'Review changes' : 'Review & create'}
              </button>
              <button type="button" className="btn btn-secondary" onClick={closeEditor} disabled={saving}>
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="admin-card" aria-label="Fraud rules list">
        <div className="admin-card-header">
          <h2>Rules</h2>
          <button type="button" className="btn btn-link" onClick={loadRules} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {error && <div className="admin-error">{error}</div>}

        {loading && rules.length === 0 ? (
          <div className="admin-loading">Loading fraud rules…</div>
        ) : rules.length === 0 ? (
          <div className="admin-empty">No fraud rules configured.</div>
        ) : (
          <table className="admin-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Condition</th>
                <th>Action</th>
                <th>Severity</th>
                <th>Shadow</th>
                <th>Enabled</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule.id}>
                  <td>
                    <div className="rule-name">{rule.name}</div>
                    {rule.description && <div className="rule-description">{rule.description}</div>}
                  </td>
                  <td className="rule-condition">
                    <code>{rule.condition}</code>
                  </td>
                  <td>{rule.action}</td>
                  <td>{rule.severity}</td>
                  <td>
                    <button
                      type="button"
                      className={`badge ${rule.shadowMode ? 'badge-warning' : 'badge-muted'}`}
                      onClick={() => requestToggleShadow(rule)}
                      title="Toggle shadow mode"
                    >
                      {rule.shadowMode ? 'Shadow on' : 'Shadow off'}
                    </button>
                  </td>
                  <td>
                    <button
                      type="button"
                      className={`badge ${rule.enabled ? 'badge-success' : 'badge-muted'}`}
                      onClick={() => requestToggleEnabled(rule)}
                      title="Toggle enabled"
                    >
                      {rule.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </td>
                  <td>
                    <button type="button" className="btn btn-link" onClick={() => openEdit(rule)}>
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <div className="admin-subnav-links">
        <Link to="/admin">← Back to admin overview</Link>
      </div>

      {pendingConfirm && (
        <ConfirmDiffModal
          title={pendingConfirm.title}
          changes={pendingConfirm.changes}
          busy={confirmBusy}
          onConfirm={handleConfirm}
          onCancel={() => setPendingConfirm(null)}
        />
      )}
    </div>
  );
}