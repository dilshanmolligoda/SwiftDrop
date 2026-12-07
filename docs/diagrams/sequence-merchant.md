# Sequence Diagram — Merchant

Covers: merchant registration (pending approval), issuing an **API key**, configuring a
webhook URL, **creating a delivery order through the merchant API**, the merchant
dashboard, and **webhook delivery with retry**.

← [Back to diagram index](README.md)

```mermaid
sequenceDiagram
    autonumber
    actor Merchant
    participant Store as Merchant E-commerce System
    participant API as Backend API
    participant DB as Database
    participant Worker as Webhook Worker

    opt Merchant registration
        Merchant->>API: Submit merchant registration
        API->>API: Validate registration details
        API->>DB: Save merchant with Pending approval status
        DB-->>API: Registration saved
        API-->>Merchant: Await administrator approval
        Note over Merchant,DB: Admin approval is shown in the dispatcher/admin diagram
    end

    opt Obtain API access after approval
        Merchant->>API: Request API key while authenticated
        API->>DB: Check merchant approval status
        DB-->>API: Approved merchant
        API->>API: Generate API key
        API->>DB: Store API key hash
        API-->>Merchant: Reveal API key once
        Merchant->>Store: Configure API key securely
    end

    opt Configure webhook endpoint
        Merchant->>API: Register webhook URL while authenticated
        API->>API: Validate merchant ownership and webhook URL
        API->>DB: Save webhook configuration
        API-->>Merchant: Webhook configured
    end

    rect rgba(59, 130, 246, 0.10)
        Note over Store,DB: Create delivery through the merchant API
        Store->>API: POST delivery order with API key
        API->>DB: Verify API key and merchant approval
        DB-->>API: Authentication and approval result

        alt Invalid key or unapproved merchant
            API-->>Store: Reject request with 401 or 403
        else Authorized merchant
            API->>API: Validate order details

            alt Invalid order data
                API-->>Store: Return validation errors
            else Valid order
                API->>DB: Read applicable pricing
                DB-->>API: Pricing rules
                API->>API: Calculate delivery fee
                API->>DB: Save merchant parcel and Created history
                DB-->>API: Parcel ID and tracking number
                API-->>Store: Return 201 Created and order details
                Store-->>Merchant: Display successful order
            end
        end
    end

    opt View merchant dashboard
        Merchant->>API: Request orders using application JWT
        API->>API: Verify merchant identity
        API->>DB: Read orders belonging to this merchant
        DB-->>API: Orders and delivery states
        API-->>Merchant: Display merchant dashboard
    end

    rect rgba(34, 197, 94, 0.10)
        Note over Worker: Consume merchant parcel status event from RabbitMQ
        Worker->>DB: Read webhook configuration
        DB-->>Worker: Endpoint and signing configuration
        Worker->>Store: POST signed status webhook with event ID

        alt Merchant endpoint accepts webhook
            Store-->>Worker: Return 2xx
            Worker->>DB: Record successful webhook delivery
        else Timeout or retryable error
            Store-->>Worker: Error response or no response
            Worker->>DB: Record failed attempt and next retry

            loop Until success or retry limit
                Worker->>Store: Retry webhook after backoff
                Store-->>Worker: Return delivery result
                Worker->>DB: Record attempt result
            end

            opt Retry limit reached without success
                Worker->>DB: Mark webhook delivery as exhausted
            end
        end
    end
```

**Blue block** = synchronous request/reply (merchant API).
**Green block** = asynchronous publish/subscribe (webhook worker).

## Merchant dashboard API

These endpoints require an authenticated, approved merchant session. Responses are
scoped to the current merchant; an order belonging to another merchant is returned
as not found.

| Method and path | Purpose |
|---|---|
| `GET /api/v1/merchant/dashboard` | Returns delivery metrics, the UTC reporting month, and the six most recently updated orders |
| `GET /api/v1/merchant/orders` | Lists this merchant's orders; accepts `search`, `status`, `page` (1-based), and `pageSize` (1–100, default 20) |
| `GET /api/v1/merchant/orders/{orderId}` | Returns one order by UUID |

`search` matches order reference, tracking number, recipient, or destination,
case-insensitively. `status` is one of `AWAITING_PICKUP`, `OUT_FOR_DELIVERY`,
`IN_TRANSIT`, `PICKED_UP`, `DELIVERY_FAILED`, or `DELIVERED`. The list response
contains `data`, `page`, `pageSize`, and `total`. Dashboard metrics count active
orders, orders delivered during the UTC calendar month, and failed delivery
attempts across the merchant's orders.

