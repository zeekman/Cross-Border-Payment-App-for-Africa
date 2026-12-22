'use strict';

/**
 * Opt-in OpenTelemetry distributed tracing (#1651).
 *
 * Tracing is OFF by default. When OTEL_ENABLED !== 'true' this module exposes
 * no-op helpers so callers can instrument freely with negligible overhead and
 * without requiring the OpenTelemetry packages to be installed.
 *
 * When enabled, the SDK is loaded lazily and configured to export OTLP/HTTP to
 * OTEL_EXPORTER_OTLP_ENDPOINT (default http://localhost:4318). A span processor
 * strips PII/secrets (authorization, cookie, secret, password, pin and full
 * Stellar secret seeds) from every span attribute before export.
 */

const ENABLED = process.env.OTEL_ENABLED === 'true';

const SENSITIVE_KEY_RE = /(authorization|cookie|secret|password|pin)/i;
const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/g;
const REDACTED = '[REDACTED]';

function scrubValue(value) {
  if (typeof value === 'string') {
    return value.replace(STELLAR_SECRET_RE, REDACTED);
  }
  return value;
}

/**
 * Remove sensitive attributes from a span's attribute map in place.
 * Exported for unit testing and for the span processor below.
 */
function scrubAttributes(attributes) {
  if (!attributes || typeof attributes !== 'object') return attributes;
  for (const key of Object.keys(attributes)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      delete attributes[key];
    } else {
      attributes[key] = scrubValue(attributes[key]);
    }
  }
  return attributes;
}

let api = null;
let sdk = null;

if (ENABLED) {
  try {
    api = require('@opentelemetry/api');
    const { NodeSDK } = require('@opentelemetry/sdk-node');
    const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
    const { BatchSpanProcessor } = require('@opentelemetry/sdk-trace-base');
    const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');

    const exporter = new OTLPTraceExporter({
      url: process.env.OTEL_EXPORTER_OTLP_ENDPOINT
        ? `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/, '')}/v1/traces`
        : undefined,
    });

    // Span processor that scrubs PII/secrets before spans are exported.
    class ScrubbingSpanProcessor {
      constructor(inner) {
        this._inner = inner;
      }
      onStart(span, parentContext) {
        if (this._inner.onStart) this._inner.onStart(span, parentContext);
      }
      onEnd(span) {
        scrubAttributes(span.attributes);
        if (this._inner.onEnd) this._inner.onEnd(span);
      }
      shutdown() {
        return this._inner.shutdown ? this._inner.shutdown() : Promise.resolve();
      }
      forceFlush() {
        return this._inner.forceFlush ? this._inner.forceFlush() : Promise.resolve();
      }
    }

    sdk = new NodeSDK({
      serviceName: process.env.OTEL_SERVICE_NAME || 'afripay-backend',
      spanProcessor: new ScrubbingSpanProcessor(new BatchSpanProcessor(exporter)),
      instrumentations: [
        getNodeAutoInstrumentations({
          '@opentelemetry/instrumentation-fs': { enabled: false },
        }),
      ],
    });
    sdk.start();
  } catch (err) {
    // Never let tracing misconfiguration take down the API.
    // eslint-disable-next-line no-console
    console.warn('OpenTelemetry tracing disabled (init failed):', err.message);
    api = null;
    sdk = null;
  }
}

const noopSpan = {
  setAttribute() {},
  setAttributes() {},
  addEvent() {},
  recordException() {},
  setStatus() {},
  end() {},
  updateName() {},
};

/**
 * Run `fn` inside a span named `name`. When tracing is disabled this simply
 * invokes `fn` with no span. Supports sync and async functions.
 */
function withSpan(name, fn, attributes = {}) {
  if (!api) return fn(noopSpan);
  const tracer = api.trace.getTracer('afripay');
  return tracer.startActiveSpan(name, { attributes }, (span) => {
    try {
      const result = fn(span);
      if (result && typeof result.then === 'function') {
        return result
          .then((value) => {
            span.end();
            return value;
          })
          .catch((err) => {
            span.recordException(err);
            span.setStatus({ code: api.SpanStatusCode.ERROR, message: err.message });
            span.end();
            throw err;
          });
      }
      span.end();
      return result;
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: api.SpanStatusCode.ERROR, message: err.message });
      span.end();
      throw err;
    }
  });
}

/**
 * Return the active trace id (32 hex chars) or undefined when tracing is off.
 */
function getTraceId() {
  if (!api) return undefined;
  const span = api.trace.getActiveSpan();
  return span ? span.spanContext().traceId : undefined;
}

/**
 * Express middleware: adds trace_id to the request logger and response header.
 * No-op when tracing is disabled.
 */
function tracingMiddleware(req, res, next) {
  if (!api) return next();
  const traceId = getTraceId();
  if (traceId) {
    req.traceId = traceId;
    res.setHeader('x-trace-id', traceId);
    if (req.logger && typeof req.logger.child === 'function') {
      req.logger = req.logger.child({ traceId });
    }
  }
  next();
}

async function shutdown() {
  if (sdk) {
    try {
      await sdk.shutdown();
    } catch (_) {
      // ignore shutdown errors
    }
  }
}

module.exports = {
  ENABLED,
  withSpan,
  getTraceId,
  tracingMiddleware,
  scrubAttributes,
  shutdown,
};
