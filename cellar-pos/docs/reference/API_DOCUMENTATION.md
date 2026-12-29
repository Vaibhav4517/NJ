# Local HTTP API

Electron supplies X-POS-Session and a persistent X-Counter-ID UUID. In LAN mode the local proxy forwards requests to the store server. Sign-in registers the counter and adds an HTTP-only SameSite cookie bound to the counter. Money is integer cents. Tax rates use thousandths of a percent. Requests and responses use JSON. Errors return an error message. Missing staff credentials return 401, and role or register violations return 403.

| Method and route | Operation |
| --- | --- |
| POST /api/login | username, password, store, register, plus administrator code |
| GET /api/me | Active staff identity and assignment |
| POST /api/activity, /api/logout | Extend an active session or sign out |
| GET or POST /api/staff | Administrator account listing, creation, editing and disabling |

The following routes are below /api/{store}/{register}. The session must match both path components.

| Method and path | Operation |
| --- | --- |
| GET /cache-catalog | Authenticated full product and pack snapshot with tax and age settings. The revision matches catalogRevision on the state response. |
| GET /sync | Pending deliveries, upload and download progress, error details and review count. Managers also see the queue head and open reviews. |
| POST /sync/retry | Manager retry using the original event IDs. Send an empty JSON object. |
| POST /offline | Managers pause or resume the whole store worker with a boolean pause field. |
| POST /sync/reviews/{id}/resolve | Admin resolution with action set to keep-local. The recorded patch remains available for audit. |
| GET /state | Screen payload. q, group, sort, page, mode, min, max and offset select a catalog page. ids and phone retain cart context. |
| POST /quote | Validate cart and compute authoritative items, subtotal, discount, tax and total |
| GET /barcode/{code}, /history/{productId} | Indexed pack lookup and recent movements |
| GET or POST /draft | Recover or persist the active lane draft |
| GET /sales, /audit | Paged receipts or administrator audit history. Supply offset, 50 records per page. |
| GET /customer/{phone} | Paged purchase and point history |
| GET /gift/{code} | Manager gift balance and transaction history |
| GET or POST /attempts | Recover unresolved card attempts or record a pending, approved or failed attempt |
| GET /completed/{operationId} | Recover receipt after an interrupted response |
| GET /receipts/{saleId} | Read the original receipt snapshot |
| GET or POST /registers | List lanes or update a lane as administrator |
| POST /action/{kind} | Submit a command with id (UUID) and data. A retry of the same operation returns the committed result. |

POST /action/refund accepts a UUID id and data containing saleId and reason. A manager or administrator may refund the entire eligible cash receipt once. The server calculates the amount and restocks the returned items. See [Accounts and recovery](../operations/ACCESS_CONTROL.md) for eligibility, expiration and authorization details.

Command kinds include product, stock, refund, customer, hold, discard, open, close, sale, payout, vendor, bill, points, redeem, reward, coupon, giftIssue, giftStatus and settings. Product edits require previousVersion and previousStock from the current product. Stale versions return 409. Sale accepts items with product id, optional pack barcode and quantity. Each payment supplies method and amount. Cash can include received. Gift requires code. Card requires the approved reference and attemptId. Cashier tax exemptions and manual discounts above the configured limit require manager approval. Approval uses manager and pin on the sale request. The PIN is removed before writing the ledger.

## Isolated checkout

See [the allocation protocol and recovery guide](../operations/ISOLATED_CHECKOUT.md). Under the authenticated store and register prefix, GET /allocations returns the manager view. POST /allocations accepts an operation UUID id, counterId and kind. Use issue with productId and units, freeze or recover with a reason, or the administrator-only writeoff with lotId, units, confirm and reason. POST /allocations/resolve takes the disputed receipt id and a reconciliation note.

The Electron process uses GET /allocations/mine to enroll and confirm balances and POST /device/isolation/move to seal a local lot before requesting a transfer or release. GET /device/isolation shows locally confirmed units and delivery state. POST /device/isolation/quote and /device/isolation/sale accept an id and a cash ticket with items (lot, barcode and qty), received cents and ageVerified. The isolated sale UUID doubles as the receipt ID. The background worker sends the original envelope to POST /api/isolated using the store access token, counter ID and private installation credential. This endpoint accepts only enrolled deliveries and validates the original operator session. Responses distinguish accepted from review.

## Counter-only cache routes

The Electron LAN proxy handles these routes locally under the signed-in store and register prefix. The device session must match the staff cookie. They do not grant stock or complete payments.

| Method and path | Operation |
| --- | --- |
| GET /device/search | Search cached products using the state filters. Includes revision, lastSuccess in epoch milliseconds and age-based stale status. |
| GET /device/barcode/{code} | Exact cached barcode or a null pack, plus cache status. |
| GET or POST /device/draft | Read the draft and unresolved attempt, or save a cart locally. |
| GET /device/recent | Read recent local receipt copies for the current register, 50 per page with offset. |
| GET /device/receipt/{saleId} | Read a saved receipt copy by ID. |

A connection failure immediately marks the displayed catalog stale even when the last successful verification was recent.

## Checkout and recovery

Send `POST /api/store1/R1/action/sale` with the authenticated counter headers. Replace the store, register and product with your own values. Generate a new UUID for each new checkout and save it on the counter before submitting.

```json
{
  "id": "d8a34b09-73d7-4e56-bd04-0083f65a251a",
  "data": {
    "items": [{ "id": "P11", "qty": 1 }],
    "method": "Cash",
    "received": 500
  }
}
```

