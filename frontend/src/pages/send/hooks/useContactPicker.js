import { useState, useEffect, useMemo, useRef } from 'react';
import api from '../../../utils/api';

/** Saved-contact list for the recipient step: loading, search, and keyboard/click-outside handling. */
export function useContactPicker({ form, setForm, setMemoRequired }) {
  const [contacts, setContacts] = useState([]);
  const [contactsLoaded, setContactsLoaded] = useState(false);
  const [showContacts, setShowContacts] = useState(false);
  const [contactSearch, setContactSearch] = useState('');
  const [selectedContactIndex, setSelectedContactIndex] = useState(-1);
  const contactSearchRef = useRef(null);
  const contactListRef = useRef(null);
  const contactsDropdownRef = useRef(null);

  useEffect(() => {
    api
      .get('/contacts')
      .then((r) => setContacts(r.data.contacts || []))
      .catch(() => {})
      .finally(() => setContactsLoaded(true));
  }, []);

  // Filter contacts based on search term
  const filteredContacts = useMemo(() => {
    if (!contactSearch.trim()) return contacts;
    const searchLower = contactSearch.toLowerCase();
    return contacts.filter(
      (contact) =>
        contact.name.toLowerCase().includes(searchLower) ||
        contact.wallet_address.toLowerCase().includes(searchLower)
    );
  }, [contacts, contactSearch]);

  // Reset selected index when search changes
  useEffect(() => {
    setSelectedContactIndex(-1);
  }, [contactSearch]);

  // Focus search input when dropdown opens
  useEffect(() => {
    if (showContacts && contactSearchRef.current) {
      contactSearchRef.current.focus();
    }
  }, [showContacts]);

  // Click-outside + Escape to close contacts dropdown
  useEffect(() => {
    if (!showContacts) return;

    const onMouseDown = (e) => {
      if (!contactsDropdownRef.current) return;
      if (!contactsDropdownRef.current.contains(e.target)) {
        setShowContacts(false);
        setContactSearch('');
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setShowContacts(false);
        setContactSearch('');
      }
    };

    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showContacts]);

  // Handle keyboard navigation in contacts dropdown
  const handleContactKeyDown = (e) => {
    if (!showContacts) return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setSelectedContactIndex((prev) => (prev < filteredContacts.length - 1 ? prev + 1 : prev));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setSelectedContactIndex((prev) => (prev > 0 ? prev - 1 : 0));
        break;
      case 'Enter':
        e.preventDefault();
        if (selectedContactIndex >= 0 && selectedContactIndex < filteredContacts.length) {
          const contact = filteredContacts[selectedContactIndex];
          setForm({
            ...form,
            recipient_address: contact.wallet_address,
            memo: contact.default_memo || form.memo,
          });
          if (contact.memo_required) setMemoRequired(true);
          setShowContacts(false);
          setContactSearch('');
        }
        break;
      case 'Escape':
        e.preventDefault();
        setShowContacts(false);
        setContactSearch('');
        break;
    }
  };

  // Scroll selected contact into view
  useEffect(() => {
    if (selectedContactIndex >= 0 && contactListRef.current) {
      const selectedElement = contactListRef.current.children[selectedContactIndex];
      if (selectedElement) {
        selectedElement.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [selectedContactIndex]);

  return {
    contacts,
    contactsLoaded,
    showContacts,
    setShowContacts,
    contactSearch,
    setContactSearch,
    selectedContactIndex,
    filteredContacts,
    contactSearchRef,
    contactListRef,
    contactsDropdownRef,
    handleContactKeyDown,
  };
}
