# POS backup and recovery runbook

## Pilot targets

RPO is the maximum intended loss of recent data. RTO is the time from declaring an incident to verified service. These are pilot objectives to measure, not guarantees.

| Asset | RPO goal | RTO goal | Conditions |
| --- | --- | --- | --- |
| Local store | 10 minutes | 60 minutes | A verified copy is accessible. Investigating missing ledger entries or disputed allocations can take longer. |
| Counter | 10 minutes while reachable | 30 minutes for a fresh lane | Offline loss exposure lasts from the last surviving copy until successful delivery or independent backup. No finite RPO if both links fail. |
| Each cloud database | 75 minutes for cloud-only records | 2 hours per store | Retained store events can be replayed. Approvals and audit records created after the dump require separate evidence. |
| Settings and credentials | 24 hours plus an immediate backup on each change | 30 minutes | Separate working key escrow and trusted configuration inventory are available. |

## Install one worker per host

1. Install the project dependencies and run `npm run generate:local` from the project root. Stop running POS processes first if Windows has locked the Prisma engine. Run the worker separately from Electron and the store server under a trusted account. For counters use the same Windows account that owns the private cache. Never open a remote SQLite file over a network share.
2. Copy the relevant template into a protected file outside Git. Use [store](../../scripts/ops.store.example.json) on each store server, [counter](../../scripts/ops.counter.example.json) on each device and [cloud](../../scripts/ops.cloud.example.json) on a trusted backup host. Set absolute paths, actual store IDs, unique job names and real counter UUIDs from the device's counter-id file. Check the configured source files exist. Include one config job per required file. A cloud dashboard account file only exists after account creation. Remove irrelevant jobs. For standalone mode use a store job per SQLite file. The counter template is for LAN counters.
3. Keep work on a private, encrypted local disk. It temporarily contains plaintext. Restrict filesystem access to the worker and recovery operators, including inherited Windows ACLs. Use a separate local volume for encrypted archives. Set offsite to an independently backed, access-controlled remote filesystem or mounted vault. Pre-provision the share and verify its identity before starting. A local or disconnected mount point does not prove remote protection. No remote account is provisioned by these scripts. Keep the off-site repository versioned or immutable against deletion by a compromised worker.
4. Use the organization's secret manager or a protected environment file outside the application and backup source paths. Set POS_OPS_CONFIG and optionally POS_OPS_ENV. The environment file uses dotenv syntax. The worker never reads application .env files for its own credentials automatically.

| Variable | Purpose |
| --- | --- |
| POS_BACKUP_KEY | Exactly 32 random bytes encoded as 64 hexadecimal characters. Use a distinct key per host. |
| STORE_ACCESS_TOKEN | Store probe only. Match the service's local access token. |
| CLOUD_REPORT_TOKEN | Trusted cloud probe only. Keep this all-store token off counters and store hosts. |
| BACKUP_STORE1_URL through BACKUP_STORE5_URL | One direct PostgreSQL connection per store, with URL-encoded credentials and sslmode=require outside loopback. Use an account allowed to read all required tables and sequences. |
| PG_BIN | Directory containing compatible pg_dump, pg_restore and psql. Windows defaults to PostgreSQL 19 under Program Files. |
| POS_ALERT_WEBHOOK | Optional approved HTTPS URL accepting JSON alerts. Without it, alerts go to local logs. |
| POS_RESTORE_URL | Only during a cloud restore. A fresh database with a simple alphanumeric, hyphen or underscore name. |
| POS_RECOVERY_ORIGIN and POS_RECOVERY_TOKEN | Only during a deliberate replay. Use an HTTPS origin or loopback HTTP. See replay directions below. |

Generate a key in a private terminal with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Escrow it in a separate recovery vault before use. Keep the key history with effective dates and a copy of the job definitions. Archives authenticate job name, type, store and counter identity. Restore with the original definitions and key. Never include the backup key, webhook or recovery environment in a config job. If a key is compromised, rotate service credentials and the backup key, issue a fresh backup and retain controlled access to old keys for the retention period. Losing the last key makes the archives unreadable.

