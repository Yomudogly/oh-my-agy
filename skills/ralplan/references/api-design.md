# Contract-First API and Public Interface Design Playbook

Use this playbook during `$ralplan` planning and `$code-review` contract checks whenever a task introduces or modifies HTTP/REST endpoints, RPC contracts, webhooks, SDK surfaces, or public TypeScript/module interfaces.

## Contents

- [REST Resource Naming and HTTP Semantics](#rest-resource-naming-and-http-semantics)
- [Pagination, Filtering, and Sorting](#pagination-filtering-and-sorting)
- [`PATCH` Semantics and Partial Updates](#patch-semantics-and-partial-updates)
- [Consistent Error-Envelope Taxonomy](#consistent-error-envelope-taxonomy)
- [Boundary Validation and Schema Discipline](#boundary-validation-and-schema-discipline)
- [TypeScript Interface Contracts](#typescript-interface-contracts)
  - [Discriminated Unions](#discriminated-unions)
  - [Branded IDs](#branded-ids)
  - [Input and Output DTO Separation](#input-and-output-dto-separation)
- [Additive Evolution and Versioning](#additive-evolution-and-versioning)

## REST Resource Naming and HTTP Semantics

- **Plural Nouns, Not Verbs**: Model collections as plural kebab-case nouns (`/v1/orders`, `/v1/orders/{orderId}/line-items`). Reserve action sub-resources (`POST /v1/orders/{orderId}/cancel`) only for non-CRUD state transitions where idempotency and domain intent matter.
- **Predictable Method Mapping**:
  - `GET`: safe, idempotent read; never mutates server state.
  - `POST`: create resource (`201 Created` + `Location` header) or trigger non-idempotent command (accept `Idempotency-Key` header for retries on money/side-effect paths).
  - `PUT`: full replacement of a known resource URI (`200 OK` or `204 No Content`).
  - `PATCH`: partial update with explicit null/omission semantics.
  - `DELETE`: idempotent removal (`204 No Content` or `200 OK` with tombstone state).
- **Status Code Precision**: Never wrap `4xx`/`5xx` failures inside `200 OK`. Distinguish `400 Bad Request` (malformed syntax), `401 Unauthorized` (missing/invalid credentials), `403 Forbidden` (authenticated but unauthorized), `404 Not Found` (or hidden unauthorized resource), `409 Conflict` (optimistic-lock or uniqueness clash), `422 Unprocessable Entity` (semantic validation error), and `429 Too Many Requests` (`Retry-After` header).

## Pagination, Filtering, and Sorting

- **Cursor vs. Offset Pagination**:
  - Default to **opaque cursor pagination** (`cursor`, `limit`, `next_cursor`, `has_more`) for mutable or large collections so concurrent inserts/deletes never skip or duplicate rows and database queries stay `O(limit)` instead of `O(offset + limit)`.
  - Allow **offset pagination** (`page` / `offset`, `limit`, `total`) only for small, bounded admin tables where arbitrary page jumping is explicitly required.
  - Always enforce a server-side `max_limit` ceiling (and test `limit - 1`, `limit`, and `limit + 1` boundaries).
- **Filtering and Sorting**:
  - Whitelist sortable fields and directions (`sort=created_at:desc,id:desc`) with a deterministic tie-breaker (`id`) so pagination order never drifts across ties.
  - Reject unknown filter/sort keys with `400`/`422` rather than silently ignoring typos, unless the API explicitly documents lenient query parameters.

## `PATCH` Semantics and Partial Updates

Define partial-update semantics explicitly in the contract before implementation:
- **Omitted field**: Leave the existing value unchanged (`undefined` in TypeScript).
- **Explicit `null`**: Clear a nullable field (reject `null` with `422` on non-nullable fields).
- **RFC 7396 Merge Patch vs. RFC 6902 JSON Patch**: Use JSON Merge Patch (`application/merge-patch+json`) for flat/shallow DTO updates and JSON Patch (`application/json-patch+json`) only when array element inserts/moves or conditional `test` ops are required.
- **Concurrency Control**: For multi-writer resources, support `ETag` / `If-Match` or a `version` field returning `409 Conflict` or `412 Precondition Failed` on stale writes.

## Consistent Error-Envelope Taxonomy

Every non-`2xx` response across an API surface should share one stable machine-readable envelope (such as RFC 9457 Problem Details or an explicit team standard):

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Human-readable summary safe to display to callers.",
    "request_id": "req_01J...",
    "details": [
      { "field": "items[0].quantity", "reason": "must_be_positive" }
    ]
  }
}
```

- **Stable `code` strings**: Clients branch on `error.code`, never on prose `message` substrings.
- **No Internal Leakage**: Never return raw stack traces, SQL errors, internal file paths, or secret fragments in `4xx`/`5xx` payloads; log full diagnostics server-side correlated by `request_id`.
- **Error-Handler Isolation**: Domain/validation exceptions must map to structured `4xx` responses rather than falling through to a catch-all `500 Internal Server Error` handler.

## Boundary Validation and Schema Discipline

- Validate and parse all untrusted input (path params, query strings, headers, JSON bodies, webhook payloads) at the entry boundary using a single source-of-truth schema (Zod, JSON Schema, OpenAPI, Protobuf) before calling domain logic.
- Strip or reject unexpected fields (`strict` object mode) on write payloads to prevent mass-assignment vulnerabilities (e.g., callers injecting `role`, `isAdmin`, or `tenantId`).
- Normalize boundary types once (trimmed strings, canonical timestamps in RFC 3339 UTC, explicit integer bounds) so inner domain functions accept clean typed values.

## TypeScript Interface Contracts

### Discriminated Unions

Model mutually exclusive states and result envelopes with an explicit literal discriminant (`kind`, `status`, or `type`) rather than bags of optional booleans:

```ts
export type PaymentResult =
  | { status: 'settled'; transactionId: TransactionId; settledAt: string }
  | { status: 'pending'; retryAfterSeconds: number }
  | { status: 'failed'; code: 'INSUFFICIENT_FUNDS' | 'CARD_DECLINED'; retryable: boolean };
```

Always pair discriminated unions with an exhaustive `switch` (`const _exhaustive: never = value`) so adding a new variant becomes a compile-time error at every unhandled consumer.

### Branded IDs

Prevent cross-entity ID mix-ups (`userId` passed where `organizationId` is expected) using nominal/branded types with validated constructors at the boundary:

```ts
export type Brand<T, B extends string> = T & { readonly __brand: B };
export type UserId = Brand<string, 'UserId'>;
export type OrderId = Brand<string, 'OrderId'>;
```

### Input and Output DTO Separation

Never reuse the exact same interface for persistence models, create/update inputs, and API responses:
- **Input DTO (`CreateOrderInput` / `UpdateOrderInput`)**: Contains only caller-writable fields; excludes server-generated `id`, `createdAt`, `updatedAt`, and derived totals.
- **Output DTO (`OrderResponse`)**: Explicit public projection; never serializes internal DB columns (`passwordHash`, `deletedAt`, internal flags) by spreading ORM entities.
- **Domain Model**: Holds invariant-checked internal types decoupled from wire-format backward-compatibility shims.

## Additive Evolution and Versioning

- **Prefer Additive Changes**: Add optional response fields, new enum values (with client fallback handling), or new optional request parameters with safe defaults before cutting a breaking version.
- **Breaking Changes Require Versioning or Expand-Migrate-Contract**: Removing fields, narrowing types, changing field semantics, or tightening required request fields requires either a new major path/header version (`/v2/...`) or a phased Expand-Migrate-Contract rollout with documented deprecation headers (`Deprecation`, `Sunset`) and migration timelines.
- **Contract Tests**: Lock every public endpoint and exported interface with schema/contract tests covering happy path, `4xx` validation envelopes, pagination boundaries, and backward-compatible serialization.
