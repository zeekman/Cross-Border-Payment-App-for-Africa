const client = require('prom-client');

const registry = new client.Registry();

// Default Node.js process metrics (memory, CPU, event loop lag, etc.)
client.collectDefaultMetrics({ register: registry });

const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.01, 0.05, 0.1, 0.3, 0.5, 1, 2, 5],
  registers: [registry],
});

const horizonRequestDuration = new client.Histogram({
  name: 'horizon_request_duration_seconds',
  help: 'Stellar Horizon API call duration in seconds',
  labelNames: ['operation', 'success'],
  buckets: [0.05, 0.1, 0.3, 0.5, 1, 2, 5, 10],
  registers: [registry],
});

const dbQueryDuration = new client.Histogram({
  name: 'db_query_duration_seconds',
  help: 'PostgreSQL query duration in seconds',
  labelNames: ['success'],
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1],
  registers: [registry],
});

const wsConnections = new client.Gauge({
  name: 'websocket_active_connections',
  help: 'Number of active Horizon WebSocket stream connections',
  registers: [registry],
});

const priceOracleFetchTotal = new client.Counter({
  name: 'price_oracle_fetch_total',
  help: 'Upstream price oracle fetches',
  labelNames: ['source', 'status'],
  registers: [registry],
});

const priceAgeSeconds = new client.Gauge({
  name: 'price_age_seconds',
  help: 'Age in seconds of the price rate currently served',
  labelNames: ['source'],
  registers: [registry],
});

const priceSourceInfo = new client.Gauge({
  name: 'price_source_info',
  help: 'Currently active price source (value is always 1)',
  labelNames: ['source'],
  registers: [registry],
});

const priceOutlierRejectedTotal = new client.Counter({
  name: 'price_outlier_rejected_total',
  help: 'Price updates rejected by the outlier/jump guard',
  labelNames: ['source'],
  registers: [registry],
});

const anchorPollDuration = new client.Histogram({
  name: 'anchor_poll_duration_seconds',
  help: 'Anchor transaction-status poll duration in seconds, per anchor',
  labelNames: ['anchor', 'success'],
  buckets: [0.05, 0.1, 0.3, 0.5, 1, 2, 5, 10],
  registers: [registry],
});

const paymentsTotal = new client.Counter({
  name: 'afripay_payments_total',
  help: 'Total payment state changes',
  labelNames: ['status', 'asset'],
  registers: [registry],
});

const paymentAmountUsdc = new client.Histogram({
  name: 'afripay_payment_amount_usdc',
  help: 'Distribution of payment amounts in USDC',
  buckets: [1, 5, 10, 50, 100, 500, 1000, 5000, 10000],
  registers: [registry],
});

const afripayHorizonDuration = new client.Histogram({
  name: 'afripay_horizon_request_duration_ms',
  help: 'Horizon API call latency in milliseconds',
  labelNames: ['endpoint'],
  buckets: [50, 100, 250, 500, 1000, 2500, 5000, 10000],
  registers: [registry],
});

const outboxLagSeconds = new client.Gauge({
  name: 'afripay_outbox_lag_seconds',
  help: 'Age in seconds of the oldest undispatched outbox event',
  registers: [registry],
});

const outboxPendingEvents = new client.Gauge({
  name: 'afripay_outbox_pending_events',
  help: 'Number of outbox events awaiting dispatch',
  registers: [registry],
});