The server checks the open shift, available units across all packs, discounts, prices, tax and tender in one SQLite transaction. Supply `ageVerified: true` only after checking age for a restricted item. Send `expectedTotal` from the quote to reject a changed price. Insufficient stock returns HTTP 400 and leaves stock, receipts, payments and the sync queue unchanged.

After a timeout, retry the identical request with the same UUID, staff account, counter and register. The server returns the original sale even after a restart. Changing the request for a committed operation returns HTTP 409. The sale ID in the response is different from the operation UUID.

For card payments, record external approval through `/attempts`. Each card line in `payments` contains only `method` ("Card"), `amount`, `attemptId` and `reference`. Use an opaque approval reference. Never enter card numbers, security codes or expiry dates. The store server checks the recorded approval once per settlement. It does not contact a payment processor. If checkout fails after approval, reconcile that attempt before charging again.

Hardware integration uses a narrow Electron preload bridge. counterPrinter.list enumerates OS printers. counterPrinter.print accepts device and paper, checks the sender and opens the system print dialog.

## Operational health

The store's GET /api/health uses X-POS-Session with the store access token. Cloud GET /api/health is public liveness only. Cloud GET /api/health/detail uses the reporting bearer token. Run detailed probes from trusted worker hosts. They return service, time, ok, freeMiB, errors5m and a stores array with individual availability and sync indicators. Treat HTTP 503 as degraded service. Evaluate freshness and backlog even on HTTP 200. See [monitoring and escalation](../operations/BACKUP_RECOVERY.md#monitoring-and-escalation).

## Dashboard

POST `/api/v1/dashboard/login` with a JSON object containing name and password. The API sets an HTTP-only, SameSite Strict session cookie. GET `/api/v1/dashboard/me` returns name, role and authorized store IDs. POST `/api/v1/dashboard/logout` invalidates the session.

GET `/api/v1/dashboard/overview?from=2026-01-01&to=2026-01-31&store=store1` returns totalCents, sales, asOf and stores. Omit store to query only the user's assigned stores. Dates are inclusive and UTC. Each available store includes dated totals, up to ten recent receipt summaries and ten shift closes, plus the latest stock and sync snapshot. A missing session returns 401, unauthorized selection 403 and invalid range 400. Unavailable databases return only the store ID and unavailable flag.

## Cloud synchronization

Use the cloud API origin for these endpoints. Send `Authorization: Bearer <store-specific token>` from the store server over HTTPS. The dashboard uses a separate session cookie. A store token determines the database. The URL store, optional X-Store-ID header and any store or storeId in the JSON must match it. A PostgreSQL database binding independently verifies the mapping.

| Method and path | Purpose |
| --- | --- |
| POST /api/v1/stores/{store}/events | Receive one approved event from a committed store operation. JSON, maximum 16 KiB. |
| GET /api/v1/stores/{store}/updates?after=0 | Store token required. Returns the authenticated storeId and up to 50 approved updates in ascending cursor order. |
| GET /api/v1/stores/{store}/events/{id} | Read the acknowledgment with id, type and receivedAt. HTTP 404 means no journal entry for this ID in this store. |
| POST /api/v1/stores/{store}/sales | Compatible sale summary with id, register, occurredAt and totalCents at the top level. Shares the event ID with sale.completed. |
| POST /api/v1/stores/{store}/snapshot | Replace latest store status and low-stock list. See SYNC_PROTOCOL.md for fields. |
| GET /api/v1/report/sales | Aggregate sales and latest received time per store. Report token required. |
| GET /api/health | HTTP process availability only. |

Example request to `POST /api/v1/stores/store1/events`

```json
{
  "id": "ebadeec9-e415-423d-a419-c25b70c37a0f",
  "storeId": "store1",
  "type": "sale.completed",
  "register": "R1",
  "occurredAt": "2026-12-27T09:15:00.000Z",
  "payload": { "totalCents": 2399 }
}
```

Use a stable UUID for the source event, registers R1 through R10 and UTC ISO timestamps with seconds or milliseconds. Only these payloads are accepted.

| Event type | Payload |
| --- | --- |
| sale.completed | totalCents, a nonnegative integer. Optional receiptId (UUID) and taxCents (nonnegative integer). |
| inventory.moved | productId, a product identifier up to 80 characters, and delta, a nonzero signed integer in individual units |
| shift.closed | shiftId, a UUID, expectedCents, a signed integer, and countedCents, a nonnegative integer |

Send approved summaries only. Omit PINs, customer records, tender details, connection information and full local ledger payloads. The store server remains the authority for payment and inventory decisions.

HTTP 200 returns the ID, storeId and status `accepted` or `duplicate`. The journal, reporting data and success audit commit together. On a timeout, check acknowledgment or retry with the identical event ID and content. The same ID may exist independently in different store databases.

Failures include `error`, `code` and `retryable`. Correct invalid fields or JSON on 400, investigate identity and credentials on 403, reconcile a conflicting ID on 409 and correct size or encoding on 413/415. On 503 keep the event and retry with backoff. Persistent failures require checking database access and provisioning. Authentication failures and service errors generate sanitized application logs. Authenticated validation outcomes, conflicts and deliveries are recorded in SyncAudit without raw request bodies.

See [Sync protocol and recovery](SYNC_PROTOCOL.md) for replay, new approval publication and review workflows.