### PowerShell startup

```powershell
$env:POS_OPS_CONFIG = 'D:\CellarOps\store.json'
$env:POS_OPS_ENV = 'D:\CellarOps\ops.env'
npm run backup
npm run monitor
npm run ops
```

The first command after configuration makes an immediate backup of all jobs. To select one use `npm run backup -- store1`. Confirm successful counts, an independent off-site copy, and a test restore before relying on the schedule. Monitoring exits nonzero on alerts. The long-running worker checks due times every minute after each job completes, starts overdue jobs after restart and checks health every minute. Jobs run independently. Use only one worker per configuration. Do not overlap manual invocations with scheduled jobs.

For unattended Windows use Task Scheduler with an **At startup** trigger, a dedicated account with access to the paths and network share, the full path to node.exe, arguments `scripts/ops.cjs watch` and the project root as **Start in**. Supply the two path variables to that account, enable automatic restart on failure, disable the task duration limit and select **Do not start a new instance**. On a counter where the profile is available only at login, use **At log on** and start the worker before trading. Monitor the worker process and its JSON monitor heartbeat from a separate system. A stopped worker cannot alert on its own failure.

## Snapshot and retention behavior

- SQLite uses VACUUM INTO from a live connection. This includes committed WAL data and avoids copying a changing .db file. The worker checks database integrity, foreign keys, identity and relevant record counts before encrypting and after decryption. Tables include outbox bodies, acknowledgments, allocation balances, sessions, security events, terminal attempts, receipts and drafts. Separate databases are not captured at one coordinated instant.
- Each cloud job verifies StoreBinding, uses a PostgreSQL custom-format logical dump, and checks the archive listing. The five snapshots have independent timestamps. Database roles, grants, project settings, provider credentials and infrastructure are outside these dumps. Export and escrow those definitions separately.
- Config jobs back up one file each. Replace configuration atomically or pause editing during backup. Include store and device settings, authenticator seeds in the protected server settings, cloud environment and dashboard hashes. Track counter ID and assigned lane in the asset inventory. Keep a separate copy of deployment versions, certificates, DNS settings and any externally stored secrets. Take a new config backup after every account or secret change.
- Compression and AES-256-GCM encryption happen locally. Only encrypted .posbak files are published. The worker compares SHA-256 copies before renaming a partial file. Never restore a partial file. A failed off-site copy leaves the local backup available. The worker retries the newest local copy while the remote destination is behind. Check for failed uploads, abandoned work directories after an abrupt stop and incomplete partial files.
- Store and counter examples use five-minute jobs and retain the newest 288 local and 2,016 off-site files per job. Cloud examples use hourly jobs with 24 local and 168 off-site copies. Daily configuration jobs retain the configured counts. Retention is by count, including manual runs. Adjust capacity using actual compressed database size, time to snapshot and number of devices. Budget extra local space for the full plaintext snapshot plus its encrypted archive. Only matching archive names in the job's directories are pruned. Take independent longer-lived recovery points under your retention policy.

## Monitoring and escalation

The store exposes GET /api/health with the service's X-POS-Session header. GET /api/{store}/{register}/sync remains available to signed-in staff. The cloud exposes GET /api/health for liveness and GET /api/health/detail with the reporting bearer token for database checks. Detailed probes return HTTP 503 on a failed database or disk probe and retain individual store results. A 200 response can still contain stale data, so inspect the worker alerts. No database URLs or raw exception messages are required in monitoring.

Collect JSON output from the services and worker. The worker writes alerts to work/alerts.jsonl and optionally sends JSON over HTTPS. Each alert contains time, service, event, source and code. Repeated notifications of the same condition are suppressed for 30 minutes in that worker. Monitor stdout for notification or file failures. Rotate and restrict these logs externally.

