const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const Sentry = require('@sentry/node');

const requestId = require('./middleware/requestId');
const { tracingMiddleware } = require('./utils/tracing');
const { isSorobanError, toApiError } = require('./utils/sorobanErrors');
const metricsMiddleware = require('./middleware/metricsMiddleware');
const errorHandler = require('./middleware/errorHandler');
const { registry, deprecatedEndpointRequestsTotal } = require('./utils/metrics');
const rateLimit = require('express-rate-limit');

const { getHealth: getLedgerHealth } = require('./services/ledgerListener');

const authRoutes = require('./routes/auth');
const accountRoutes = require('./routes/account');
const walletRoutes = require('./routes/wallet');
const paymentRoutes = require('./routes/payments');
const paymentRequestRoutes = require('./routes/paymentRequests');
const scheduledPaymentRoutes = require('./routes/scheduledPayments');
const savingsRoutes = require('./routes/savings');
const anchorRoutes = require('./routes/anchor');
const kycRoutes = require('./routes/kyc');
const adminRoutes = require('./routes/admin');
const webhookRoutes = require('./routes/webhooks');
const toolsRoutes = require('./routes/tools');
const assetsRoutes = require('./routes/assets');
const notificationRoutes = require('./routes/notifications');
const sep10Routes = require('./routes/sep10');
const sep31Routes = require('./routes/sep31');
const devRoutes = require('./routes/dev');
const stellarTomlRoutes = require('./routes/stellarToml');
const analyticsRoutes = require('./routes/analytics');
const dexRoutes = require('./routes/dex');
const supportRoutes = require('./routes/support');
const agentEscrowRoutes = require('./routes/agentEscrow');
const referralRoutes = require('./routes/referrals');
const loyaltyRoutes = require('./routes/loyalty');
const disputeRoutes = require('./routes/disputes');
const pricesRoutes = require('./routes/prices');
const channelsRoutes = require('./routes/channels');
const contractsRoutes = require('./routes/contracts');
const ledgerRoutes = require('./routes/ledger');
const contactsRoutes = require('./routes/contacts');
const ipAllowlist = require('./middleware/ipAllowlist');
const geoRestriction = require('./middleware/geoRestriction');
const deprecate = require('./middleware/deprecate');

const swaggerJsdoc = require('swagger-jsdoc');
const swaggerUi = require('swagger-ui-express');
const paymentSendValidators = require('./validators/paymentSendValidators');
const paymentRequestValidators = require('./validators/paymentRequestValidators');

const logger = require('./utils/logger');
const { resolveTrustProxy } = require('./utils/trustProxy');
const {
  runHealthChecks,
  runDeepHealthChecks,
  runLivenessCheck,
  runReadinessChecks,
} = require('./services/health');

const app = express();
// req.ip drives rate limiting, the admin IP allow-list and geo-restriction,
// so only TRUSTED_PROXIES controls which hops may set X-Forwarded-For.
app.set('trust proxy', resolveTrustProxy(process.env, logger));

// Sentry v8 removed the v7 `Sentry.Handlers` namespace. Request isolation is
// handled by `Sentry.init()` and errors are captured via
// `Sentry.setupExpressErrorHandler(app)` registered after all routes below.

app.use(requestId);
app.use((req, res, next) => {
  req.logger = logger.child({ requestId: req.requestId });
  next();
});
app.use(tracingMiddleware);
app.use(metricsMiddleware);
app.use(cookieParser());
app.use((req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
  next();
});

// Helmet is instantiated once at startup. The per-request CSP nonce is supplied
// via a directive function that reads res.locals.cspNonce at request time.
const helmetMiddleware = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      scriptSrc: ["'self'", (req, res) => `'nonce-${res.locals.cspNonce}'`],
      connectSrc: ["'self'", 'https://horizon.stellar.org', 'wss://horizon.stellar.org'],
      imgSrc: ["'self'", 'data:'],
      frameAncestors: ["'none'"],
    },
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  },
  frameguard: { action: 'deny' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
});
app.use(helmetMiddleware);

// Helmet 8 has no `permissionsPolicy` option, so emit the header explicitly.
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
});

app.use(cors({ origin: process.env.FRONTEND_URL, credentials: true, maxAge: 86400 }));
app.use(express.json());

app.use((req, res, next) => {
  res.removeHeader('Server');
  next();
});

