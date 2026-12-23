import { useState, useEffect, useCallback, useRef } from 'react';
import api from '../../../utils/api';
import { useVisibleInterval } from '../../../hooks/useVisibleInterval';
import { QUOTE_FRESHNESS_MS } from '../../../utils/send/constants';

/**
 * Path-payment quote state: debounced path finding (strict send / strict
 * receive), and the Issue #998 quote-freshness auto re-quote on Review/Confirm.
 */
export function usePathQuote({ form, isCrossAsset, sendMode, step, setFeeXLM }) {
  const [pathResult, setPathResult] = useState(null);
  const [pathLoading, setPathLoading] = useState(false);
  // Issue #998: timestamp of the last successful quote (path/fee) fetch, plus
  // flags for the auto re-quote indicator on the Review/Confirm screens.
  const [quoteFetchedAt, setQuoteFetchedAt] = useState(null);
  const [quoteRefreshed, setQuoteRefreshed] = useState(false);
  const [quoteRefreshing, setQuoteRefreshing] = useState(false);
  // Ref to abort any in-flight path request when form values change
  const pathAbortRef = useRef(null);

  // Debounced path finding
  const findPath = useCallback(async () => {
    // Abort any previous in-flight request
    pathAbortRef.current?.abort();
    const controller = new AbortController();
    pathAbortRef.current = controller;

    if (!isCrossAsset || !form.amount || !form.recipient_address) {
      setPathResult(null);
      setPathLoading(false);
      return;
    }
    setPathLoading(true);
    try {
      if (sendMode === 'receive') {
        // Strict receive: user specifies destination amount, we find source amount
        const res = await api.post(
          '/payments/find-receive-path',
          {
            source_asset: form.asset,
            destination_asset: form.destination_asset,
            destination_amount: parseFloat(form.amount),
            recipient_address: form.recipient_address,
          },
          { signal: controller.signal }
        );
        setPathResult(res.data);
        setQuoteFetchedAt(Date.now());
      } else {
        // Strict send: user specifies source amount, we find destination amount
        const res = await api.post(
          '/payments/find-path',
          {
            source_asset: form.asset,
            source_amount: parseFloat(form.amount),
            destination_asset: form.destination_asset,
            recipient_address: form.recipient_address,
          },
          { signal: controller.signal }
        );
        setPathResult(res.data);
        setQuoteFetchedAt(Date.now());
      }
    } catch (err) {
      // Ignore abort errors — they are intentional cancellations
      if (err.name !== 'CanceledError' && err.name !== 'AbortError') {
        setPathResult(null);
      }
    } finally {
      // Only clear loading state if this request was not superseded
      if (!controller.signal.aborted) {
        setPathLoading(false);
      }
    }
  }, [
    form.amount,
    form.asset,
    form.destination_asset,
    form.recipient_address,
    isCrossAsset,
    sendMode,
  ]);

  useEffect(() => {
    // Clear stale result immediately so the UI never shows data for old inputs
    setPathResult(null);
    const timer = setTimeout(findPath, 600);
    return () => {
      clearTimeout(timer);
      pathAbortRef.current?.abort();
    };
  }, [findPath]);

  // Issue #998: re-fetch the current quote (network fee + path rate) and flag
  // the change so the UI can tell the user the numbers were refreshed.
  const refreshQuote = useCallback(async () => {
    setQuoteRefreshing(true);
    try {
      if (isCrossAsset && form.amount && form.recipient_address) {
        await findPath();
      }
      try {
        const r = await api.get('/payments/estimate-fee');
        setFeeXLM(r.data.fee_xlm);
      } catch {
        // Keep the previous fee if the estimate call fails — never block confirm.
      }
    } finally {
      setQuoteFetchedAt(Date.now());
      setQuoteRefreshing(false);
      setQuoteRefreshed(true);
    }
  }, [findPath, isCrossAsset, form.amount, form.recipient_address, setFeeXLM]);

  // Issue #998: while the user sits on the Review/Confirm screens, watch for a
  // stale quote and re-quote automatically instead of confirming the original.
  // Paused while the tab is hidden; returning to it checks straight away.
  useVisibleInterval(
    () => {
      if (Date.now() - quoteFetchedAt > QUOTE_FRESHNESS_MS) {
        refreshQuote();
      }
    },
    5000,
    { enabled: step >= 3 && Boolean(quoteFetchedAt) },
  );

  return {
    pathResult,
    setPathResult,
    pathLoading,
    quoteFetchedAt,
    setQuoteFetchedAt,
    quoteRefreshed,
    setQuoteRefreshed,
    quoteRefreshing,
  };
}
