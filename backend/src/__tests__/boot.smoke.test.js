/**
 * Boot smoke test: loads the full Express app and every module under src/.
 *
 * Unit tests usually import one controller or service at a time, so a module
 * that fails to load (syntax error, missing export, `undefined` middleware
 * passed to router.get) can ship unnoticed. This test:
 *   1. loads src/app.js with external network clients mocked,
 *   2. checks every expected API mount point is registered on the app,
 *   3. requires every .js file under src/ (except index.js, which starts the server),
 *   4. calls /health and /api/docs/ to confirm the app answers requests.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_secret';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
process.env.STELLAR_NETWORK = process.env.STELLAR_NETWORK || 'testnet';
process.env.STELLAR_HORIZON_URL = process.env.STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '12345678901234567890123456789012';

// Database: automocked, as in tests/appBoot.test.js.
jest.mock('../db');

// Horizon and Soroban RPC: no network clients are created during boot.
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk');
  const stubServer = jest.fn(() => ({}));
  return {
    ...actual,
    Horizon: { ...actual.Horizon, Server: stubServer },
    SorobanRpc: { ...actual.SorobanRpc, Server: stubServer },
    rpc: { ...actual.rpc, Server: stubServer },
  };
});

// Redis: no connection is opened.
jest.mock('ioredis', () => {
  class MockRedis {
    constructor() {
      this.status = 'ready';
      this.on = jest.fn(() => this);
      this.connect = jest.fn(async () => {});
      this.quit = jest.fn(async () => 'OK');
      this.disconnect = jest.fn();
      this.ping = jest.fn(async () => 'PONG');
    }
  }
  MockRedis.default = MockRedis;
  MockRedis.Redis = MockRedis;
  return MockRedis;
});

// BullMQ queues and workers would otherwise connect to Redis when modules load.
jest.mock('bullmq', () => {
  const stubClass = () =>
    jest.fn().mockImplementation(() => ({
      on: jest.fn(),
      add: jest.fn(async () => ({ id: 'stub' })),
      close: jest.fn(async () => {}),
      run: jest.fn(async () => {}),
    }));
  return {
    Queue: stubClass(),
    Worker: stubClass(),
    QueueEvents: stubClass(),
    FlowProducer: stubClass(),
  };
});

// SMTP: no mail is sent and no transport is verified.
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({
    sendMail: jest.fn(async () => ({ messageId: 'stub' })),
    verify: jest.fn(async () => true),
  })),
}));

const SRC_DIR = path.join(__dirname, '..');
const SKIPPED_DIRS = new Set(['__tests__', '__mocks__']);
// index.js starts the HTTP server and scheduler, so it is not a plain module to load here.
const SKIPPED_FILES = new Set([path.join(SRC_DIR, 'index.js')]);

// Every app.use() mount point in src/app.js.
const EXPECTED_MOUNTS = [
  '/api/auth',
  '/api/wallet',
  '/api/wallet/contacts',
  '/api/payments',
  '/api/payment-requests',
  '/api/scheduled-payments',
  '/api/savings',
  '/api/anchor',
  '/api/analytics',
  '/api/dex',
  '/api/support',
  '/api/escrow',
  '/api/referrals',
  '/api/loyalty',
  '/api/disputes',
  '/api/kyc',
  '/api/admin',
  '/api/prices',
  '/api/channels',
  '/api/contracts',
  '/api/ledger',
  '/api/contacts',
  '/api/webhooks',
  '/api/tools',
  '/api/assets',
  '/api/notifications',
  '/api/sep10',
  '/api/sep31',
  '/api/dev',
  '/.well-known/stellar',
  '/api/docs',
];

function listSourceModules(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ? [] : listSourceModules(fullPath);
    }
    if (!entry.isFile() || !entry.name.endsWith('.js') || SKIPPED_FILES.has(fullPath)) {
      return [];
    }
    return [fullPath];
  });
}

const sourceModules = listSourceModules(SRC_DIR);

let app;

beforeAll(() => {
  app = require('../app');
});

describe('backend boot smoke test', () => {
  test('src/app.js loads and exports an Express app', () => {
    expect(typeof app).toBe('function');
    expect(typeof app.use).toBe('function');
  });

  test('finds source modules to check', () => {
    expect(sourceModules.length).toBeGreaterThan(0);
  });

  test.each(EXPECTED_MOUNTS)('mount point %s is registered in app.js', (mountPoint) => {
    const stack = app._router.stack;
    const mounted = stack.some((layer) => layer.regexp && layer.regexp.test(mountPoint));
    expect(mounted).toBe(true);
  });

  test.each(sourceModules.map((file) => [path.relative(SRC_DIR, file), file]))(
    'require(%s) does not throw',
    (_relativePath, file) => {
      expect(() => require(file)).not.toThrow();
    }
  );

  test('GET /health answers with a JSON status', async () => {
    const res = await request(app).get('/health');
    // 503 means "degraded" (the database is mocked here); the route still answered.
    expect([200, 503]).toContain(res.status);
    expect(res.body).toHaveProperty('status');
  });

  test('GET /api/docs/ serves the API docs', async () => {
    const res = await request(app).get('/api/docs/');
    expect([200, 301]).toContain(res.status);
  });
});