// Serve uploaded avatars after the security middleware so responses carry
// nosniff, CSP and Cross-Origin-Resource-Policy headers.
const path = require('path');
app.use('/uploads/avatars', express.static(path.join(__dirname, '../uploads/avatars'), {
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
  },
}));

// Granular per-endpoint rate limiting (Redis-backed when REDIS_URL is set).
// Auth limiters are mounted per route in routes/auth.js (BE-194).
app.use('/api/auth', authRoutes);
// Data-subject requests: data export and account deletion (BE-232)
app.use('/api/account', accountRoutes);
// Versioned API router tree (#1676). Every business route is mounted under
// `/api/v1`; the unversioned `/api` prefix stays as a deprecated alias that
// emits `Deprecation`/`Sunset`/`Link` headers. SEP and `.well-known` routes
// are mounted separately below at their spec-required paths.
const apiRouter = express.Router();

// Authenticated wallet/payment data must never be cached (FE-162)
apiRouter.use(['/wallet', '/payments'], (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// ---------------------------------------------------------------------------
// Geo-restriction (OFAC / sanctions) decision table — issue #1681
// ---------------------------------------------------------------------------
// Every router mount below is listed with an explicit decision. `geoRestriction`
// resolves the real client IP via `utils/trustProxy.js` (driven by TRUST_PROXY)
// and denies requests from sanctioned jurisdictions. A misconfigured TRUST_PROXY
// lets a client spoof X-Forwarded-For and bypass gating, so the decision for
// each mount is recorded here rather than left implicit.
//
// | Mount                        | Geo-gated | Rationale                                                        |
// |------------------------------|-----------|------------------------------------------------------------------|
// | /api/auth                    | no        | Login/registration only; no value moves. Geo check happens on     |
// |                              |           | the first value-moving call.                                     |
// | /api/wallet/contacts (alias)| yes       | Deprecated alias of /api/contacts; must match canonical gating.   |
// | /api/wallet                  | yes       | Balances, transfers, withdrawals — moves value.                   |
// | /api/payments                | yes       | Payment submission — moves value.                                 |
// | /api/payment-requests        | yes       | Creates/fulfils payment requests — moves value.                   |
// | /api/scheduled-payments      | yes       | Schedules value transfers.                                        |
// | /api/savings                 | yes       | Deposits/withdrawals — moves value.                               |
// | /api/anchor                  | yes       | Anchor deposits/withdrawals — moves value.                        |
// | /api/analytics               | no        | Read-only aggregates; no value moves.                             |
// | /api/dex                     | yes       | DEX swaps/trades — moves value.                                   |
// | /api/support                 | no        | Support tickets; no value moves.                                  |
// | /api/escrow                  | yes       | Agent escrow — holds/moves value.                                 |
// | /api/referrals               | no        | Referral codes/attribution; no value moves.                       |
// | /api/loyalty                 | yes       | `redeem` moves value (points → credit); whole router gated.       |
// | /api/disputes                | yes       | Filing fees move value; whole router gated.                       |
// | /api/kyc                     | no        | Identity verification; no value moves.                            |
// | /api/admin                   | no        | Protected by ipAllowlist (operator-only); not geo-gated.          |
// | /api/prices                  | no        | Public price feed; no value moves.                                |
// | /api/channels                | yes       | Channel funding/withdrawals — moves value.                        |
// | /api/contracts               | no        | Contract metadata reads; no value moves.                          |
// | /api/ledger                  | no        | Ledger reads; no value moves.                                     |
// | /api/contacts                | yes       | Canonical contacts mount; matches /api/wallet/contacts alias.     |
// | /api/webhooks                | no        | Inbound provider callbacks; authenticated by signature.           |
// | /api/tools                   | no        | Utility/read-only helpers; no value moves.                        |
// | /api/assets                  | no        | Asset metadata reads; no value moves.                             |
// | /api/notifications           | no        | Notification delivery; no value moves.                            |
// | /.well-known/stellar         | no        | Public stellar.toml discovery; no value moves.                    |
// | /api/sep10                   | no        | SEP-10 auth challenge; no value moves.                            |
// | /api/sep31                   | yes       | SEP-31 cross-border payments — moves value.                       |
// | /api/dev                     | no        | Non-production only (NODE_ENV !== 'production').                  |
// | /                            | no        | stellar.toml root; no value moves.                                |
// ---------------------------------------------------------------------------

// Deprecated alias for /api/contacts (BE-188) — same router and middleware stack.
// It lives under /wallet, so it gets the same geo-restriction (BE-192).
const CONTACTS_SUNSET = 'Wed, 31 Mar 2027 00:00:00 GMT';
const CONTACTS_ALIAS_ROUTE = '/api/wallet/contacts';
app.use(CONTACTS_ALIAS_ROUTE, (req, res, next) => {
  // Counted before geo-restriction so every alias hit is visible, including denials.
  deprecatedEndpointRequestsTotal.inc({ route: CONTACTS_ALIAS_ROUTE });
  next();
}, geoRestriction, (req, res, next) => {
  res.set('Deprecation', 'true');
  res.set('Sunset', CONTACTS_SUNSET);
  res.set('Link', '</api/contacts>; rel="successor-version"');
  // Driven by the clock: once the sunset date has passed, the alias is gone (410) with no deploy needed.
  if (Date.now() >= Date.parse(CONTACTS_SUNSET)) {
    return res.status(410).json({
      error: 'Gone',
      message: 'This endpoint has been removed. Use /api/contacts instead.',
      successor: '/api/contacts',
    });
  }
  next();
}, contactsRoutes);
apiRouter.use('/wallet/contacts', geoRestriction, deprecate({
  sunset: CONTACTS_SUNSET,
  successor: '/api/contacts',
}), contactsRoutes);
// Single geo-gated mount: an earlier ungated mount of the same router ran
// first and silently bypassed the OFAC geo-restriction for wallet routes.
// BE-192: mount the wallet router exactly once. An earlier unguarded mount
// above this line handled every request and bypassed geoRestriction.
apiRouter.use('/wallet', geoRestriction, walletRoutes);
apiRouter.use('/auth', authRoutes);
apiRouter.use('/payments', geoRestriction, paymentRoutes);
apiRouter.use('/payment-requests', geoRestriction, paymentRequestRoutes);
apiRouter.use('/scheduled-payments', geoRestriction, scheduledPaymentRoutes);
apiRouter.use('/savings', geoRestriction, savingsRoutes);
apiRouter.use('/anchor', geoRestriction, anchorRoutes);
apiRouter.use('/analytics', analyticsRoutes);
apiRouter.use('/dex', geoRestriction, dexRoutes);
apiRouter.use('/support', supportRoutes);
apiRouter.use('/escrow', geoRestriction, agentEscrowRoutes);
apiRouter.use('/referrals', referralRoutes);
apiRouter.use('/loyalty', loyaltyRoutes);
apiRouter.use('/disputes', disputeRoutes);
apiRouter.use('/kyc', kycRoutes);
apiRouter.use('/admin', ipAllowlist, adminRoutes);
apiRouter.use('/prices', pricesRoutes);
apiRouter.use('/channels', geoRestriction, channelsRoutes);
apiRouter.use('/contracts', contractsRoutes);
apiRouter.use('/ledger', ledgerRoutes);
apiRouter.use('/contacts', contactsRoutes);
apiRouter.use('/webhooks', webhookRoutes);
apiRouter.use('/tools', toolsRoutes);
apiRouter.use('/assets', assetsRoutes);
apiRouter.use('/notifications', notificationRoutes);
app.use('/api/wallet', geoRestriction, walletRoutes);
app.use('/api/payments', geoRestriction, paymentRoutes);
app.use('/api/payment-requests', geoRestriction, paymentRequestRoutes);
app.use('/api/scheduled-payments', geoRestriction, scheduledPaymentRoutes);
app.use('/api/savings', geoRestriction, savingsRoutes);
app.use('/api/anchor', geoRestriction, anchorRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/dex', geoRestriction, dexRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/escrow', geoRestriction, agentEscrowRoutes);
app.use('/api/referrals', referralRoutes);
// #1681: loyalty `redeem` moves value, so the whole router is geo-gated.
app.use('/api/loyalty', geoRestriction, loyaltyRoutes);
// #1681: dispute filing fees move value, so the whole router is geo-gated.
app.use('/api/disputes', geoRestriction, disputeRoutes);
app.use('/api/kyc', kycRoutes);
app.use('/api/admin', ipAllowlist, adminRoutes);
app.use('/api/prices', pricesRoutes);
app.use('/api/channels', geoRestriction, channelsRoutes);
app.use('/api/contracts', contractsRoutes);
app.use('/api/ledger', ledgerRoutes);
// #1681: canonical mount is geo-gated to match the /api/wallet/contacts alias.
app.use('/api/contacts', geoRestriction, contactsRoutes);
app.use('/api/webhooks', webhookRoutes);
app.use('/api/tools', toolsRoutes);
app.use('/api/assets', assetsRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/.well-known/stellar', sep10Routes);
app.use('/api/sep10', sep10Routes);
app.use('/api/sep31', geoRestriction, sep31Routes);
// BE-031: /api/dev is reserved exclusively for the env-gated developer router
// below. A "legacy alias" that also mounted toolsRoutes at /api/dev used to
// live here (removed) — its naming collision with this router was flagged as
// a production-exposure risk: a future refactor reordering these two
// app.use('/api/dev', ...) calls could accidentally make dev-only tooling
// reachable in production. devRoutes is defense-in-depth gated twice: once
// here (NODE_ENV !== 'production') and again inside routes/dev.js itself
// (NODE_ENV !== 'development'), so it is a 404 in any non-development env.
if (process.env.NODE_ENV !== 'production') {
  apiRouter.use('/dev', devRoutes);
}

// Documented default sunset for the unversioned /api alias (see
// docs/api-versioning.md). Overridable via API_V1_SUNSET.
const API_V1_SUNSET = process.env.API_V1_SUNSET || 'Wed, 31 Mar 2027 00:00:00 GMT';

app.use('/api/v1', apiRouter);
app.use('/api', deprecate({ sunset: API_V1_SUNSET, successor: '/api/v1' }), apiRouter);

// SEP endpoints keep their spec-required paths outside the versioned prefix.
app.use('/.well-known/stellar', sep10Routes);
app.use('/api/sep10', sep10Routes);
app.use('/api/sep31', geoRestriction, sep31Routes);
app.use('/', stellarTomlRoutes);

// Swagger API Documentation
const swaggerOptions = {
  definition: {
    openapi: '3.1.0',
    info: {
      title: 'AfriPay API',
      version: '1.0.0',
      description: 'Cross-Border Payment App API on Stellar Network. Authenticated with JWT Bearer tokens.',
      contact: {
        name: 'AfriPay API Support',
        email: 'support@afripay.app'
      }
    },
    servers: [
      {
        url: `${process.env.NODE_ENV === 'production' ? 'https' : 'http'}://${process.env.HOST || 'localhost:5000'}/api/v1`,
        description: 'Versioned API (v1) — primary server'
      },
      {
        url: `${process.env.NODE_ENV === 'production' ? 'https' : 'http'}://${process.env.HOST || 'localhost:5000'}/api`,
        description: 'Deprecated unversioned alias — see docs/api-versioning.md'
      }
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT'
        }
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'string'
            },
            errors: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  msg: { type: 'string' },
                  param: { type: 'string' }
                }
              }
            }
          }
        },
        // Derived directly from the express-validator field spec in
        // validators/paymentSendValidators.js so the docs cannot drift from
        // what the runtime validators actually accept.
        PaymentSendRequest: paymentSendValidators.openApiSchema,
        // Same single-source pattern as PaymentSendRequest (BE-223).
        PaymentRequestCreateRequest: paymentRequestValidators.openApiSchema
      }
    }
  },
  apis: [path.join(__dirname, 'routes/*.js'), path.join(__dirname, 'app.js')]
};

