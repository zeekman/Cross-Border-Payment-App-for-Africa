import React, { useState } from 'react';
import toast from 'react-hot-toast';
import api from '../../utils/api';

/** Shown after a successful payment to an unsaved address. `onDone` closes it and leaves the page. */
export default function SaveContactPrompt({ address, onDone }) {
  const [saveContactName, setSaveContactName] = useState('');
  const [saveContactLoading, setSaveContactLoading] = useState(false);

  return (
    <div data-testid="send-save-contact-modal" className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50 p-4">
      <div className="bg-gray-900 border border-gray-700 rounded-2xl w-full max-w-sm p-6">
        <h3 className="text-white font-semibold text-base mb-1">Save as a contact?</h3>
        <p className="text-gray-400 text-xs font-mono mb-4 break-all">
          {address.slice(0, 16)}…{address.slice(-8)}
        </p>
        <input
          type="text"
          data-testid="send-save-contact-name-input"
          placeholder="Contact name"
          value={saveContactName}
          onChange={(e) => setSaveContactName(e.target.value)}
          className="w-full bg-gray-800 border border-gray-700 rounded-xl px-4 py-2.5 text-white text-sm placeholder-gray-500 focus:outline-none focus:border-primary-500 mb-4"
          autoFocus
        />
        <div className="flex gap-3">
          <button
            type="button"
            data-testid="send-save-contact-submit"
            disabled={saveContactLoading}
            onClick={async () => {
              if (!saveContactName.trim()) return;
              setSaveContactLoading(true);
              try {
                await api.post('/contacts', { name: saveContactName.trim(), wallet_address: address });
                toast.success('Contact saved!');
              } catch {
                toast.error('Could not save contact');
              } finally {
                setSaveContactLoading(false);
                onDone();
              }
            }}
            className="flex-1 bg-primary-500 hover:bg-primary-400 disabled:opacity-50 text-white font-semibold py-2.5 rounded-xl text-sm transition-colors"
          >
            {saveContactLoading ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            data-testid="send-save-contact-skip"
            onClick={onDone}
            className="flex-1 bg-gray-700 hover:bg-gray-600 text-white font-semibold py-2.5 rounded-xl text-sm transition-colors"
          >
            Skip
          </button>
        </div>
      </div>
    </div>
  );
}
