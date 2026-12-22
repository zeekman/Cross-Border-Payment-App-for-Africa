const { Pool } = require('pg');
const { dbQueryDuration, dbPoolTotal, dbPoolIdle, dbPoolWaiting } = require('./utils/metrics');
const logger = require('./utils/logger');

const WAITING_ALERT_THRESHOLD = 5;
const SLOW_QUERY_THRESHOLD_MS = Number(process.env.DB_SLOW_QUERY_MS) || 500;
const POOL_STATS_INTERVAL_MS = parseInt(process.env.DB_POOL_STATS_INTERVAL_MS) || 60_000;

const connectionString = process.env.DATABASE_URL;
const max = Number(process.env.DB_POOL_MAX) || 20;
const idleTimeoutMillis = Number(process.env.DB_POOL_IDLE_TIMEOUT_MS) || 30_000;
const connectionTimeoutMillis = Number(process.env.DB_CONNECTION_TIMEOUT_MS) || 5_000;

const pool = new Pool({
  connectionString,
  max,
  idleTimeoutMillis,
  connectionTimeoutMillis,
  statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 15000,
  idle_in_transaction_session_timeout:
    Number(process.env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS) || 30_000,
  application_name: `afripay-${process.env.PROCESS_ROLE || 'api'}`,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: true, ca: process.env.DB_SSL_CA } : undefined,
});

// Keeps the exported pool gauges in sync with the live pool counters.
function updatePoolMetrics() {
  dbPoolTotal.set(pool.totalCount);
  dbPoolIdle.set(pool.idleCount);
  dbPoolWaiting.set(pool.waitingCount);
}

// Emitted each time a new physical client is connected to the PostgreSQL server.
pool.on('connect', (client) => {
  updatePoolMetrics();
  logger.debug('DB pool: new client connected', {
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
  });
});

// Emitted each time a client is checked out from the pool.
pool.on('acquire', (client) => {
  updatePoolMetrics();
  logger.debug('DB pool: client acquired', {
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
  });

  if (pool.waitingCount > WAITING_ALERT_THRESHOLD) {
    logger.error('DB pool: waiting queue exceeded threshold', {
      waitingCount: pool.waitingCount,
      threshold: WAITING_ALERT_THRESHOLD,
      totalCount: pool.totalCount,
      idleCount: pool.idleCount,
    });
  }
});

// Emitted each time a client is removed from the pool and disconnected.
pool.on('remove', (client) => {
  updatePoolMetrics();
  logger.debug('DB pool: client removed', {
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
  });
});

// Emitted whenever an idle client in the pool encounters an error.
pool.on('error', (err) => {
  updatePoolMetrics();
  logger.error('DB pool: unexpected error on idle client', {
    message: err.message,
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
  });
});

// Periodic pool health snapshot — unref'd so it doesn't prevent process exit.
// Not started under Jest: a timer firing after a test has mocked the logger
// used to throw outside any test and crash the whole --runInBand process.
if (process.env.NODE_ENV !== 'test') {
  setInterval(() => {
    try {
      logger.info('DB pool stats', getPoolStats());
    } catch (_) {
      // Logging must never take the process down.
    }
  }, POOL_STATS_INTERVAL_MS).unref();
}

/**
 * Executes a SQL query using a client from the pool.
 * @param {string} text - SQL query string
 * @param {Array} params - Query parameters
 * @returns {Promise<Object>} - Query result
 */
async function query(text, params) {
  const end = dbQueryDuration.startTimer();
  const start = Date.now();
  try {
    const result = await pool.query(text, params);
    const duration = Date.now() - start;
    end({ success: 'true' });
    if (duration > SLOW_QUERY_THRESHOLD_MS) {
      // Never log parameters — they may contain PII or secrets.
      logger.warn('Slow query detected', {
        queryName: queryName(text),
        duration,
        thresholdMs: SLOW_QUERY_THRESHOLD_MS,
      });
    }
    return result;
  } catch (err) {
    end({ success: 'false' });
    throw err;
  }
}

/**
 * Returns a snapshot of the current pool health metrics.
 * @returns {{ total: number, idle: number, waiting: number }}
 */
function getPoolStats() {
  return {
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
  };
}

module.exports = {
  query,
  pool,
  getPoolStats,
};
