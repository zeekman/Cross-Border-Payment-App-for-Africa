const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const Sentry = require('@sentry/node');

const requestId = require('./middleware/requestId');
const { isSorobanError, toApiError } = require('./utils/sorobanErrors');
const metricsMiddleware = require('./middleware/metricsMiddleware');
const errorHandler = require('./middleware/errorHandler');
const { registry } = require('./utils/metrics');
const rateLimit = require('express-rate-limit');

const { getHealth: getLedgerHealth } = require('./services/ledgerListener');

const authRoutes = require('./routes/auth');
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

const logger = require('./utils/logger');
const { resolveTrustProxy } = require('./utils/trustProxy');
const { runHealthChecks, runDeepHealthChecks } = require('./services/health');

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
// Deprecated alias for /api/contacts (BE-188) — same router and middleware stack.
// It lives under /wallet, so it gets the same geo-restriction (BE-192).
const CONTACTS_SUNSET = 'Wed, 31 Mar 2027 00:00:00 GMT';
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
        PaymentSendRequest: paymentSendValidators.openApiSchema
      }
    }
  },
  apis: [path.join(__dirname, 'routes/*.js'), path.join(__dirname, 'app.js')]
  apis: ['./src/routes/*.js']
};

const specs = swaggerJsdoc(swaggerOptions);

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
    return res.status(apiErr.status).json({ error: apiErr.message, code: apiErr.code });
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
