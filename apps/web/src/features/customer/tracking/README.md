# Customer tracking frontend

Customer Tracking and Public Tracking reuse Member 8's shared Socket.IO client
for individual parcels. Socket notifications trigger REST reads; REST remains the
source of statuses, recorded history, timestamps and summary data. There is no
polling, second Socket.IO client, new endpoint or simulated production event.

Dashboard and Delivery History still have no customer-wide subscription. Their
automatic updates are blocked by the missing authenticated backend routing below.

## Status labels

Status codes from REST and recorded history events remain unchanged. Customer
Tracking and Delivery History use `STATUS_DETAILS` in `customerTrackingApi.ts`;
Dashboard cards and the details modal use `DELIVERY_STATUS_LABELS` in
`../context/customerDeliveryModel.ts`. Keep these friendly labels consistent:

| Persisted/API status | Display label |
| --- | --- |
| PENDING | Pending pickup |
| CREATED | Created |
| ASSIGNED | Assigned |

PENDING is no longer displayed as Created, and the Dashboard details modal uses
friendly labels instead of raw uppercase status codes. CREATED remains a
separate supported status. None of these pre-pickup statuses confirms pickup or
creates a timeline event; recorded event statuses and timestamps are preserved.

## Request lifecycle

`useCustomerRequest` retains its existing arguments and `data`, `error`,
`loading`, and `retry` outputs. It also exposes `refresh` and `refreshing`.
`retry` and `refresh` are the same stable callback within a request scope.

Customer Tracking opts into `keepPreviousDataOnRefresh` for its parcel and
summary. Background refresh keeps the last successful snapshot visible. Network
or unusable-response errors, HTTP 429, and server errors retain that snapshot
with an error message and retry action. HTTP 400/404 remove an invalid result;
401/403 clear it before session handling and block that scope from further reads.
The normal page access handler then redirects or hides all customer content.

Changing the loader (including the normalized tracking number), access handler,
or enabled state creates a new request scope immediately. Previous results are
not reused. Cleanup aborts pending work and rejects late responses even when the
loader ignores cancellation. React effect cleanup/setup can safely restart a
scope. There is at most one in-flight request and one queued follow-up per scope;
notifications during a read therefore do not lose a subsequent update or keep
aborting the current read. There are no automatic timer retries.

Retention defaults to false, preserving Delivery History's existing loading
behaviour. Receipt and public tracking code and REST response parsing are unchanged.

## Existing single-parcel integration

`apps/web/src/lib/realtime/useParcelRealtime.ts` acquires the existing shared
client in `realtimeClient.ts`. Customer Tracking uses `{ scope: 'parcel',
parcelId }` only after its ownership-checked REST lookup succeeds. Public Tracking
uses `{ scope: 'public', trackingNumber }`; the backend continues to enforce
secure tracking identifiers and its privacy-safe projection.

Each successful subscription acknowledgement triggers one REST catch-up read,
including on the first connection. This covers the lookup-to-subscription gap
and reconnect gaps; offline events are not replayed. A rejected or timed-out
subscription does not claim to be live. Only acknowledged subscriptions accept
matching events with the expected version, supported status, valid timestamp and
positive integer sequence. Duplicate/older sequences are ignored per parcel.
Private-channel payloads cannot invalidate a public subscription.

Cleanup removes listeners, sends the existing unsubscribe request when connected
and releases the shared client. Captured callbacks and pending acknowledgements
from an unmounted page, previous target or disconnected attempt cannot refresh
data or overwrite the current connection state. This is frontend lifecycle
protection, not a new socket authentication/session implementation.

## Optional Stage A adapter

`CustomerTrackingUpdateSource` is a local TypeScript interface, not a transport
wire contract. A future adapter supplies `subscribe(parcelId, callback)` and
returns cleanup. Its normalized callback input contains only `parcelId` and an
optional opaque `notificationId` (1–256 characters). Duplicate identities are
remembered for the most recent 100 notifications per subscription.

`CustomerTrackingPage` accepts an optional `updates` source. Providing it replaces
the default single-parcel Socket.IO subscription to avoid duplicate listeners.
The adapter subscribes only after REST returns an owned parcel, filters by that
parcel ID and invokes stable tracking/summary refreshes. Notifications never
directly replace statuses, dates, addresses or counts. Cleanup ignores late
callbacks. No production customer-wide adapter is registered.

