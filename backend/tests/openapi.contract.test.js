/**
 * OpenAPI contract: every mounted Express route is documented, and every
 * documented operation maps to a mounted route (BE-233).
 *
 * Routes are read from app._router.stack (recursing into mounted routers),
 * documentation from the spec built in src/utils/openApiSpec.js. Keys are
 * "METHOD /path" with every param written as {param}.
 *
 * Known gaps go in the allow-lists below. Each entry must name its tracking
 * issue, and the stale-entry tests fail once an entry no longer applies, so
 * the lists can only shrink.
 */
const app = require('../src/app');
const specs = require('../src/utils/openApiSpec');

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

// Mounted routes that intentionally have no OpenAPI doc.
// Format: 'METHOD /api/...': 'tracking issue'
const UNDOCUMENTED_ROUTES = new Map([]);

// Documented operations with no mounted route.
// Format: 'METHOD /api/...': 'tracking issue'
const DOCUMENTED_WITHOUT_ROUTE = new Map([]);

function normalizePath(p) {
  return p.replace(/:([A-Za-z_]\w*)/g, '{$1}').replace(/\/+$/, '') || '/';
}

// Express 4 stores a mount path as a regex, e.g. app.use('/api/wallet', r)
// becomes /^\/api\/wallet\/?(?=\/|$)/i. Recover the literal prefix.
function mountPrefix(layer) {
  if (layer.regexp.fast_slash) return '';
  return layer.regexp.source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\\(.)/g, '$1');
}

function collectRoutes(stack, prefix = '', out = new Set()) {
  for (const layer of stack) {
    if (layer.route) {
      if (typeof layer.route.path !== 'string') continue;
      for (const method of Object.keys(layer.route.methods)) {
        if (!METHODS.includes(method)) continue;
        out.add(`${method.toUpperCase()} ${normalizePath(prefix + layer.route.path)}`);
      }
    } else if (layer.name === 'router' && layer.handle && layer.handle.stack) {
      collectRoutes(layer.handle.stack, prefix + mountPrefix(layer), out);
    }
  }
  return out;
}

function collectDocumented(spec) {
  const out = new Set();
  for (const [p, item] of Object.entries(spec.paths || {})) {
    for (const method of METHODS) {
      if (item[method]) out.add(`${method.toUpperCase()} ${normalizePath(p)}`);
    }
  }
  return out;
}

const routes = collectRoutes(app._router.stack);
const documented = collectDocumented(specs);

describe('OpenAPI contract', () => {
  test('every mounted route is documented', () => {
    const undocumented = [...routes]
      .filter((key) => !documented.has(key) && !UNDOCUMENTED_ROUTES.has(key))
      .sort();
    expect(undocumented).toEqual([]);
  });

  test('every documented operation has a mounted route', () => {
    const phantom = [...documented]
      .filter((key) => !routes.has(key) && !DOCUMENTED_WITHOUT_ROUTE.has(key))
      .sort();
    expect(phantom).toEqual([]);
  });

  test('UNDOCUMENTED_ROUTES entries still refer to undocumented mounted routes', () => {
    const stale = [...UNDOCUMENTED_ROUTES.keys()]
      .filter((key) => documented.has(key) || !routes.has(key))
      .sort();
    expect(stale).toEqual([]);
  });

  test('DOCUMENTED_WITHOUT_ROUTE entries still refer to documented operations with no route', () => {
    const stale = [...DOCUMENTED_WITHOUT_ROUTE.keys()]
      .filter((key) => routes.has(key) || !documented.has(key))
      .sort();
    expect(stale).toEqual([]);
  });
});
