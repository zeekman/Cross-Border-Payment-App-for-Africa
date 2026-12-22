import React from 'react';
import { Link } from 'react-router-dom';
import { Camera, ChevronDown, AlertTriangle, CheckCircle, BookUser, Wallet } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { validateStellarAddress } from '../../../utils/validation';
import { isValidStellarAddress } from '../../../utils/send/constants';

/** Step 1: wallet selector, recipient address input, saved-contact picker, and recipient warnings. */
export default function RecipientStep({
  form,
  setForm,
  requestId,
  wallets,
  selectedWallet,
  selectedWalletId,
  setSelectedWalletId,
  showWalletDropdown,
  setShowWalletDropdown,
  setShowScanner,
  contacts,
  filteredContacts,
  showContacts,
  setShowContacts,
  contactSearch,
  setContactSearch,
  selectedContactIndex,
  contactSearchRef,
  contactListRef,
  contactsDropdownRef,
  handleContactKeyDown,
  memoRequired,
  setMemoRequired,
  addressError,
  setAddressError,
  selectedContactName,
  setSelectedContactName,
  checkMemoRequired,
  trustlineWarning,
  step1Disabled,
  submitButtonRef,
}) {
  const { t } = useTranslation();

  return (
    <>
      {/* Wallet selector */}
      {wallets.length > 1 && (
        <div>
          <label className="text-sm text-gray-400 mb-1 block">Send from</label>
          <div className="relative">
            <button
              type="button"
              data-testid="send-wallet-selector"
              onClick={() => setShowWalletDropdown((v) => !v)}
              className="w-full flex items-center justify-between bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-white hover:border-primary-500 transition-colors"
              aria-haspopup="listbox"
              aria-expanded={showWalletDropdown}
            >
              <div className="flex items-center gap-2">
                <Wallet size={15} className="text-primary-400" />
                <span className="text-sm">{selectedWallet?.label || 'Select wallet'}</span>
                {selectedWallet && (
                  <span className="text-xs text-gray-500 font-mono">
                    ({selectedWallet.balances?.find((b) => b.asset === 'XLM')?.balance || '0'} XLM)
                  </span>
                )}
              </div>
              <ChevronDown
                size={14}
                className={`text-gray-400 transition-transform ${showWalletDropdown ? 'rotate-180' : ''}`}
              />
            </button>
            {showWalletDropdown && (
              <div
                className="absolute z-20 mt-1 w-full bg-gray-800 border border-gray-700 rounded-xl shadow-xl overflow-hidden"
                role="listbox"
              >
                {wallets.map((w) => {
                  const xlm = w.balances?.find((b) => b.asset === 'XLM')?.balance || '0';
                  return (
                    <button
                      key={w.id}
                      type="button"
                      role="option"
                      data-testid={`send-wallet-option-${w.id}`}
                      aria-selected={w.id === selectedWalletId}
                      onClick={() => { setSelectedWalletId(w.id); setShowWalletDropdown(false); }}
                      className={`w-full flex items-center justify-between px-4 py-3 text-left transition-colors ${
                        w.id === selectedWalletId
                          ? 'bg-primary-500/20 text-primary-400'
                          : 'hover:bg-gray-700 text-white'
                      }`}
                    >
                      <div>
                        <p className="text-sm font-medium">{w.label}</p>
                        <p className="text-xs text-gray-500 font-mono">{w.public_key.slice(0, 16)}…</p>
                      </div>
                      <p className="text-sm font-semibold">{parseFloat(xlm).toLocaleString()} XLM</p>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Recipient */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-sm text-gray-400">{t('send.recipient_label')}</label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="send-scan-qr-button"
              onClick={() => setShowScanner(true)}
              className="text-primary-500 hover:text-primary-400 p-1.5 rounded-lg hover:bg-primary-500/10 transition-colors"
              title={t('send.scan_qr')}
              aria-label={t('send.scan_qr')}
            >
              <Camera size={16} />
            </button>
            <button
              type="button"
              data-testid="send-contacts-button"
              onClick={() => setShowContacts(!showContacts)}
              className="text-primary-500 hover:text-primary-400 p-1.5 rounded-lg hover:bg-primary-500/10 transition-colors"
              title="Contacts"
              aria-label="Open contact picker"
            >
              <BookUser size={16} />
            </button>
          </div>
        </div>
        <input
          type="text"
          required
          readOnly={!!requestId}
          data-testid="send-recipient-input"
          placeholder={t('send.recipient_placeholder') || 'Wallet address or username*domain'}
          value={form.recipient_address}
          onChange={(e) => {
            setForm({ ...form, recipient_address: e.target.value });
            setMemoRequired(false);
            setAddressError(false);
            setSelectedContactName('');
          }}
          onBlur={(e) => {
            const val = e.target.value.trim();
            if (val && !isValidStellarAddress(val)) setAddressError(true);
            checkMemoRequired(val);
          }}
          aria-invalid={addressError}
          aria-describedby={addressError ? 'address-error' : undefined}
          className={`w-full bg-gray-800 border rounded-xl px-4 py-3 text-white placeholder-gray-500 focus:outline-none transition-colors font-mono text-sm ${
            addressError
              ? 'border-red-500 focus:border-red-400'
              : 'border-gray-700 focus:border-primary-500'
          }`}
        />
        {addressError && (
          <p id="address-error" data-testid="send-address-error" className="mt-1 text-xs text-red-400">
            {form.recipient_address.trim().startsWith('M')
              ? validateStellarAddress(form.recipient_address)
              : 'Invalid address. Enter a valid Stellar public key or federation address (name*domain).'}
          </p>
        )}
        {!addressError &&
          form.recipient_address &&
          isValidStellarAddress(form.recipient_address) && (
            <p data-testid="send-address-valid" className="mt-1 flex items-center gap-1 text-xs text-green-400">
              <CheckCircle size={12} aria-hidden="true" /> Valid address
            </p>
          )}
        {selectedContactName && (
          <p className="mt-1 text-xs text-primary-400 font-medium">
            Sending to: {selectedContactName}
          </p>
        )}
        {showContacts && (
          <div
            ref={contactsDropdownRef}
            data-testid="send-contacts-dropdown"
            className="mt-1 bg-gray-800 border border-gray-700 rounded-xl overflow-hidden shadow-lg"
            onKeyDown={handleContactKeyDown}
          >
            {/* Search input */}
            <div className="p-2 border-b border-gray-700">
              <input
                ref={contactSearchRef}
                type="text"
                data-testid="send-contacts-search"
                placeholder="Search contacts..."
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-white text-sm placeholder-gray-400 focus:outline-none focus:border-primary-500"
                aria-label="Search contacts"
              />
            </div>
            {/* Contact list */}
            <div ref={contactListRef} className="max-h-60 overflow-y-auto">
              {contacts.length === 0 ? (
                <div className="px-4 py-6 text-center text-gray-400">
                  <p className="text-sm mb-1">No contacts saved yet.</p>
                  <Link to="/profile" className="text-xs text-primary-400 hover:underline" onClick={() => setShowContacts(false)}>
                    Save a contact
                  </Link>
                </div>
              ) : filteredContacts.length > 0 ? (
                filteredContacts.map((c, index) => {
                  const initials = c.name ? c.name.charAt(0).toUpperCase() : '?';
                  const avatarColors = ['bg-purple-500', 'bg-blue-500', 'bg-green-500', 'bg-yellow-500', 'bg-pink-500'];
                  const avatarColor = avatarColors[(c.name || '').charCodeAt(0) % avatarColors.length];
                  return (
                    <button
                      key={c.id}
                      type="button"
                      data-testid={`send-contact-option-${c.id}`}
                      onClick={() => {
                        setForm({
                          ...form,
                          recipient_address: c.wallet_address,
                          memo: c.default_memo || form.memo,
                        });
                        setSelectedContactName(c.name);
                        if (c.memo_required) setMemoRequired(true);
                        setShowContacts(false);
                        setContactSearch('');
                      }}
                      className={`w-full px-4 py-2.5 text-left flex items-center gap-3 transition-colors ${
                        index === selectedContactIndex
                          ? 'bg-primary-500/20 text-primary-400'
                          : 'hover:bg-gray-700'
                      }`}
                    >
                      <div className={`w-8 h-8 rounded-full ${avatarColor} flex items-center justify-center text-white text-sm font-bold flex-shrink-0`}>
                        {initials}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm text-white font-medium">{c.name}</p>
                        <p className="text-xs text-gray-500 font-mono truncate">
                          {c.wallet_address.slice(0, 12)}…{c.wallet_address.slice(-6)}
                        </p>
                      </div>
                    </button>
                  );
                })
              ) : (
                <div className="px-4 py-6 text-center text-gray-400">
                  <p className="text-sm">No contacts match</p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {memoRequired && (
        <div data-testid="send-memo-required-notice" className="bg-yellow-500/10 border border-yellow-500/40 rounded-xl px-4 py-3 text-yellow-400 text-sm">
          ⚠️ This address requires a memo — you'll be prompted to add one in the next step.
        </div>
      )}

      {trustlineWarning && (
        <div
          role="alert"
          data-testid="send-trustline-warning"
          className="flex items-start gap-2 bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 text-amber-400 text-sm"
        >
          <AlertTriangle size={16} className="shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            ⚠️ Recipient may not be able to receive {trustlineWarning}. Verify their wallet supports this asset.
          </span>
        </div>
      )}

      <button
        ref={submitButtonRef}
        type="submit"
        data-testid="send-next-amount-button"
        disabled={step1Disabled}
        className="w-full bg-primary-500 hover:bg-primary-600 disabled:opacity-50 text-white font-semibold py-3.5 rounded-xl flex items-center justify-center gap-2 transition-colors"
      >
        Next: Amount →
      </button>
    </>
  );
}