## API key management

Used by the merchant portal (Store connections page). They require an authenticated,
approved merchant session and only ever act on the current merchant's keys.

| Method and path | Purpose |
|---|---|
| `POST /api/v1/merchant/api-keys` | Creates a key from `{ "name" }`. The full key (`sd_…`) is in this response only, sent with `Cache-Control: no-store`. At most 5 active keys (`409` above that) |
| `GET /api/v1/merchant/api-keys` | Lists keys: name, prefix, created, last used, revoked. Never the key or its hash |
| `DELETE /api/v1/merchant/api-keys/{id}` | Revokes a key; requests using it get `401` straight away. Another merchant's key is `404` |

## Create delivery (portal)

The merchant portal's **Create delivery** page (`/merchant/create-delivery`) has four
steps: pickup info, recipient info, parcel info, then a fee quote from
`POST /api/v1/pricing/estimate`. Confirming calls:

| Method and path | Purpose |
|---|---|
| `POST /api/v1/merchant/deliveries` | Books the delivery for the signed-in, approved merchant. Same body as the merchant order API below, except `merchantOrderRef` is optional (SwiftDrop uses the next `WEB-1001`, `WEB-1002`, …) and an optional `requestId` (UUID) works like an `Idempotency-Key`. Stored with source `PORTAL`; invalid input is `400` like other portal forms |

## Merchant order API

Called by the merchant's own server with the `X-API-Key` header (no session or cookie).

| Method and path | Purpose |
|---|---|
| `GET /api/v1/merchant-api/me` | Checks a key; returns `businessName` and `apiKeyPrefix` |
| `POST /api/v1/merchant-api/orders` | Creates a delivery. Body: `merchantOrderRef`, `recipientName`, `recipientPhone`, `pickupAddress`, `dropoffAddress`, `weightKg` (0.1–100), `size` (`SMALL`/`MEDIUM`/`LARGE`), optional `notes`. Returns `201` with `orderId`, `trackingNumber`, `status`, `deliveryFeeLkr`, `estimatedDeliveryDays` |
| `GET /api/v1/merchant-api/orders/{merchantOrderRef or orderId}` | Returns the order's current status, read from the parcel. Accepts the merchant's own reference or SwiftDrop's `orderId` |

The order and its parcel are created in one transaction with a `parcel.created`
outbox event, so the merchant's webhook fires like any other status change. Errors:
`401` missing, unknown or revoked key; `403` merchant not approved or disabled; `422`
invalid body, or an `Idempotency-Key` reused with a different body; `409` the
`merchantOrderRef` already exists (the response includes its `trackingNumber`).
Repeating a request with the same `Idempotency-Key` and body returns the first
response with the header `Idempotent-Replayed: true`. Keys are remembered for 24 hours,
then deleted. Each API key may make 60 requests a minute; after that the API answers
`429` with a `Retry-After` header (`RateLimit-Limit`, `RateLimit-Remaining` and
`RateLimit-Reset` are sent on every response).

## Design notes

| Step | Decision | Why |
|---|---|---|
| API key | Shown **once**, only a hash is stored | A database leak doesn't expose usable keys |
| API key | Sent in `X-API-Key` header over HTTPS | Keeps keys out of URLs and access logs |
| Order creation | `401` bad key, `403` not approved, `422` invalid body | Clear, standard errors with no internal details |
| Order creation | Optional `Idempotency-Key` header | A store that retries a timed-out request doesn't create duplicate parcels |
| Merchant API | 60 requests a minute per API key, then `429` + `Retry-After` | One store's bug or loop can't overload SwiftDrop for everyone (ARCHITECTURE.md §9 Security) |
| Idempotency-Key | Kept 24 hours, then deleted | Long enough for any retry, and the table doesn't grow forever |
| Webhook | Signed with HMAC-SHA256 (`X-SwiftDrop-Signature`) + `X-SwiftDrop-Event-Id` | Merchant can verify it came from us and ignore duplicates |
| Webhook retry | Exponential backoff, max attempts from `WEBHOOK_MAX_ATTEMPTS`, then dead-letter | A merchant outage doesn't lose events or block other merchants |
| Webhook log | Every attempt stored | Visible in the merchant dashboard and useful in the demo |
