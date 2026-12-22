# Runbook: Contract event indexer gap or lag (#1645)

Component: `backend/src/jobs/contractEventIndexer.js`. Alerts: `ContractIndexerLagging`
(`monitoring/alerts.yml`) and the `[ALERT] Contract event indexer gap beyond RPC retention window`
log line sent through `notifyOps` (`backend/src/utils/alerting.js`).

## What happened

Soroban RPC keeps contract events only for a retention window (about 7 days by default; providers
vary). The indexer tracks a cursor per contract in `contract_event_indexer_state.last_indexed_ledger`.
If the indexer is down, stuck or crash-looping for longer than the retention window, the events between
the cursor and the RPC's `oldestLedger` can no longer be fetched. The DB then drifts from chain state.

## Detection

- **Critical alert** in the logs (`alert: true`) and in `OPS_ALERT_WEBHOOK_URL` if configured. The alert
  fires once when a contract enters `gap`, not on every retry.
- **`/api/admin/health`** → `contract_indexer.contracts.<contract_id>.indexer_status`. `gap` means
  recovery is pending or has failed. `contract_indexer.status` is `degraded` if any contract is in `gap`.
- **Prometheus** `contract_indexer_lag_ledgers{contract}`. `ContractIndexerLagging` fires above 720
  ledgers (about 1 hour) for 5 minutes.

## What the indexer does automatically

1. Each run calls `getHealth` and reads `latestLedger` and `oldestLedger`.
2. If the cursor is behind `oldestLedger`, the contract is marked `gap` and the alert is sent.
3. It reconciles from live state by calling the RPC contract getters (`get_contract_version`,
   `is_paused`, `get_pending_upgrade`, admin getter) through `services/contractState.js`. The result
   must come from RPC. The event-log fallback is rejected, because it is the stale data being recovered from.
4. On success the cursor moves to `oldestLedger - 1`, the contract returns to `ok`, and normal indexing resumes.
5. On failure the status stays `gap`, the cursor does not move, and the next run retries without re-alerting.

**Limitation:** step 3 reads only contract-level state. Per-entity rows (escrows, disputes, KYC
attestations) are not rebuilt automatically, because the contracts do not expose a way to enumerate them.
Those rows must be checked and fixed by hand (see below).

## Manual recovery

1. **Confirm the window.** Check the RPC's retained range:
   ```
   curl -s -X POST "$SOROBAN_RPC_URL" -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'
   ```
   Note `oldestLedger` and `latestLedger`.
2. **Check the cursor and status.** Look at `contract_event_indexer_state` for the affected
   `contract_id` (`last_indexed_ledger`, `indexer_status`, `last_update`).
3. **If status is `gap` and the indexer is retrying:** look for `Live contract state not available
   from RPC` in the logs. Fix RPC reachability (`SOROBAN_RPC_URL`, provider status). The retry runs on its own.
4. **Reconcile per-entity state.** For the affected window (`cursor` to `oldestLedger - 1`), compare the
   DB against chain state with the getters (`get_escrow`, `get_dispute`, and per-user index getters where
   present). Fix `escrows`, `disputes`, and KYC rows that differ. Record what you changed and why.
5. **Only after step 4**, if the automatic recovery is stuck, move the cursor past the gap by hand:
   ```sql
   UPDATE contract_event_indexer_state
      SET last_indexed_ledger = <oldestLedger - 1>, indexer_status = 'ok', gaps = '[]'::jsonb, last_update = NOW()
    WHERE contract_id = '<contract_id>';
   ```
   The next run resumes from `oldestLedger`. Skipping step 4 means the DB stays drifted.
6. **Verify.** `contract_indexer_lag_ledgers{contract}` should fall toward 0 within a few runs, and
   `/api/admin/health` should report `ok` for the contract.

## Prevention

- Keep the indexer running. Its cron is `CRON_CONTRACT_INDEXER` (default every 2 minutes), and
  `job_last_success_timestamp{job="contractEventIndexer"}` shows whether it is succeeding.
- Keep `contract_indexer_lag_ledgers` alerting on, so lag is caught long before retention is reached.
- Use an RPC provider whose retention window is known and at least as long as the longest expected outage.
