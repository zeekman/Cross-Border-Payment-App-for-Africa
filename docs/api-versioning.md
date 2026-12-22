# API Versioning and Deprecation Policy

This document describes how the platform versions its HTTP API, what constitutes a breaking change, and how endpoints are deprecated and eventually removed.

## Versioning scheme

All platform API routes are mounted under a version segment:

```
/api/v1/...
```

The version segment is part of the URL path. The major version (`v1`) is incremented only for breaking changes (see below). Non-breaking, backwards-compatible additions (new endpoints, new optional request fields, new response fields) are shipped within the current major version and do not require a new version segment.

### Legacy `/api/...` alias

For backwards compatibility with existing external consumers (merchant webhooks, the business API used by `BusinessSettings.jsx`, and other integrations), every `/api/v1/...` route is also reachable at the unversioned path `/api/...`.

Requests to the unversioned alias are served normally, but the response includes deprecation headers:

```
Deprecation: true
Sunset: <HTTP-date>
Link: </api/v1/...>; rel="successor-version"
```

The alias is a **transitional window**, not a permanent feature. It will be removed after the documented sunset period (see *Sunset process* below). New integrations must target `/api/v1/...` directly.

## What counts as a breaking change

A change is **breaking** if it can cause an existing, correctly-written client to fail or behave incorrectly without any change on the client's side. Breaking changes require a new major version (`/api/v2/...`). Examples:

- Removing or renaming an endpoint, request field, response field, or query parameter.
- Changing the type, format, or semantics of an existing field (e.g. changing a timestamp from seconds to milliseconds, or a string to an object).
- Changing the shape of error responses or the meaning of status codes.
- Changing pagination semantics (cursor format, page size limits, ordering guarantees) in a way that breaks existing clients.
- Making a previously optional request field required.
- Tightening validation so that previously accepted requests are now rejected.
- Changing authentication or authorization requirements for an existing endpoint.
- Changing rate limits in a way that breaks existing clients.

The following are **not** breaking and may ship within the current major version:

- Adding a new endpoint.
- Adding a new optional request field or query parameter.
- Adding a new field to a response object (clients must tolerate unknown fields).
- Adding a new error code or a new value to an existing enum, provided clients are documented to handle unknown values gracefully.
- Performance improvements, bug fixes that bring behaviour in line with documented behaviour, and internal refactors.

## Deprecation

Individual endpoints, fields, or parameters may be deprecated before removal. Deprecation is signalled with a shared middleware, `deprecate({ sunset, successor })`, which attaches standard headers to every response from the affected route:

```
Deprecation: true
Sunset: <HTTP-date>
Link: <successor-url>; rel="successor-version"
```

- `Deprecation` — always `true` for a deprecated route.
- `Sunset` — the date (RFC 7231 HTTP-date) after which the route may be removed.
- `Link` — the successor endpoint or version, when one exists.

This generalises the one-off deprecation headers previously applied to `/api/wallet/contacts`.

## Minimum notice period

Deprecated routes remain functional for a **minimum of 90 days** between the announcement of deprecation and the `Sunset` date. For changes affecting the unversioned `/api/...` alias, the minimum notice period is **180 days** from the date the alias is marked deprecated.

The `Sunset` date must be at least the minimum notice period in the future at the time the deprecation is announced. Shorter windows require explicit sign-off and must be documented in the changelog with justification.

## How sunsets are announced

A sunset is announced through all of the following channels:

1. **Response headers** — every response from the deprecated route carries `Deprecation`, `Sunset`, and (where applicable) `Link` headers, as described above.
2. **Changelog** — an entry in the project changelog records the deprecation, the affected routes, the successor, and the `Sunset` date.
3. **Documentation** — the affected endpoint is marked deprecated in the API reference and in this document's deprecation table.

Deprecations are announced at least the minimum notice period before the `Sunset` date. On or after the `Sunset` date, the route may be removed; removal is also recorded in the changelog.

## SEP endpoints are excluded

Stellar Ecosystem Proposal (SEP) endpoints are governed by their respective specifications and **must keep their spec-required paths**. They are not versioned under `/api/v1` and are not subject to the `/api` alias or the deprecation headers described here:

- `/.well-known/stellar.toml` (SEP-1)
- SEP-10 authentication endpoints (e.g. `GET /auth`, `POST /auth`)
- SEP-31 cross-border payment endpoints (e.g. `/transactions`, `/transactions/:id`)

Any change to these endpoints must remain compliant with the relevant SEP specification. Where a SEP itself evolves, the platform follows the SEP's own versioning and deprecation guidance rather than this policy.

## OpenAPI and client configuration

- The OpenAPI document lists `/api/v1` as the server base URL.
- The frontend API client (`api.js`) targets the `/api/v1` base URL.
- The unversioned `/api` alias exists only for backwards compatibility during the transition window and is not advertised as a supported base URL.