| Alert or signal | Pilot response |
| --- | --- |
| UNCONFIRMED_PAYMENT | A checkout has exceeded the stale threshold. Check the original operation ID and terminal outcome before retrying. Never initiate another charge to clear this warning. |
| REVIEW_REQUIRED on a counter | Inspect sealed transfers and disputed receipts in Allocations. Check the source operation before releasing units. |
| STALE_SYNC or STALE_COUNTER_SYNC | Check connectivity, clock, upload queue and last contact. Defaults to five minutes. A recent heartbeat with no pending sales is healthy. A pending queue with no recent upload also triggers a warning. Compare issued grants before allowing a replacement. |
| SYNC_PAUSED, SYNC_NOT_CONFIGURED or REVIEW_REQUIRED | Verify pause intent and environment, inspect pending updates and reconcile conflicts. Never discard events to clear an alarm. |
| BACKUP_FAILED, BACKUP_OVERDUE or BACKUP_UNAVAILABLE | Verify the source, privileges, tool versions, escrow key, capacity and remote mount. Run a manual backup once the fault is corrected and verify an independent restore. Overdue threshold is the interval plus two minutes. |
| LOW_DISK | Default below 2,048 MiB. Increase capacity or safely move verified encrypted archives. Never delete SQLite journals, WAL, pending rows or the live database. Raise the threshold for larger catalogs. |
| REPEATED_ERRORS or REPEATED_SYNC_ERRORS | Three HTTP 5xx responses within five minutes or three consecutive transfer failures by default. Inspect API and sync logs, including retryAt, authentication and migrations. |
| HEALTH_UNREACHABLE, DATABASE_UNAVAILABLE, MISSING_STORE or missing worker heartbeat | Check each machine and the expected store list. Escalate to the on-call operator. Confirm an independent monitor can detect a powered-off worker. |

Cloud free space is measured on the API machine. Configure separate provider-side storage, quota and database availability alerts for each managed PostgreSQL database. The worker cannot see an unreachable device's latest unsent receipts. Missing status warrants physical checks.

## Incident checklist

Stop affected checkouts and the affected backup schedule. Fence the previous writer and prevent automatic restart. Preserve the original disk, WAL and sidecars, device profiles, logs, terminal records and all candidate archives. Identify the latest trusted point and compare it to the last shift close, receipts and pending delivery IDs. Use an isolated recovery network and the matching software version. Recover into a new directory with an existing protected parent, or a new empty database. The commands below use illustrative archive filenames. Pass the actual file from the job directory and the original job name.

### Replacement store server

1. Stop all store writers, including counters that might still be selling isolated stock. Quarantine all outstanding allocations. Retrieve the matching job definitions, key version, service credentials and server settings.
2. Run the following in the project root with the recovery environment configured.

```powershell
npm run restore -- store1-settings "E:\Vault\settings.posbak" "D:\Recovery\settings"
npm run restore -- store1 "E:\Vault\store1.posbak" "D:\Recovery\store1"
```

3. The first output is recovered-config. Inspect it privately and install it under the intended filename with restricted ACLs. Verify POS_STORE_ID, STORE_DATA_DIR, register count, TLS termination, port, access token and administrator MFA seeds. The second output includes store1.db and store-id. Keep cloud sync disabled and external traffic blocked during initial validation. Confirm returned counts, ledger continuity, receipt snapshots, inventory, staff changes, open shifts, unresolved terminal attempts, outstanding grants and SyncDelivery IDs. Start only one replacement store service using the restored directory.
4. A recent cloud summary is insufficient to regenerate the complete local ledger. Reconcile every counter, including newly created or transferred grants since the backup. A restored server may believe reserved units are free. **Do not reopen until every outstanding grant and any missing sales are accounted for.** Investigate gaps using newer intact copies, printed receipts, terminal reports and supervised stock and cash reconciliation. Do not manually create duplicate sales or change event IDs.
5. Reapply revocations or account changes made after the backup. Rotate exposed credentials and re-enroll compromised MFA seeds. Restore the correct store cloud origin and token, restart and verify the sync queue drains. Retries retain original IDs. Confirm the health response, a pilot transaction and a new verified backup. Repoint counters only after the previous server is fenced.

### Replacement or lost counter

