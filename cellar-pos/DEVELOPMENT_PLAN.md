# Development plan for the five-store POS

This is a design and rollout plan for the existing POS. The target is five stores with eight to ten Electron counters each. Release 1 must continue checkout during an internet outage while counters can reach the store server. Independent checkout after loss of the store server is a later release gated on stock allocation.

## Current architecture and features

| Area | Existing implementation |
| --- | --- |
| Counter | Electron starts an Express server bound to loopback and loads the React/Vite UI from it. Main injects a random local runtime header. A sandboxed renderer and narrow printer preload handle Windows printing. React uses relative API URLs and keeps drafts, pending checkout IDs and device preferences in browser storage. |
| API and identity | Express serves staff sign-in, role and lane-scoped operations, barcode lookup, quotes, drafts, completed-receipt recovery, payment attempts, management and reporting. Staff sessions live in process memory, and administrator sign-in requires TOTP. Store and register choices are hardcoded to store1/store2 and R1/R2. |
| Business and data | The installation owns a separate SQLite database per demo store. Prisma manages an append-only Entry journal and relational projections for inventory, receipts, tenders, staff, shifts, loyalty, vendors and audit. Store startup replays the journal into memory. Writes run through a per-store queue and update the journal and projections in one transaction. The counter database is currently authoritative. |
| Replication | Optional legacy export sends Entry rows directly from the desktop process to PostgreSQL. It polls by lane sequence and checks writer identity. The PostgreSQL schema contains only the Entry ledger. Export is disabled by default. There is no cloud API, head-office dashboard or separate store service. The legacy restore script requires a contiguous journal, and exported rows omit staff accounts, unresolved card attempts and device data. |

Preserve the current React register and management workflows, receipt formatting, printing and scanner integration. Reuse server-side rules for barcode and pack pricing, unit inventory, tax, coupons, age and hours, manager approval, holds, cash, split and gift tenders, externally approved card attempts, receipts, loyalty, vendor bills, payouts, drawer reconciliation and audit. Existing tests establish a standalone baseline, including duplicate submission, last-unit contention in one process, rollback and SQLite recovery.

## Target authority and outage behavior

| Component | Owns |
| --- | --- |
| Counter | React and Electron, scanner and printer integration, device preferences, local SQLite catalog snapshots and draft recovery, plus unresolved request identifiers. Cached prices and stock are advisory. SQLite remains on the counter's local disk. |
| Store server | One independently running Express service and one local Prisma/SQLite operational database per store. Owns registered devices, staff permissions, shifts, quotes, checkout, stock, gift and loyalty balances, receipts, payment attempts, audit and replication outbox. Counters call a versioned LAN API. They never open the store SQLite file over a network share. |
| Cloud API | Authenticated event ingestion, validation and reporting endpoints. Resolve store identity server-side to a dedicated Neon PostgreSQL database per store. Keep database credentials in the cloud service. Persist deduplicated events and reporting projections before acknowledgment. |
| Head office | Read-only React reporting in the first release, using the cloud API. Filter by authorized stores and display per-store freshness. Catalog changes, repricing and other cloud-to-store writes require a separately designed control path. |

- **Internet and LAN available.** Checkout commits on the store server. A separate worker ships committed events to the cloud API. Cloud response time is outside the checkout path.
- **Internet unavailable, LAN available.** Staff sign-in, cash checkout and store-local operations continue against SQLite. Events queue durably and ship after recovery. Card behavior depends on the external terminal and processor. Only record an approval the terminal actually issued. Head office shows its last received data and timestamp.
- **Store server unreachable from the counter.** Show connection loss, allow cached browsing and draft recovery, and prevent new financial or stock commits. Keep unresolved checkout IDs through restart. After reconnect, query status before retrying with the same ID or asking the cashier to take payment again.
- **Later isolated mode.** Define explicit stock allocations, allocation expiry and reconnect reconciliation before enabling the first isolated sale. Plan separate rules for unverified gift, loyalty and other shared balances.

## Proposed repository layout

An npm workspace is a practical fit for the existing JavaScript packages. Introduce the directories in stages after API contract tests are in place.

```text
apps/
  counter/              Electron main/preload, React screens, LAN client, SQLite cache
  store-server/         Express LAN API, POS domain adapters, Prisma SQLite, outbox worker
  cloud-api/            Event ingestion, authorized reporting, Prisma PostgreSQL
  head-office/          React dashboard and cloud API client
packages/
  contracts/            Versioned HTTP and event schemas, error codes, fixtures
  pos-domain/           Pure money, pricing, inventory and tender rules
tests/
  integration/          Multi-counter LAN, WAN outage, migration, sync and tenant isolation
  e2e/                  Electron workflows and dashboard scenarios
```

Keep authorization, migrations and data adapters with the app that owns them. Share pure rules and contracts. Execute authoritative decisions on the store server. Map current Electron/React code to the counter and current Express/POS code to the store server before considering any broader rewrite.

## Gaps and principal risks

