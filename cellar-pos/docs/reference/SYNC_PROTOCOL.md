# Store synchronization and recovery

## Enable a store

Use one running store server per local database. Back up the store data directory with the service stopped. Upgrade the cloud service and run its migrations before enabling delivery. Run `npm run setup` with the services stopped to regenerate both Prisma clients and rebuild the counter. See [database provisioning](../operations/SETUP.md#provision-a-store). Run `npm run cloud:init -- store1` for each configured store, substituting its ID and matching direct migration URL. This applies cloud migration 004 as well as any earlier migrations.

The cloud runtime role needs SELECT on ApprovedUpdate, in addition to event ingestion permissions. Keep write permission for approvals with the administrative role. Start `npm run start:cloud` on the cloud host. Set these values only in the store server's private `apps/store-server/.env`.

```dotenv
POS_STORE_ID=store1
SYNC_CLOUD_URL=http://127.0.0.1:41800
SYNC_STORE_TOKEN=
```

Use the matching CLOUD_STORE1_TOKEN value for SYNC_STORE_TOKEN. The example address is for a same-machine test. Remote URLs must be HTTPS origins. Use a distinct LAN STORE_ACCESS_TOKEN. Leave both sync variables empty to continue queuing locally without connecting. Keep cloud tokens and PostgreSQL URLs off counters. Run `npm run start:store` and restart upgraded counters. Counter product edits now require previousVersion and previousStock.

The built-in SQLite startup migration 008 creates the delivery queue, progress and received-update tables. On first upgrade it prepares deliveries for previously unacknowledged entries using their original stock movements, including opening stock. Allow time for this one-time conversion. Use the application's startup migration path for an existing store. Avoid manually creating the new tables ahead of startup. A new store must start with its own data directory and store ID.

## Upload protocol

- Checkout and stock commands save Entry, SyncEvent, movement rows and all applicable SyncDelivery bodies in one SQLite transaction. A rollback removes them together. The worker never makes a network call from this transaction.
- SyncEvent links to the local ledger. Only exportable entries produce deliveries. The count on the counter is the number of unacknowledged deliveries. Local-only actions such as sign-in, customer edits, holds and drawer opening do not add to it.
- Upgrade the cloud API and apply 005_dashboard to every reporting database before upgrading store servers. Every 30 seconds an enabled worker attempts a replaceable POST to /api/v1/stores/{store}/snapshot with storeId, pending, lastUpload, needsReview and lowStock (id, name, stock and reorder for each visible product at or below its threshold). The same store authentication and database binding apply. The 4 MB request limit applies to the whole snapshot. This status is separate from durable event acknowledgments. Missing updates for two minutes mark a store stale. Check cloud migrations, worker pause state, connectivity and snapshot warnings if updates stop. The next successful snapshot replaces old values.
- A sale produces a sale.completed summary with its original integer total, receipt ID and tax cents followed by one inventory.moved delivery per sold line. Stock adjustments, opening stock and product count corrections produce movement events for nonzero deltas. Shift closes produce shift.closed. A sale or close uses the ledger operation UUID. Derived movement UUIDs are stable for the store and original movement key. Movement payloads include sourceId and reason. Full receipts, customer details, PINs and tender data stay local.
- One worker per store runs immediately and then every five seconds, with at most one cycle in flight. It sends rows individually in ledger sequence and position order. A cycle reads up to four pages of 50 rows, stopping after a partial page or once a page finishes at least four seconds into the cycle. A successful upload triggers a fresh status snapshot during the same cycle. Each request has an eight-second timeout. The worker checks the store ID, event ID and accepted or duplicate response before persisting an acknowledgment. SyncEvent is acknowledged once all of its deliveries have succeeded. A cloud report can briefly show a sale before all its movement rows arrive.
- PostgreSQL accepts each UUID once per database. Each event, its reporting row or movement and the success audit are committed together. Duplicate delivery compares the entire approved event. The same ID with changed data is a conflict. Retain both audit histories for reconciliation. The cloud feed contains summaries and movement history, not a full store backup.
- Transport failures, 408, 429 and server errors use exponential backoff starting at two seconds with jitter, capped at five minutes. Attempts resume on the first worker tick after the persisted deadline. A lost acknowledgment resends the saved request. Permanent rejection blocks the head of the queue. Later uploads wait in order. Downloads have independent progress and errors.
- Each direction stores its last success, retry deadline, failure count and error in SyncProgress. Pausing affects the whole store, survives restart and lets a request already in progress finish. Selling, stock changes and draft handling remain local.

## Approve a download

A cloud administrator with database write access creates an immutable approval through the following command. Store ingestion tokens cannot publish updates. Use an approved operator identifier, the target store and a fresh lowercase UUID. Find the current product ID and version in Edit product. Store settings shows the shared tax and configuration version. Product versions start at 1 for existing items. Use baseVersion 0 for a new product. Settings start at version 0.

Save a reviewed JSON file on the administrative machine, for example `approval.json`.

```json
{
  "id": "fe90137e-e8d9-4e44-9fcc-d18f44932531",
  "store": "store1",
  "kind": "product",
  "productId": "P11",
  "baseVersion": 1,
  "approvedBy": "catalog-manager",
  "patch": { "price": 399, "restricted": false }
}
```

Run `npm run cloud:approve -- store1 approval.json` with CLOUD_MIGRATION_URL set to an authorized connection for that store if the runtime role is read-only for approvals. It must target the same database. The command publishes the patch, which the server validates against current records. Do not reuse the example UUID for another change.

| Kind | Allowed changes |
| --- | --- |
| product | Product ID required. Name, group, code, unit price in cents, packs, brand, size, flavour, container, hidden, quick, restricted, reorder level and product taxRate. A new product needs name, group, numeric code and price. Stock starts at zero. |
| tax | Omit productId. Use a patch such as `{"tax":8250}` for 8.25%. |
| configuration | Omit productId. Header, receipt footer (receipt), age, timezone, startHour, endHour, approvalLimit and quickCash. |

The server reads up to 50 approved updates per cycle in increasing cursor order. The cloud serializes publishers per database. The store validates the binding and applies patches through its normal local command queue. It checks the base version inside the transaction. Local product edits and approved edits advance the product version. Sales and stock adjustments change stock separately. A downloaded edit never overwrites current inventory. Automatic pack prices follow the new unit price. Existing receipt snapshots retain the original prices and tax.

Each applied change records a ReceivedUpdate in the same transaction as its local ledger entry. Invalid patches and stale versions are saved for review without changing the target. The highest recorded cursor resumes the feed after restart. Rejected envelopes with invalid identity or cursor stop downloads. Local stock and sales continue.

## Recovery checklist

1. Check **Cloud sync** on the counter. Last upload is the latest acknowledged event. Last check is the latest successful update-feed poll. The store connection and product cache indicators are independent. Managers can inspect `GET /api/{store}/{register}/sync` using the normal authenticated LAN session. The result contains pending count, progress, errors, the first waiting delivery and up to 50 reviews.
2. For a network outage, leave the queue intact. Restore connectivity and allow a retry. For a wrong identity or 403, verify the store mapping, token and server URL, restart after changing the environment and select **Retry sync**. Managers can also post `{}` to `/sync/retry` under the same register prefix. A retry reuses the original IDs.
3. For 400 or 409, compare the head delivery with the corresponding SQLite Entry, StockMovement and SyncEvent. Use the cloud acknowledgment endpoint and have an administrator inspect SyncEvent and SyncAudit in the bound database. Preserve copies before repair. Correct a protocol mismatch or restore the exact original event from a verified backup before retry. Never invent a fresh ID to bypass a conflict, delete audit rows or mark a rejected event as acknowledged. Escalate unresolved discrepancies for reconciliation.
4. For a product or settings conflict, use **Review updates**. Compare the patch and local version. An administrator can select **Keep local version** to close the review. This records the actor and resolution time. To apply a revised patch, publish another approval with a new UUID and the current base version. No automatic last-writer-wins merge occurs.
5. After a restart or restore, confirm the original store and writer identity, compare receipts with cloud totals and reconcile signed movement deltas. A backup predating an acknowledgment safely replays the same event IDs. A backup that predates actual sales cannot recover missing local receipts from cloud summaries. Recover the authoritative store data before reopening that store.

## Verification

`npm test` covers temporary SQLite, queue ordering, invalid events, persisted backoff, lost responses, pause persistence and local checkout tests. `npm run test:postgres` requires both generated Prisma clients and local PostgreSQL binaries. It uses a disposable loopback cluster, five databases and a temporary store server. It checks offline sales, restart, approval and conflict handling, acknowledgment loss, replay, inventory totals, isolation and receipt immutability.