const outboxDispatchTotal = new client.Counter({
  name: 'afripay_outbox_dispatch_total',
  help: 'Outbox dispatch attempts by consumer and outcome',
  labelNames: ['consumer', 'status'],
// KYC attestation reconciliation (issue #1664): DB vs on-chain divergence counts.
const kycMismatchTotal = new client.Counter({
  name: 'kyc_mismatch_total',
  help: 'KYC DB vs on-chain attestation mismatches detected, by divergence type',
  labelNames: ['type'],
  registers: [registry],
});

const activeUsers = new client.Gauge({
  name: 'afripay_active_users',
  help: 'Users with sessions active in last 5 minutes',
  registers: [registry],
});

const emailQueueDepth = new client.Gauge({
  name: 'afripay_email_queue_depth',
  help: 'Email queue waiting job count',
  registers: [registry],
});

// Ledger-listener liveness (BE-198). Lag is measured in ledgers between the newest
// payment Horizon has and the newest payment the listener's stream has delivered, so
// a quiet network reads 0 rather than looking stale.
const ledgerListenerLagLedgers = new client.Gauge({
  name: 'ledger_listener_lag_ledgers',
  help: 'Ledgers between the newest payment on Horizon and the newest payment the listener stream has delivered',
  registers: [registry],
});

const ledgerListenerLastEventTimestampSeconds = new client.Gauge({
  name: 'ledger_listener_last_event_timestamp_seconds',
  help: 'Unix time of the last proof of life from the ledger listener (stream event or caught-up poll)',
  registers: [registry],
});

// Contract event indexer lag (#1645): ledgers between the RPC head and the indexer cursor.
const contractIndexerLagLedgers = new client.Gauge({
  name: 'contract_indexer_lag_ledgers',
  help: 'Ledgers between the Soroban RPC latest ledger and the contract event indexer cursor',
  labelNames: ['contract'],
// Stream health for the single ledger-level payments stream (issue #1675).
const ledgerListenerConnected = new client.Gauge({
  name: 'ledger_listener_connected',
  help: '1 while the ledger payments stream is open, 0 otherwise',
  registers: [registry],
});

const ledgerListenerReconnectsTotal = new client.Counter({
  name: 'ledger_listener_reconnects_total',
  help: 'Total reconnects of the ledger payments stream',
  registers: [registry],
});

const ledgerListenerLagSeconds = new client.Gauge({
  name: 'ledger_listener_lag_seconds',
  help: 'Seconds between the newest payment on Horizon and the newest payment the listener stream has delivered',
  registers: [registry],
});

// Durable webhook delivery queue (BE-217), same pattern as the email queue gauge.
const webhookQueueDepth = new client.Gauge({
  name: 'afripay_webhook_queue_depth',
  help: 'Webhook delivery jobs by state',
  labelNames: ['state'],
  registers: [registry],
});

const webhookDeliveriesTotal = new client.Counter({
  name: 'afripay_webhook_deliveries_total',
  help: 'Webhook delivery attempts by result (delivered, retry, failed, skipped)',
  labelNames: ['result'],
  registers: [registry],
});

const webhookEndpointsDisabledTotal = new client.Counter({
  name: 'afripay_webhook_endpoints_disabled_total',
  help: 'Webhook endpoints automatically disabled after consecutive failed events',
  registers: [registry],
});

const smsSendTotal = new client.Counter({
  name: 'sms_send_total',
  help: 'SMS send attempts by provider (twilio, africastalking, mock) and status (success, failure)',
  labelNames: ['provider', 'status'],
  registers: [registry],
});

const savingsReconciliationMismatchesTotal = new client.Counter({
  name: 'afripay_savings_reconciliation_mismatches_total',
  help: 'DB savings rows vs on-chain savings-vault mismatches found by the reconciliation job, by kind',
  labelNames: ['kind'],
  registers: [registry],
});

const amlScreeningsTotal = new client.Counter({
  name: 'afripay_aml_screenings_total',
  help: 'Total AML screening decisions, labelled by outcome (clear, flagged, error, not_screened)',
  labelNames: ['status'],
  registers: [registry],
});

const amlScreeningCoverageGauge = new client.Gauge({
  name: 'afripay_aml_screening_coverage_ratio',
  help: 'Ratio of AML screening attempts performed by a real provider vs total attempts (provider screens + passthrough)',
  registers: [registry],
});

const rateLimiterDegraded = new client.Gauge({
  name: 'afripay_rate_limiter_degraded',
  help: 'Whether a rate limiter has fallen back to per-process in-memory limiting (1) or is using shared Redis (0), labelled by limiter prefix',
  labelNames: ['prefix'],
  registers: [registry],
});

const rateLimiterRedisFailuresTotal = new client.Counter({
  name: 'afripay_rate_limiter_redis_failures_total',
  help: 'Total times the rate limiter Redis store was unavailable, labelled by prefix and reason',
  labelNames: ['prefix', 'reason'],
  registers: [registry],
});

// BE-034: distributed lock heartbeat/renewal metrics
const distributedLockRenewalFailuresTotal = new client.Counter({
  name: 'afripay_distributed_lock_renewal_failures_total',
  help: 'Total times a distributed lock heartbeat renewal failed or lost ownership, labelled by lock key',
  labelNames: ['lock_key'],
  registers: [registry],
});

const distributedLockLostTotal = new client.Counter({
  name: 'afripay_distributed_lock_lost_total',
  help: 'Total times a long-running job detected it lost its distributed lock mid-run, labelled by lock key',
  labelNames: ['lock_key'],
  registers: [registry],
});

// BE-036: Horizon fallback duration metrics
const horizonFallbackActive = new client.Gauge({
  name: 'afripay_horizon_fallback_active',
  help: 'Whether the backend is currently serving Horizon requests from the fallback node (1) or primary (0)',
  registers: [registry],
});

const horizonFallbackDurationSeconds = new client.Gauge({
  name: 'afripay_horizon_fallback_duration_seconds',
  help: 'How long (seconds) the current fallback activation has been continuously active; 0 when on primary',
  registers: [registry],
});

const horizonFallbackAlertsTotal = new client.Counter({
  name: 'afripay_horizon_fallback_alerts_total',
  help: 'Total times an alert was raised for Horizon fallback exceeding the configured duration threshold',
  registers: [registry],
});

// BE-037: geo-restriction denial metrics
const geoDenialsTotal = new client.Counter({
  name: 'afripay_geo_denials_total',
  help: 'Total requests denied by geo-restriction, labelled by country and route',
  labelNames: ['country', 'route'],
  registers: [registry],
});

const txQueueDepth = new client.Gauge({
  name: 'afripay_tx_queue_depth',
  help: 'Number of per-wallet transaction submission queues currently holding a pending/in-flight task (txQueue.js)',
  registers: [registry],
});

const txQueueBackpressure = new client.Gauge({
  name: 'afripay_tx_queue_backpressure',
  help: 'Whether the transaction submission queue is under backpressure — total pending tasks across all wallet queues exceeds the configured threshold (1) or not (0)',
  registers: [registry],
});

const txQueuePendingTasksTotal = new client.Gauge({
  name: 'afripay_tx_queue_pending_tasks_total',
  help: 'Total pending/in-flight tasks across all per-wallet transaction submission queues (txQueue.js)',
  registers: [registry],
});

const sep31CallbackSkippedTotal = new client.Counter({
  name: 'afripay_sep31_callback_skipped_total',
  help: 'Total SEP-31 callbacks skipped instead of being delivered, labelled by reason',
  labelNames: ['reason'],
  registers: [registry],
});

// BE-222: background job metrics
const jobRunsTotal = new client.Counter({
  name: 'job_runs_total',
  help: 'Scheduled job runs by outcome (success|error|skipped_locked)',
  labelNames: ['job', 'status'],
  registers: [registry],
});

const jobDurationSeconds = new client.Histogram({
  name: 'job_duration_seconds',
  help: 'Scheduled job duration in seconds',
  labelNames: ['job'],
  buckets: [0.1, 0.5, 1, 5, 15, 30, 60, 300, 900],
  registers: [registry],
});

const jobLastSuccessTimestamp = new client.Gauge({
  name: 'job_last_success_timestamp',
  help: 'Unix time (seconds) of the last successful run of each job',
  labelNames: ['job'],
  registers: [registry],
});

const jobIntervalSeconds = new client.Gauge({
  name: 'job_interval_seconds',
  help: 'Approximate cron interval of each job in seconds (for staleness alerts)',
  labelNames: ['job'],
  registers: [registry],
});

const jobItemsProcessedTotal = new client.Counter({
  name: 'job_items_processed_total',
  help: 'Items processed by scheduled jobs',
  labelNames: ['job'],
  registers: [registry],
});

// BE-178: fraud rule load/evaluation failures
const fraudRuleErrorsTotal = new client.Counter({
  name: 'fraud_rule_errors_total',
  help: 'Total fraud rule load or evaluation errors, labelled by stage (load, evaluate) and rule',
  labelNames: ['stage', 'rule'],
  registers: [registry],
});

// Usage of deprecated endpoint aliases (e.g. /api/wallet/contacts) so sunsets can be enforced on data.
const deprecatedEndpointRequestsTotal = new client.Counter({
  name: 'deprecated_endpoint_requests_total',
  help: 'Total requests served by a deprecated endpoint alias, labelled by route',
  labelNames: ['route'],
  registers: [registry],
});

// BE-172: shared Redis connection readiness (dropped by a bad merge).
const redisUp = new client.Gauge({
  name: 'redis_up',
  help: 'Whether the shared Redis connection is ready (1) or unavailable (0)',
  registers: [registry],
});

// PostgreSQL pool gauges (updated by db.js on every pool event).
const dbPoolTotal = new client.Gauge({
  name: 'db_pool_total',
  help: 'Total number of clients in the PostgreSQL pool (active + idle)',
  registers: [registry],
});

const dbPoolIdle = new client.Gauge({
  name: 'db_pool_idle',
  help: 'Number of idle clients in the PostgreSQL pool',
  registers: [registry],
});

const dbPoolWaiting = new client.Gauge({
  name: 'db_pool_waiting',
  help: 'Number of queued requests waiting for a PostgreSQL pool client',
// #1680: referral fraud review queue
const referralReviewsPending = new client.Gauge({
  name: 'referral_reviews_pending',
  help: 'Number of referral rewards currently held in pending_review awaiting admin decision',
  registers: [registry],
});

const referralReviewsTotal = new client.Counter({
  name: 'referral_reviews_total',
  help: 'Total referral review outcomes, labelled by outcome (approved, rejected, expired)',
  labelNames: ['outcome'],
  registers: [registry],
});

const referralReviewApprovalRate = new client.Gauge({
  name: 'referral_review_approval_rate',
  help: 'Ratio of approved referral reviews to all decided reviews (approved + rejected)',
  registers: [registry],
});

module.exports = {
  dbPoolTotal,
  dbPoolIdle,
  dbPoolWaiting,
  referralReviewsPending,
  referralReviewsTotal,
  referralReviewApprovalRate,
  priceOracleFetchTotal,
  priceAgeSeconds,
  priceSourceInfo,
  priceOutlierRejectedTotal,
  registry,
  redisUp,
  httpRequestDuration,
  horizonRequestDuration,
  dbQueryDuration,
  wsConnections,
  anchorPollDuration,
  paymentsTotal,
  paymentAmountUsdc,
  afripayHorizonDuration,
  activeUsers,
  emailQueueDepth,
  ledgerListenerLagLedgers,
  ledgerListenerLastEventTimestampSeconds,
  contractIndexerLagLedgers,
  webhookQueueDepth,
  webhookDeliveriesTotal,
  webhookEndpointsDisabledTotal,
  amlScreeningsTotal,
  savingsReconciliationMismatchesTotal,
  amlScreeningCoverageGauge,
  smsSendTotal,
  rateLimiterDegraded,
  rateLimiterRedisFailuresTotal,
  distributedLockRenewalFailuresTotal,
  distributedLockLostTotal,
  horizonFallbackActive,
  horizonFallbackDurationSeconds,
  horizonFallbackAlertsTotal,
  geoDenialsTotal,
  txQueueDepth,
  txQueueBackpressure,
  txQueuePendingTasksTotal,
  sep31CallbackSkippedTotal,
  jobRunsTotal,
  jobDurationSeconds,
  jobLastSuccessTimestamp,
  jobIntervalSeconds,
  jobItemsProcessedTotal,
  fraudRuleErrorsTotal,
  deprecatedEndpointRequestsTotal,
  outboxLagSeconds,
  outboxPendingEvents,
  outboxDispatchTotal,
};