1. Freeze the missing installation in the manager's Allocations screen. Preserve its outstanding stock. A freeze cannot notify a disconnected device. Do not auto-reclaim stock or boot a stale counter image.
2. Recover the old database for evidence and reconciliation only.

```powershell
npm run restore -- store1-r1 "E:\Vault\device.posbak" "D:\Recovery\R1-evidence"
```

3. The output is counter-evidence.db. Review LocalAllocation, IsolatedReceipt, IsolatedOutbox, PendingOperation, Draft and ReceiptCopy. Compare unconfirmed online requests with the server's completed operation IDs and external terminal status. A sealed transfer needs a separate check against AllocationAction. Never retry the card charge based on a missing receipt.
4. If the store still has the original installation, shift, operator and grant records, set POS_RECOVERY_ORIGIN to that trusted store API and POS_RECOVERY_TOKEN to its store access token in the recovery process. Use `npm run replay -- store1-r1 "E:\Vault\device.posbak"`. This submits original isolated receipt envelopes only. A frozen device or closed shift can require manager review. Resolve the original receipts, verify amounts, and record cash variance before release. A replay that reports review returns a nonzero exit code. Clear the recovery variables afterward.
5. Restore the settings job to a separate protected directory if needed. Provision the replacement with a **fresh** Electron profile, a new counter UUID and the correct store origin. Do not install the old installation secret, counter-id, local balances or browser profile. Rebuild the catalog from the server, verify lane ownership and request new allocations only from confirmed free stock. Follow [failed-device recovery](ISOLATED_CHECKOUT.md) for frozen reservations and destruction evidence.

**If the only copy of an offline sale was on a lost device, it cannot be recovered electronically.** Cloud sync and the store have no record of it. An allocation can bound exposure but does not establish how many units were sold. Preserve printed evidence, count stock, reconcile cash, document discrepancies and use approved adjustment procedures. Do not invent a receipt or release an unknown reservation. A recovered device must remain quarantined until all late receipts have been reviewed.

### Cloud database recovery

1. Stop writes for the affected mapping. Keep store checkout running against its local authority and pause that store's sync worker. Retain the previous cloud database. Choose a trusted dump for exactly one store. Provision an empty database separately under the intended recovery account. Decryption authenticates the archive, but a PostgreSQL dump should only be restored from a trusted source.
2. Set POS_RESTORE_URL privately to the fresh direct connection. Run `npm run restore -- cloud-store1 "E:\Vault\cloud-store1.posbak" new-database`. The tool refuses a nonempty target, uses a single PostgreSQL restore transaction, checks StoreBinding and returns reporting and journal counts. Clear POS_RESTORE_URL afterward. Restore the correct runtime grants separately. Check schema migrations, event IDs, sales sums, shifts, stock movements, audit counts and outstanding approved updates before switching the store's mapping.
3. Restart the cloud API with the verified mapping. A restored database may be missing events the local outbox already acknowledged. On the trusted store host take a current store backup. Set POS_RECOVERY_ORIGIN to the cloud API and POS_RECOVERY_TOKEN to that store's sync bearer token. Run `npm run replay -- store1 "E:\Vault\current-store1.posbak"`. This sends retained SyncDelivery rows in sequence and position order, including previously acknowledged events. It checks acknowledgment IDs and store identity. Conflicts halt replay. Rerunning is safe against the same receiver. It does not reset the live queue. Clear the recovery variables.
4. Restore cloud-only records from independent evidence. In particular, compare approved-update cursors with the store's received updates before permitting new approvals. Replaying sales cannot recover lost approval history. Resume sync after resolving gaps, check the latest store heartbeat and dashboard totals, and take a fresh backup. Repeat independently for store2 through store5 as needed.

### Drills

Run `npm run test:restore`, `node --test test/monitor.test.cjs` and `npm run test:postgres` against disposable test data. See [the drill record](../verification/RESTORE_DRILL.md). Repeat a supervised restore monthly, after migrations and after key changes. Record snapshot time, restore duration, inventory totals, receipt counts, unresolved event IDs, reconciliation decisions and operator approval.