## Missing customer-wide support: Member 8 handoff

The current backend joins only merchant, courier and dispatch role rooms. Customer
subscriptions are individual parcel rooms, limited to 20 rooms and 30 subscribe
requests per minute per socket. `useLiveParcelEvents` merely listens to
`parcel.updated`: it does not join a customer room, so enabling it alone would
incorrectly claim live coverage. Subscribing to a subset of deliveries would also
miss off-page, newly booked or additional parcels.

Required changes, owned by Member 8 and **not implemented in this patch**:

1. `apps/api/src/modules/realtime/realtime.gateway.ts`: establish customer-wide
   membership from the verified socket identity, with readiness semantics, and
   route private updates to the correct owner. Never accept an arbitrary customer
   identity from a browser to decide access.
2. `apps/api/src/modules/realtime/realtime-fanout.service.ts`: resolve authoritative
   parcel ownership and supply internal customer routing. The current domain
   events contain only merchant/courier routing. A server-side lookup of persisted
   `Parcel.customerId` can avoid schema, outbox producer or event-version changes;
   agree on failure handling before implementing it.
3. `packages/contracts/src/realtime/realtime.ts`: document the authenticated
   customer-wide mechanism and any required room helper/readiness acknowledgement.
   Existing `parcel.updated` may be reused if that is the agreed contract. Keep
   public payloads unchanged and avoid adding customer identifiers to them.
4. Shared-client session lifecycle: `realtimeClient.ts` currently reuses a socket
   for five seconds after the last release and authenticates at connection time.
   Coordinate re-authentication on verified account changes/logout/login, token
   renewal and connection readiness. The tests here model view cleanup, not real
   cookie/account transitions; they do not prove this shared-client dependency is
   solved.

After that contract exists, minimal Member 3 wiring is:

- In `CustomerDeliveryProvider.tsx`, subscribe only while the verified CUSTOMER
  scope is active and trigger its existing stable `refreshDeliveries()`. Its
  request store already coalesces reads and rejects old-account responses.
- In `DeliveryHistoryPage.tsx`, use a stable callback refreshing both the current
  query and summary. Preserve filters/search/pagination and last-page correction;
  retain data only within the same verified customer/query scope if opting into
  background retention. Include changes to parcels outside the displayed page.
- Keep single-parcel Tracking and secure Public Tracking intact; do not duplicate
  their subscriptions or apply notification payloads as parcel data. Tracking's
  summary currently refreshes for the selected parcel, not every owned parcel.

Member 8's backend tests must cover owner isolation, anonymous/unapproved access,
new parcels, customers with more than 20 parcels, public privacy and routing.
Then test courier commit -> outbox -> RabbitMQ -> Socket.IO -> REST refresh using
an existing parcel owned by the signed-in customer and assigned to the test
courier. Verify Dashboard, filtered/paginated History, Tracking, secure public
tracking, reconnect catch-up and rapid account switching. No database reset or
reseed is needed. Full customer-wide real-time success remains unverified.

## Focused checks

From the repository root, using Node with native TypeScript loading (verified
with the existing Node v24.12.0):

```sh
node --test apps/web/tests/*.test.mjs apps/web/tests/*.test.cjs
npm run lint:check -w apps/web
npx tsc -b apps/web
npm run build:web
```

The Node tests exercise the production request controller and notification
subscription function with isolated promises and test-only notifications.
They need no new dependencies or running API/database. They cover retention,
access failures, stale responses, cleanup/restarts, refresh coalescing, and
notification filtering/deduplication. They are not live browser/transport tests.

Label regressions also render the Customer Tracking badge/timeline, Delivery
History rows and Dashboard details modal. They distinguish PENDING from CREATED
and confirm that tracking/history parsers preserve the original API status codes
and recorded event timestamps. These checks use existing compiler and server
rendering dependencies without opening a Socket.IO connection.

`parcelRealtime.test.cjs` runs the actual shared single-parcel hook with controlled
effect callbacks and a test-only socket. It covers relevant/unrelated events,
duplicate sequences, every supported status, public/private channel separation,
malformed payloads, subscription catch-up, acknowledgement races, timeout/rejection,
cleanup across view/target changes and Stage A REST request coalescing. These are
isolated frontend regressions, not a live Socket.IO/browser/database test or proof
of customer-wide notification coverage.
