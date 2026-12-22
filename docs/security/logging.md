# Logging Policy (PII-safe logging)

Logs are shipped to third-party aggregators with broad internal access and long retention. Treat every log line as if it will be read by someone who should not see user data.

## What is redacted automatically

The backend logger (`backend/src/utils/logger.js`) runs a redaction format on every log entry, before any transport writes it.

**Sensitive keys** (value replaced with `[REDACTED]`, matched case-insensitively, ignoring `_` and `-`):

`password`, `pin`, `otp`, `token`, `secret`, `authorization`, `cookie`, `secret_key`, `encrypted_secret_key`

**Patterns** (masked inside any string, including messages and nested metadata):

| Data | Input | Logged as |
| --- | --- | --- |
| Email | `john@doe.com` | `j***@d***.com` |
| Phone (E.164) | `+2348012345678` | `+234*******678` |
| URL credentials | `https://user:pass@host/hook` | `https://[REDACTED]@host/hook` |
| URL token params | `?token=abc&x=1` | `?token=[REDACTED]&x=1` (see `backend/src/utils/redactUrl.js`) |

**Allow-listed keys** (logged raw, for debugging): `requestId`, `userId`, `txHash`.

Errors passed as metadata are logged as `name`, `code`, and masked `message` / `stack`.

## Rules for developers

1. **Never log OTPs, passwords, PINs, reset/verification links, API keys, or secret keys.** Automatic redaction is a safety net, not a licence. Do not put them in messages either: the message string is masked for emails and phones, but not for arbitrary codes.
2. **Log identifiers, not contact details.** Use `userId`, not email or phone. Use `maskPhone` / `maskDigits` (see `backend/src/services/sms.js`) if a code path must mention a phone number or a code.
3. **Do not log request or response bodies** on error paths. Log the status, the error code, and the request id.
4. **Do not interpolate untrusted or personal values into message templates.** Pass them as metadata so the redaction format can see them, for example `logger.info('SMS sent', { to: maskPhone(to) })` instead of `` logger.info(`SMS to ${to}`) ``.
5. **Keep the allow-list short.** Adding a key to `RAW_KEYS` in `logger.js` requires a review, and the key must never carry a secret.
6. **Wallet public keys** are not personal data by themselves, but do not log them next to a user's email, phone, or name.

## Limits

- Redaction works on the log entry only. It does not clean up data that a caller has already written somewhere else.
- Phone masking only matches numbers written in E.164 form (leading `+`). Callers must normalise numbers before logging, or mask them with `maskPhone`.
- Pattern masking is a best effort. A structured field with a sensitive name is the reliable path.

## Changing the policy

- Changes to `SENSITIVE_KEYS`, `RAW_KEYS`, or the patterns in `backend/src/utils/logger.js` need a security reviewer.
- New sensitive field names go into `SENSITIVE_KEYS`. Do not rely on call-site changes alone.

## Related

- `backend/src/utils/logger.js`: redaction format and transports
- `backend/src/utils/redactUrl.js`: URL redaction
- `backend/src/services/sms.js`: `maskPhone`, `maskDigits`
- [Security documentation index](./README.md)
