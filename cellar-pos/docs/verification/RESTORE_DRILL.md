# Restore drill | 28 December 2026

Ran on Windows using temporary SQLite files, a disposable loopback PostgreSQL cluster, generated test credentials and temporary encryption keys. A second directory simulated the off-site repository. No production data, Neon resources or external notification services were used.

## Results

| Check | Observed result |
| --- | --- |
| Live store with WAL | Recovered one product, six units, one sale and one receipt. A subsequent three-unit delivery on the source did not affect the restore. Product name, replayed stock, inventory and receipt matched the snapshot. |
| Store queue | All three pending delivery records matched, including IDs and payloads. A test receiver accepted all three and recognized all three on replay. |
| Counter evidence | Recovered one isolated receipt, one pending upload, three reserved units and zero uncertain online payments. Compared allocation, receipt, outbox, pending-operation and product rows. The restored copy stayed quarantined. |
| Counter replay | Two submissions of the same recovered receipt for a frozen device and closed shift both required review. Manager reconciliation preserved the original receipt and the test verified sale and movement counts. |
| Configuration and retention | Recovered a generated secret. Three snapshots with a two-copy limit left two local and two simulated remote copies. Another job's archive remained intact. |
| Restore safeguards | Rejected a wrong store, altered authentication tag, existing SQLite destination and nonempty PostgreSQL target. |
| Monitoring | Exercised authenticated probes, due-job suppression, failed publication and catch-up, stale sync, database outage, missing source, unresolved payment and review alerts. Low disk and repeated errors used synthetic threshold inputs. |

## PostgreSQL

Restored each encrypted dump into a new database. Store binding, every reporting and sync event row and the inventory movement count matched the source.

| Store | Reporting rows | Sync events |
| --- | ---: | ---: |
| store1 | 1 | 3 |
| store2 | 1 | 1 |
| store3 | 3 | 8 |
| store4 | 1 | 1 |
| store5 | 2 | 2 |

## Reproduce and follow up

Run `npm run test:restore`, `node --test test/monitor.test.cjs` and `npm run test:postgres` with generated Prisma clients and compatible PostgreSQL binaries. All 27 tests in `npm test` passed. PostgreSQL runs separately.

Measure recovery times with production-sized data including key retrieval, allocation reconciliation and cutover. Verify actual remote vault access from replacement hardware, immutable retention, reboot scheduling, disk exhaustion behavior, provider permissions and alert delivery. This drill did not establish the proposed RPO or RTO. A sale that never reached a surviving system cannot be recovered from these archives.
