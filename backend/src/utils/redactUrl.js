const SENSITIVE_PARAMS = /([?&](?:token|reset_token|verification_token|code)=)[^&#]*/gi;
// Credentials embedded in a URL, e.g. https://user:pass@host/hook -> https://[REDACTED]@host/hook
const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^/?#\s@]+@/gi;

/** Redact URL credentials and sensitive query-string values (e.g. ?token=...) before logging a URL. */
function redactUrl(url) {
  return typeof url === 'string'
    ? url.replace(URL_USERINFO, '$1[REDACTED]@').replace(SENSITIVE_PARAMS, '$1[REDACTED]')
    : url;
}

module.exports = { redactUrl };
