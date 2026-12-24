const SECRET_PATTERNS = [
  /S[A-Z2-7]{55}/g,
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
  /\+?\d[\d\s().-]{7,}\d/g,
  /Bearer\s+[^\s,;]+|(?:token|access_token|refresh_token)=?[^\s&,;]+/gi,
];

export function scrubSentryText(value) {
  return typeof value === 'string'
    ? SECRET_PATTERNS.reduce((text, pattern) => text.replace(pattern, '[Filtered]'), value)
    : value;
}

export default function scrubSentryEvent(event) {
  if (event.message) event.message = scrubSentryText(event.message);
  event.exception?.values?.forEach((exception) => {
    exception.value = scrubSentryText(exception.value);
  });
  event.breadcrumbs?.forEach((crumb) => {
    if (crumb.message) crumb.message = scrubSentryText(crumb.message);
    if (crumb.data) Object.keys(crumb.data).forEach((key) => { crumb.data[key] = scrubSentryText(crumb.data[key]); });
  });
  if (event.request?.url) event.request.url = scrubSentryText(event.request.url);
  if (event.request?.data && typeof event.request.data === 'string') event.request.data = scrubSentryText(event.request.data);
  return event;
}
