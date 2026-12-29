# Five-store pilot verification | 28 December 2026

**Decision. Proceed to a supervised hardware rehearsal. Keep live trading gated on the checks below.** Both simulated five-store runs reconciled 163 sales totaling $4,510.18 and 720 events. The final run had no unexpected client errors. The original Store 1 recovery delay was reduced and the full workload repeated.

## Environment and workload

- One Windows host, OS build 10.0.26300, AMD Ryzen 7 5700U with Radeon Graphics, 16 logical CPUs, 15.35 GiB reported memory, Node 20.14.0 and PostgreSQL 19.0. Storage type and available IOPS were not measured.
- Five independent Express store listeners and five file-backed SQLite databases, one cloud Express listener and five distinct databases in a temporary loopback PostgreSQL cluster. The services and HTTP clients shared one Node process. Each store had ten R1–R10 cashier sessions with individual accounts, UUIDs and cookies, plus an MFA administrator for setup. The load did not include 50 Electron renderers.
- Four products per store. Each ordinary ticket included 1–3 sparkling waters at $1.49, two ginger beers at $2.49 and a restricted red wine at $15.99–$19.99 depending on store. Simulated age check, 6.625% default tax and $100 cash tender. A separate $49.99 bottle had one unit. Each drawer opened with $150. R1 paid a $12.50 courier expense in each store.
- The harness destroyed the store-to-cloud HTTP connections during setup, trading and a graceful store service restart. Store LAN requests remained available. A separate Electron network test interrupted counter connectivity. All credentials, test directories and databases were disposable. No real store, payment network or Neon resource participated.

## Workload results

| Scenario | Observed result |
| --- | --- |
| Concurrent sale requests | Ten simultaneous Store 1 purchases succeeded in a 308 ms wave. Three additional waves of 50 concurrent requests across five stores completed in 446, 494 and 512 ms. All 160 ordinary purchases succeeded. |
| Final unit | Two registers competed. One receipt was committed and the other request returned HTTP 400 for insufficient stock. All four product balances in each store matched starting units less purchased quantities. |
| Duplicate submission | Two concurrent calls with one operation ID returned identical receipts. The sale was counted once. |
| Client timeout | A proxy held the response for 1,200 ms. The client timed out at 700 ms. The committed receipt was found by operation ID and a same-ID retry returned the identical receipt in 7 ms. |
| Outage and restart | All 163 sales completed while the cloud link was unavailable. Each cloud sales table remained empty before reconnect. All 184 pending Store 1 delivery records survived restart unchanged. |
| Recovery and isolation | Every local delivery ID matched its own cloud journal. Each reporting row matched its original operation, amount and store. Movement counts matched. Each store tried the next store in a ring, including Store 5 to Store 1. Five mismatched local paths returned 404 and five cross-store cloud writes returned 403. |
| Head office | An unauthenticated request returned 401. A signed-in office account saw the expected date-range totals, 50 closed shifts and five fresh snapshots with zero pending events. After stopping Store 1, the test aged its database heartbeat by three minutes. Only that store was stale and recorded totals remained unchanged. |
| Shifts, cash and receipts | All 50 shifts reconciled with expected cash including five paid-outs. A receipt from each register matched its sale. The Electron tests rendered a receipt and labels to nonempty PDF output and exercised reconciliation. Physical printer output remains unverified. |
| Permissions and audit | Each cashier stock-edit attempt was denied. All 163 sales had actor-linked audits and five payout audits were present. Separate automated coverage checked manager refunds and rollback, price changes, MFA replay, staff grant expiry, revocation and office scope. |

## Timings and errors

Final run in milliseconds. The harness timed HTTP calls with performance.now through JSON parsing and rounded nearest-rank percentiles to whole milliseconds. Small samples are illustrative. The dashboard sample includes both the fresh and stale views.

| Call | Requests | Median | p95 | Max |
| --- | ---: | ---: | ---: | ---: |
| Sale, one store | 10 | 182 | 306 | 306 |
| Sale, five stores | 150 | 292 | 470 | 509 |
| Open shift | 50 | 18 | 24 | 30 |
| Close shift | 50 | 95 | 169 | 198 |
| Paid-out | 5 | 17 | 24 | 24 |
| Final-unit race | 2 | 29 | 40 | 40 |
| Duplicate calls | 2 | 31 | 33 | 33 |
| Head-office overview | 2 | 17 | 32 | 32 |

