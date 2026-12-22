import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Plus, Trash2, List, Calendar, Info, ExternalLink } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import api from '../utils/api';
import useContractStates from '../hooks/useContractStates';
import ContractStatusBanners from '../components/ContractStatusBanners';
import useStepUp from '../hooks/useStepUp';
import { useConfirm } from '../context/ConfirmContext';
import { CURRENCIES } from '../utils/currency';
import ScheduledPaymentsCalendar from '../components/ScheduledPaymentsCalendar';
import { validateStellarAddress } from '../utils/validation';
import { apiErrorMessage } from '../utils/apiError';
import { explorerTxUrl } from '../config/network';

const CONTRACTS = ['recurringPayments'];

// On-chain schedules run daily or weekly, in USDC only (see scheduledPaymentController).
const ONCHAIN_INTERVAL_MS = { daily: 86400000, weekly: 604800000 };
const ONCHAIN_FEE_NOTE = 'This change is recorded on Stellar and costs a network fee, paid from your wallet.';

export default function ScheduledPayments() {
  const { states: contractStates, paused: contractPaused } = useContractStates(CONTRACTS);
  const { requestStepUp, stepUpModal } = useStepUp();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [payments, setPayments] = useState([]);
  const [onchainEnabled, setOnchainEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [view, setView] = useState('list'); // 'list' | 'calendar'
  const [editing, setEditing] = useState(null); // { id, amount, recipient_wallet, onchain }
  const [form, setForm] = useState({
    recipient_wallet: '',
    amount: '',
    asset: 'XLM',
    frequency: 'monthly',
    memo: '',
    secure: false
  });

  useEffect(() => {
    fetchPayments();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- load once on mount

  const fetchPayments = async () => {
    try {
      const res = await api.get('/scheduled-payments');
      setPayments(res.data.payments || []);
      setOnchainEnabled(res.data.onchain_enabled === true);
    } catch (err) {
      toast.error(t('scheduled.error', 'Failed to load scheduled payments'));
    } finally {
      setLoading(false);
    }
  };

  // Secure on-chain schedules are USDC only and cannot be monthly.
  const setSecure = (secure) => {
    setForm((f) => ({
      ...f,
      secure,
      asset: secure ? 'USDC' : f.asset,
      frequency: secure && f.frequency === 'monthly' ? 'weekly' : f.frequency
    }));
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (contractPaused) return;

    // Validate Stellar address format
    const addressError = validateStellarAddress(form.recipient_wallet, { allowMuxed: false });
    if (addressError) {
      toast.error(addressError);
      return;
    }

    if (!form.amount || parseFloat(form.amount) <= 0) {
      toast.error(t('scheduled.invalid', 'Please enter a valid amount'));
      return;
    }

    // Check balance before scheduling
    try {
      const balanceRes = await api.get('/wallet/balance');
      const balances = balanceRes.data?.balances || [];
      const assetBalance = balances.find(b => b.asset === form.asset)?.balance || 0;

      if (parseFloat(form.amount) > parseFloat(assetBalance)) {
        toast.error(t('scheduled.insufficient_balance', { asset: form.asset, defaultValue: 'Insufficient {{asset}} balance' }));
        return;
      }
    } catch {
      // If balance check fails, proceed — backend will validate anyway
    }

    const stepUpToken = await requestStepUp();
    if (!stepUpToken) return;
    setSubmitting(true);
    try {
      // The contract's first payment is due one interval after creation, so execute_at must match.
      const firstRunMs = form.secure ? ONCHAIN_INTERVAL_MS[form.frequency] : 3600000;
      await api.post('/scheduled-payments', {
        execute_at: new Date(Date.now() + firstRunMs).toISOString(),
        recipient_wallet: form.recipient_wallet.trim(),
        amount: form.secure ? form.amount.trim() : parseFloat(form.amount),
        asset: form.secure ? 'USDC' : form.asset,
        frequency: form.frequency,
        memo: form.memo || undefined,
        mode: form.secure ? 'onchain' : 'offchain'
      }, { headers: { 'X-Step-Up-Token': stepUpToken } });
      toast.success(t('scheduled.created', 'Scheduled payment created'));
      setForm({ recipient_wallet: '', amount: '', asset: 'XLM', frequency: 'monthly', memo: '', secure: false });
      setShowForm(false);
      fetchPayments();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (p) => {
    const message = t('scheduled.confirm_delete', 'Delete this scheduled payment? It will no longer run.')
      + (p.mode === 'onchain' ? ` ${ONCHAIN_FEE_NOTE}` : '');
    if (!(await confirm(message, { title: t('confirm.delete_scheduled_title', 'Delete scheduled payment'), confirmLabel: t('confirm.delete', 'Delete') }))) return;
    try {
      await api.delete(`/scheduled-payments/${p.id}`);
      toast.success(t('scheduled.deleted', 'Deleted'));
      fetchPayments();
    } catch (err) {
      toast.error(t('scheduled.error'));
    }
  };

  const handleToggle = async (p) => {
    if (p.mode === 'onchain') {
      const message = p.active
        ? t('scheduled.confirm_pause_onchain', 'Pause this on-chain schedule? No payments run until you resume it.')
        : t('scheduled.confirm_resume_onchain', 'Resume this on-chain schedule?');
      if (!(await confirm(`${message} ${ONCHAIN_FEE_NOTE}`, { title: t('confirm.schedule_change_title', 'Change scheduled payment'), confirmLabel: t('confirm.continue', 'Continue') }))) return;
    }
    try {
      await api.put(`/scheduled-payments/${p.id}`, { active: !p.active });
      fetchPayments();
    } catch (err) {
      toast.error(t('scheduled.error'));
    }
  };

  const startEdit = (p) => {
    setEditing({ id: p.id, amount: String(p.amount), recipient_wallet: p.recipient_wallet, onchain: p.mode === 'onchain' });
  };

  const handleSaveEdit = async () => {
    const addressError = validateStellarAddress(editing.recipient_wallet.trim(), { allowMuxed: false });
    if (addressError) {
      toast.error(addressError);
      return;
    }
    if (!editing.amount || parseFloat(editing.amount) <= 0) {
      toast.error(t('scheduled.invalid', 'Please enter a valid amount'));
      return;
    }
    if (editing.onchain && !(await confirm(
      t('scheduled.confirm_edit_onchain', 'Save these changes to the on-chain schedule?') + ` ${ONCHAIN_FEE_NOTE}`,
      { title: t('confirm.schedule_change_title', 'Change scheduled payment'), confirmLabel: t('common.save', 'Save') }
    ))) return;
    try {
      await api.put(`/scheduled-payments/${editing.id}`, {
        amount: editing.onchain ? editing.amount.trim() : parseFloat(editing.amount),
        recipient_wallet: editing.recipient_wallet.trim()
      });
      toast.success(t('scheduled.updated', 'Scheduled payment updated'));
      setEditing(null);
      fetchPayments();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  if (loading) {
    return (
      <div className="px-4 py-6 max-w-lg mx-auto flex items-center justify-center min-h-screen" role="status" aria-label="Loading">
        <div className="w-8 h-8 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="px-4 py-6 max-w-lg mx-auto pb-20">
      <button onClick={() => navigate(-1)} className="text-gray-400 hover:text-white mb-6 flex items-center gap-1">
        <ArrowLeft size={18} /> {t('common.back')}
      </button>

      {contractPaused && <ContractStatusBanners states={contractStates} />}

      <div className="flex items-center justify-between mb-6">
        <h2 className="text-2xl font-bold text-white">{t('scheduled.title', 'Scheduled Payments')}</h2>
        <button
          onClick={() => setShowForm(!showForm)}
          disabled={contractPaused}
          className="disabled:opacity-50 bg-primary-500 hover:bg-primary-600 text-white p-2 rounded-lg transition-colors"
        >
          <Plus size={18} />
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleCreate} data-testid="scheduled-form" className="bg-gray-900 rounded-xl p-4 mb-6 space-y-3">
          <input
            type="text"
            data-testid="scheduled-recipient"
            placeholder={t('scheduled.recipient_placeholder', 'Recipient wallet')}
            value={form.recipient_wallet}
            onChange={e => setForm({ ...form, recipient_wallet: e.target.value })}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm"
          />
          <div className="flex gap-2">
            <input
              type="number"
              data-testid="scheduled-amount"
              placeholder={t('scheduled.amount_placeholder', 'Amount')}
              min="0.0000001"
              step="any"
              value={form.amount}
              onChange={e => setForm({ ...form, amount: e.target.value })}
              className="flex-1 bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm"
            />
            <select
              data-testid="scheduled-asset"
              value={form.asset}
              disabled={form.secure}
              onChange={e => setForm({ ...form, asset: e.target.value })}
              className="disabled:opacity-50 bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm"
            >
              {CURRENCIES.map(c => (
                <option key={c.code} value={c.code}>{c.code}</option>
              ))}
            </select>
          </div>
          {onchainEnabled && (
            <label className="flex items-center gap-2 text-sm text-gray-200">
              <input
                type="checkbox"
                data-testid="scheduled-secure"
                checked={form.secure}
                onChange={e => setSecure(e.target.checked)}
                className="accent-primary-500"
              />
              {t('scheduled.secure_option', 'Secure on Stellar (recommended)')}
              <span
                data-testid="scheduled-secure-info"
                title={t('scheduled.secure_tooltip', 'Your authorisation is recorded on-chain; you can cancel any time and verify on Stellar Explorer.')}
                aria-label={t('scheduled.secure_tooltip', 'Your authorisation is recorded on-chain; you can cancel any time and verify on Stellar Explorer.')}
                className="text-gray-400 cursor-help"
              >
                <Info size={14} />
              </span>
            </label>
          )}
          <select
            data-testid="scheduled-frequency"
            value={form.frequency}
            onChange={e => setForm({ ...form, frequency: e.target.value })}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm"
          >
            <option value="daily">{t('scheduled.frequency_daily', 'Daily')}</option>
            <option value="weekly">{t('scheduled.frequency_weekly', 'Weekly')}</option>
            <option value="monthly" disabled={form.secure}>{t('scheduled.frequency_monthly', 'Monthly')}</option>
          </select>
          <input
            type="text"
            data-testid="scheduled-memo"
            placeholder={t('scheduled.memo_placeholder', 'Memo (optional)')}
            maxLength={28}
            value={form.memo}
            onChange={e => setForm({ ...form, memo: e.target.value })}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              data-testid="scheduled-submit"
              disabled={contractPaused || submitting}
              className="disabled:opacity-50 flex-1 bg-primary-500 hover:bg-primary-600 text-white py-2 rounded-lg text-sm font-medium"
            >
              {t('scheduled.create', 'Create')}
            </button>
            <button type="button" onClick={() => setShowForm(false)} className="flex-1 bg-gray-800 hover:bg-gray-700 text-white py-2 rounded-lg text-sm">
              {t('common.cancel', 'Cancel')}
            </button>
          </div>
        </form>
      )}

      {/* View toggle: List ↔ Calendar (issue #654) */}
      <div className="flex items-center gap-1 bg-gray-900 rounded-lg p-1 mb-4 w-fit">
        <button
          onClick={() => setView('list')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            view === 'list' ? 'bg-primary-500 text-white' : 'text-gray-400 hover:text-white'
          }`}
        >
          <List size={15} /> {t('scheduled.list_view', 'List View')}
        </button>
        <button
          onClick={() => setView('calendar')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
            view === 'calendar' ? 'bg-primary-500 text-white' : 'text-gray-400 hover:text-white'
          }`}
        >
          <Calendar size={15} /> {t('scheduled.calendar_view', 'Calendar View')}
        </button>
      </div>

      {view === 'calendar' ? (
        <ScheduledPaymentsCalendar payments={payments} />
      ) : payments.length === 0 ? (
        <p className="text-gray-400 text-center py-8">{t('scheduled.none', 'No scheduled payments')}</p>
      ) : (
        <div className="space-y-3">
          {payments.map(p => (
            <div key={p.id} className="bg-gray-900 rounded-lg p-4">
              {editing?.id === p.id ? (
                <div className="space-y-2" data-testid="scheduled-edit-form">
                  <input
                    type="text"
                    value={editing.recipient_wallet}
                    placeholder={t('scheduled.recipient_placeholder', 'Recipient wallet')}
                    onChange={e => setEditing({ ...editing, recipient_wallet: e.target.value })}
                    className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm"
                  />
                  <input
                    type="number"
                    min="0.0000001"
                    step="any"
                    placeholder={t('scheduled.amount_placeholder', 'Amount')}
                    value={editing.amount}
                    onChange={e => setEditing({ ...editing, amount: e.target.value })}
                    className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm"
                  />
                  <div className="flex gap-2">
                    <button type="button" onClick={handleSaveEdit} className="flex-1 bg-primary-500 hover:bg-primary-600 text-white py-1.5 rounded-lg text-xs font-medium">
                      {t('common.save', 'Save')}
                    </button>
                    <button type="button" onClick={() => setEditing(null)} className="flex-1 bg-gray-800 hover:bg-gray-700 text-white py-1.5 rounded-lg text-xs">
                      {t('common.cancel', 'Cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="text-white font-semibold">{p.amount} {p.asset}</p>
                        {p.mode === 'onchain' && (
                          <span data-testid="onchain-badge" className="px-1.5 py-0.5 rounded bg-primary-500/20 text-primary-300 text-[10px] font-medium">
                            {t('scheduled.onchain_badge', 'On Stellar')}
                          </span>
                        )}
                      </div>
                      <p className="text-gray-400 text-xs font-mono">{p.recipient_wallet.slice(0, 16)}...</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleToggle(p)}
                        className={`px-3 py-1 rounded text-xs font-medium ${
                          p.active ? 'bg-green-500/20 text-green-400' : 'bg-gray-700 text-gray-400'
                        }`}
                      >
                        {p.active ? t('scheduled.active', 'Active') : t('scheduled.inactive', 'Inactive')}
                      </button>
                      <button onClick={() => startEdit(p)} className="text-gray-400 hover:text-white text-xs">
                        {t('common.edit', 'Edit')}
                      </button>
                      <button onClick={() => handleDelete(p)} className="text-red-400 hover:text-red-300">
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                  <p className="text-gray-500 text-xs">{p.frequency} • {t('scheduled.next_run', 'Next')}: {new Date(p.next_run_at).toLocaleDateString()}</p>
                  {p.mode === 'onchain' && p.creation_tx_hash && (
                    <a
                      href={explorerTxUrl(p.creation_tx_hash)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1 inline-flex items-center gap-1 text-primary-400 hover:text-primary-300 text-xs"
                    >
                      <ExternalLink size={12} /> {t('scheduled.view_explorer', 'View on Stellar Explorer')}
                    </a>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {stepUpModal}
    </div>
  );
}