| Risk | Design response and verification |
| --- | --- |
| Duplicated stock or money | Preserve conditional database updates, and commit sale, stock, tender, audit and outbox together. Enforce lane, staff and device scope. Test ten concurrent clients with shared inventory, gift balances and drawer state. |
| Unknown outcome after a LAN timeout | Store the operation key and canonical request fingerprint with the result. Reject a key reused with changed material inputs. Add a scoped outcome endpoint and durable counter retry state. Keep external payment attempts recoverable and consume an approval once in the checkout transaction. |
| Store server or hardware failure | The store service is a release-1 dependency. Use supervised restart, disk and SQLite health monitoring, automated backups and recovery drills with agreed RPO/RTO. Test crashes immediately before and after commit, plus printer and terminal failures independently. |
| SQLite load and growing history | Keep a single active writer service on a local disk. Benchmark bounded write transactions, indexes, SQLite journal settings, lock waits, background export and restart replay with realistic sales history. Avoid sending the full store state and replace broad polling with paged reads and revision-based refresh. |
| LAN trust and staff access | Keep the renderer local. Add protected LAN transport, provision and revoke device credentials, scope sessions to store and lane, retain offline-capable staff authentication, and redact credentials and PII in logs. The existing runtime header protects the loopback service and should stay within that boundary. |
| Cloud lag, data exposure and cross-store access | Assign one stable event ID and ordered cursor per store. Use bounded batches, retry/backoff, durable checkpoints and observable backlog. Define an explicit minimal event payload instead of shipping raw operational journals. Verify five store routes, independent database credentials, deduplication and access controls. Agree retention before sending customer data. |
| Migration with active tills | Freeze writes for the cutover. Back up and rehearse import, including records outside the legacy export. Compare stock, receipts, shifts, outstanding payment attempts and balances. Use one authoritative writer during cutover. After LAN checkout begins, rollback must preserve committed sales and reconcile payments and stock before another writer opens. |

## Implementation sequence and release gates

| Step | Work | Exit gate |
| --- | --- | --- |
| 1. Baseline and contracts | Capture current checkout and management flows with fixtures. Add versioned contracts for enrollment, authentication, state, drafts, quotes, checkout, outcome lookup and cloud events. Define stable store and register identifiers, payment outage policy and operational recovery targets. | Existing checks pass, and representative clients pass contract tests against the legacy adapter. |
| 2. Standalone LAN service | Extract Express startup from Electron and configure one store and eight to ten enrolled lanes per service. Reuse business logic, migrations and relational projections. Introduce device trust, server-side session rules and transactional idempotency, including atomic card-attempt consumption. | Ten concurrent counters can sign in, open shifts, share inventory and commit sales with WAN blocked. Final-unit, duplicate payment and crash/restart tests pass. |
| 3. Counter LAN client and SQLite cache | Keep current UI and peripherals. Move transport behind a counter adapter. Cache versioned catalog data and drafts locally, persist unresolved operation IDs, implement resync and explicit reachable/degraded states. Keep printer configuration device-local. | Unplug LAN during checkout, restart the counter, restore LAN and recover the exact server outcome without overselling or taking payment twice. Exercise stale quote and printer failure handling. |
| 4. Store-to-cloud sync | Replace direct PostgreSQL export with HTTPS ingestion. Write an outbox in the checkout transaction. Track a durable per-store checkpoint and define how gaps, incompatible events and replay are recovered. Provision one database per store in a test environment during implementation. | WAN loss leaves checkout available. A backlog survives restart and replays in order after recovery. Duplicate delivery and lost acknowledgment produce one cloud record. Cross-store credentials and routing are tested across five databases. |
| 5. Head-office reporting | Build aggregated sales, inventory and shift views through the cloud API. Include store scope and last acknowledged data time. Validate totals and time boundaries with the operational ledgers. | Authorized reports match reconciled fixtures and show stale data per store during simulated outages. |
| 6. Pilot and rollout | Rehearse import, restore, rollback and support procedures. Pilot one store at full counter count. Measure scanner-to-result and checkout latency under representative load with background sync. Verify actual Windows installs, printers, scanners and external terminal outage behavior. Roll out the remaining four stores after the pilot gate. | Agree and meet latency and recovery targets, reconcile sales and drawer totals, and record hardware, security and operations sign-off. |

The checks below capture the pre-restructure planning baseline.

## Checks in this planning pass

- `npm.cmd test` passed all 11 test groups. This covers standalone domain, API, SQLite, rollback, replay and recovery paths.
- `npm.cmd run build` passed. Vite produced the counter build.
- `npm.cmd run test:ui` passed the existing isolated-profile Electron smoke workflow, including cash checkout and receipt rendering.
- Both Prisma schemas passed validation with process-local placeholder datasource URLs. This check did not connect to Neon.
- The indexed-query test measured 2.27 ms p95 for barcode lookup on a fixture with 10,000 additional products and 30,000 barcodes. Opening a shift and recording a cash sale took 58.90 ms in the same run. These are local measurements.
- Load across ten LAN clients, WAN outage with networked counters, cloud ingestion, head-office freshness and physical hardware remain release gates. Existing Windows package evidence is recorded in TEST_REPORT.md.

## Workspace restructuring implemented

The repository now uses apps/counter, apps/store-server, apps/cloud-api, apps/head-office and packages/shared. Prisma schemas remain under prisma/local and prisma/cloud. The standalone counter is still the default. A configurable LAN proxy and independent store API support up to ten lane IDs. The cloud workspace implements sale ingestion and aggregate reporting, and the head-office workspace reads that report. Production device enrollment, a separate counter SQLite cache and automatic store-to-cloud delivery remain open implementation milestones.


Restructure verification passed all 13 Node test groups, workspace builds, both Prisma schema validations and the isolated Electron UI smoke. The rebuilt unpacked Windows executable initialized fresh SQLite and completed a cash sale. A local cloud process also served the built dashboard and an authenticated empty report with no PostgreSQL connections. The LAN test uses loopback and one active counter on lane ten. Physical LAN load and PostgreSQL-backed ingestion remain unverified.
