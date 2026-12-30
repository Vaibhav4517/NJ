# Two-laptop purchasing drill

Use a disposable Windows user profile and a fresh test checkout on each laptop. Do not copy real .env files, SQLite files, production tokens or customer data. Use test-only credentials. Keep SMTP_ENABLED=false and remove SYNC_CLOUD_URL and SYNC_STORE_TOKEN for the LAN-only exercise.

1. On both computers run `npm ci` and `npm run setup` with Electron closed. Follow [store setup](operations/SETUP.md) to create private test settings. Set POS_STORE_ID=store1 and POS_REGISTER_COUNT=10 on laptop A. Use a new empty STORE_DATA_DIR on A's internal disk. Set STORE_HOST=0.0.0.0 and STORE_PORT=41790. Permit TCP 41790 only on the private LAN and only from the test machines.
2. Run `npm run start:store` on A. In each apps/counter/.env set COUNTER_STORE_ID=store1 and copy only the test STORE_ACCESS_TOKEN. Use COUNTER_STORE_URL=http://127.0.0.1:41790 on A. On B use A's private IPv4 address from ipconfig instead of 127.0.0.1. Let each counter generate its own ID. Start `npm run start:counter` separately. Use individual test manager accounts on R1 and R2.
3. Create a vendor and order 10 cases of 12. Approve and open the same revision on both laptops. Confirm 8 cases simultaneously. One must succeed. The second should refresh. Verify +96 units and two cases remaining. Receive both. Compare stock history and GRNs. Try one damaged unit on a separate order.
4. Verify a $1,000 invoice. Race two $600 payments. Only one should post. Issue a $400 check and verify the remaining accounting balance is $400 and available balance zero. Bounce and verify $400 is available again. Pay by cash in an open shift and verify the drawer report. Try reversing in that same shift.
5. Disable WAN while preserving the LAN. Repeat with an email queued. Isolate B from A. Confirm the counter blocks posting and preserves lines. Reconnect, refresh, and retry uncertain submissions with their original command. Never connect these test transactions to production.

## Simulated registers

Run on laptop B or A from the test checkout. This command creates a fresh temporary SQLite store on the computer running it. It does not send load to the other laptop. It measures concurrent in-process register commands, including reads, approvals setup, racing receipts and payments and normal checkout. It excludes HTTP, login, printing and WAN latency.

```powershell
npm run test:purchasing -- 2
npm run test:purchasing -- 5
npm run test:purchasing -- 10
npm run test:purchasing -- 10 --full
```

The full fixture creates 100 vendors, 10,000 products, 1,000 prior POs, 5,000 prior bills, historical payments and opening movements. Commands print sample counts, milliseconds, CPU milliseconds, resident bytes, conflicts, errors and reconciliation checks. The tiny measured burst is a correctness exercise, not a throughput guarantee.

| Registers | Catalog | Calls | p50 ms | p95 ms | Expected conflicts | CPU ms | RSS bytes |
|---|---|---|---|---|---|---|---|
|2|14|10|18.7|83.1|2|217|69701632|
|5|14|25|29.2|158.0|8|421|70688768|
|10|14|50|46.0|250.3|18|671|74735616|
|10|10000|50|29.0|201.9|18|452|117194752|

All four local runs reported zero unexpected failures, locking errors, duplicate excess ledger records, inventory mismatches and balance mismatches. The physical two-laptop drill remains unverified.

## Regression commands

Run npm test, npm run build, npm run test:restore, npm run test:ui and npm run test:ui:lan. The UI tests create throwaway profiles. Clear the inherited ELECTRON_RUN_AS_NODE flag if running in an IDE shell. For test:postgres set PG_BIN to the local PostgreSQL bin directory. It uses temporary loopback databases. Do not enable external SMTP or banking services.