const specs = swaggerJsdoc(swaggerOptions);

// Exposed so tests can validate the generated spec and check route coverage
// without booting the HTTP server.
app.locals.swaggerSpec = specs;
app.locals.swaggerOptions = swaggerOptions;

app.use('/api/docs', (req, res, next) => {
  res.removeHeader('Content-Security-Policy');
  next();
});
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(specs));

/**
 * @openapi
 * /health:
 *   get:
 *     summary: Public liveness probe
 *     description: Returns the overall status and pool utilization. Use /health/deep for full diagnostics.
 *     description: Returns the overall status and pool utilization. Use /api/admin/health for full diagnostics.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Service is healthy
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   enum: [ok, degraded]
 *                 pool:
 *                   type: object
 *                   properties:
 *                     total: { type: integer }
 *                     idle: { type: integer }
 *                     waiting: { type: integer }
 *       503:
 *         description: Service is degraded
 */
app.get('/health', async (req, res) => {
  try {
    const health = await runHealthChecks();
    res.status(health.status === 'ok' ? 200 : 503).json({
      status: health.status,
      pool: health.pool,
    });
  } catch {
    res.status(503).json({ status: 'degraded' });
  }
});

/**
 * @openapi
 * /health/live:
 *   get:
 *     summary: Liveness probe
 *     description: >
 *       Process/event-loop only. Never calls the database, Redis, Horizon or
 *       any other external service, so it stays 200 during dependency outages.
 *       Excluded from auth and rate limiting.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Process is alive
 */