The store client helper recorded 456 completed HTTP responses, including setup and receipt reads. There were 445 successes, one expected stock rejection, five expected 403s and five expected 404s. No unexpected responses or 5xx responses occurred in that sample. The deliberately aborted request, cloud authorization checks, background retries and dashboard requests are outside this denominator.

## Recovery bottleneck and fix

The first run's worker waited for a five-second tick after every 50 ordered deliveries. A backlog of 184 needed four cycles. The worker now reads up to four sequential pages per cycle, checks a four-second budget between pages, and requests a new status snapshot after a successful upload. In-flight pages can exceed four seconds. Each event still requires a matching acknowledgment and a local commit. A regression check exercises 51 queued events in order.

Queue drain time starts when the cloud link is restored and ends at the first observed zero unacknowledged deliveries, polled every 200 ms. It includes scheduling and retry delay. Both runs used the same transaction mix.

| Store | Sales | USD | Events | Initial drain | Final drain |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 43 | 1,125.98 | 184 | 20.759 s | 8.941 s |
| 2 | 30 | 798.00 | 134 | 13.856 s | 7.337 s |
| 3 | 30 | 830.10 | 134 | 10.953 s | 3.466 s |
| 4 | 30 | 862.10 | 134 | 12.991 s | 5.920 s |
| 5 | 30 | 894.00 | 134 | 14.823 s | 7.708 s |
| Total | 163 | 4,510.18 | 720 | | |

The first run's single-store and five-store checkout p95 were 396 and 752 ms. Checkout ran during the outage. Host load and retry timing varied, so the change in checkout latency cannot be attributed to the sync fix. SQLite writes remain serialized per store. Ordered per-event cloud round trips are another likely constraint on a high-latency link. Neither sustained capacity nor a latency guarantee can be inferred from these short bursts.

## Restoration and repeatability

The workspace build, all 27 Node tests, both counter Electron checks and the head-office smoke test passed. The five-store pilot ran twice, once before and once after the queue change.

The pilot restored all five encrypted PostgreSQL dumps into new databases. Binding, reporting rows, event rows and movement counts matched each source. Separate live SQLite backup tests restored one product, six units, one sale, its receipt and three pending deliveries. Counter evidence retained one isolated receipt and a pending upload. See [restore drill](RESTORE_DRILL.md) and [the recovery runbook](../operations/BACKUP_RECOVERY.md).

With dependencies installed, generate both Prisma clients and build the workspaces. Use compatible local PostgreSQL binaries via PG_BIN. Clear ELECTRON_RUN_AS_NODE for the desktop checks. Run from the repository root.

```powershell
npm run generate
npm run build
npm test
npm run test:pilot
npm run test:ui:lan
npm run test:ui
npm run test:ui:office
```

The pilot command provisions its own local cluster and removes it on completion. LATENCY lines give group, count, median, p95 and maximum milliseconds. DRAIN lines give store, sales, cents, delivery count and milliseconds. The office UI smoke uses simulated report data including an unavailable store. The five-store report assertions use the actual cloud HTTP API and PostgreSQL.

## Gates before live trading

1. Rehearse on separate store machines with 8–10 physical counters, normal catalog size, scanner traffic and sustained peak load. Include sales while a large backlog drains. Measure disk contention, UI latency and actual WAN recovery against agreed thresholds.
2. Verify printers, paper widths, cash drawers, external terminal approvals and reversals. No card processor, physical printing, power failure, prolonged real outage or forced process crash was tested here.
3. Validate HTTPS, key escrow, scheduled backups, independent vault recovery, alert routing and per-store cloud provisioning on the intended infrastructure. Exercise a replacement machine and allocation reconciliation with store staff.
4. Stop the pilot if receipts, tender, stock or store identity disagree. Preserve databases and queues, fence the affected lane, and reconcile original operation IDs before resuming. Never resubmit an uncertain terminal charge as a fresh sale.