app.get('/health/live', (req, res) => {
  res.status(200).json(runLivenessCheck());
});

/**
 * @openapi
 * /health/ready:
 *   get:
 *     summary: Readiness probe
 *     description: >
 *       Checks the database, migrations, Redis and Horizon/RPC. Returns
 *       status ok/degraded/down. 503 when the database is down, 200 with
 *       degraded when only Redis (or Horizon) is down. Excluded from auth and
 *       rate limiting.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Ready (ok or degraded)
 *       503:
 *         description: Database is down
 */
app.get('/health/ready', async (req, res) => {
  try {
    const health = await runReadinessChecks();
    res.status(health.status === 'down' ? 503 : 200).json(health);
  } catch {
    res.status(503).json({ status: 'down' });
  }
});

const deepHealthLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { error: 'Too many health check requests.' },
});

app.get('/health/deep', deepHealthLimiter, async (req, res) => {
  try {
    const health = await runDeepHealthChecks();
    // BE-222: per-job details only for operators holding the metrics token
    const token = process.env.METRICS_TOKEN;
    if (!token || req.headers.authorization !== `Bearer ${token}`) {
      if (health.components?.jobs) delete health.components.jobs.details;
    }
/**
 * @openapi
 * /health/deep:
 *   get:
 *     summary: Deep readiness check
 *     description: >
 *       Checks the database, Redis, every configured Horizon endpoint, the
 *       ledger listener and the rate limiter. `components.horizon` lists the
 *       primary and fallback endpoints and which one is active (BE-199).
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Healthy or degraded
 *       503:
 *         description: A critical dependency (database or Redis) is unhealthy
 */
app.get('/health/deep', deepHealthLimiter, async (req, res) => {
  try {
    const health = await runDeepHealthChecks();
    const httpStatus = health.status === 'unhealthy' ? 503 : 200;
    res.status(httpStatus).json(health);
  } catch {
    res.status(503).json({ status: 'unhealthy' });
  }
});

/**
 * @openapi
 * /api/health/ledger-listener:
 *   get:
 *     summary: Ledger listener status
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Ledger listener health snapshot
 */
const ledgerListenerHandler = (req, res) => {
  res.json(getLedgerHealth());
};
app.get('/api/v1/health/ledger-listener', ledgerListenerHandler);
app.get('/api/health/ledger-listener', deprecate({ sunset: API_V1_SUNSET, successor: '/api/v1/health/ledger-listener' }), ledgerListenerHandler);

app.get('/metrics', async (req, res) => {
  const token = process.env.METRICS_TOKEN;
  if (token) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${token}`) {
/**
 * @openapi
 * /metrics:
 *   get:
 *     summary: Prometheus metrics
 *     description: "Requires an `Authorization: Bearer <METRICS_TOKEN>` header when METRICS_TOKEN is set (always in production)."
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Prometheus text exposition format
 *       401:
 *         description: Missing or invalid metrics token
 */
app.get('/metrics', async (req, res) => {
  // BE-174: METRICS_TOKEN is required in production (enforced by validateEnv),
  // so /metrics is never public there.
  const token = process.env.METRICS_TOKEN;
  if (token || process.env.NODE_ENV === 'production') {
    const auth = req.headers.authorization || '';
    if (!token || auth !== `Bearer ${token}`) {
      return res.status(401).end();
    }
  }
  res.set('Content-Type', registry.contentType);
  res.end(await registry.metrics());
});

app.use((err, req, res, next) => {
  // BE-220: translate Soroban contract failures into stable API codes
  if (err.contractError || (!err.code && isSorobanError(err))) {
    const apiErr = err.contractError ? err : toApiError(err);
    req.logger.warn('Soroban contract call failed', {
      requestId: req.id,
      code: apiErr.code,
      diagnostic: apiErr.rawDiagnostic,
    });
    return res.status(apiErr.status).json(errorHandler.errorBody({
      code: apiErr.code,
      message: apiErr.message,
      requestId: req.requestId || req.id,
    }));
  }
  return errorHandler(err, req, res, next);
});
// Sentry v8: register the Express error handler after all routes so thrown
// route errors are reported. No-op when Sentry was not initialized (no DSN).
Sentry.setupExpressErrorHandler(app);

app.use(errorHandler);

app.swaggerSpec = specs;
app.use(errorHandler);

module.exports = app;
