# Installation and configuration

## Install and run the standalone counter

Use Node 22 LTS and Windows PowerShell from the repository root.

```powershell
npm ci
npm run setup
node scripts/admin.cjs
npm start
```

Set the generated administrator password and TOTP secret in a private root .env or in Electron userData/.env before starting Electron. Use username **admin**, choose a store and register, and enter the current authenticator code. The first sign-in bootstraps the store's admin account. Create staff accounts under Admin → Employees. Existing standalone store files remain in Electron's userData folder. Leave COUNTER_STORE_URL unset for standalone mode.

`npm run dist:win` builds the unsigned Windows package in release/. To back up standalone data, close Electron and copy the whole userData directory. To restore, retain the current directory separately, restore the backup while Electron is closed, then verify receipts, open shifts and balances.

## Set up one store server

From the repository root, install dependencies with `npm ci`, then run `npm run generate:local`. For an Electron development counter, use `npm run setup` to generate both clients and build the UI. In PowerShell, use the following commands for a new store installation.

```powershell
Copy-Item apps/store-server/.env.example apps/store-server/.env
node scripts/admin.cjs
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Put the generated ADMIN_PASSWORD and ADMIN_TOTP_SECRET into the private store-server .env. Enroll the TOTP secret in an authenticator. Use the final random value as STORE_ACCESS_TOKEN. Keep these values private. Run `npm run start:store`. Use the first admin login to create individual staff accounts.

| Setting | Behavior |
| --- | --- |
| POS_STORE_ID | Stable store identifier such as store1. Use lowercase letters, digits or hyphens, starting with a letter. Startup binds the data directory to that store and rejects a different identity. |
| POS_REGISTER_COUNT | One to ten logical registers named R1 through R10. Each has a separate drawer and shift. Assign different active counters to different registers. |
| STORE_DATA_DIR | A dedicated directory on the server's own disk. Defaults to apps/store-server/data. The store-id file and the SQLite database named after the store belong together. Run one server process for this directory. Keep the database off shared drives. |
| STORE_HOST and STORE_PORT | Default to 127.0.0.1 and 41790. Use a protected HTTPS endpoint in front of the local server for LAN access. Restrict access to store devices. |
| POS_SEED_CATALOG | Defaults to true. First startup seeds 14 products with stock, including the example barcodes 01001, 02001 and 03001. Set false before creating a new database for an empty catalog. Restarting preserves existing data. |

Startup applies the versioned files under prisma/local/migrations, including store authority, receipt protections, the 008_sync delivery queue, 009_access grants and 010_allocations reservations, and replays existing ledger entries. Existing installations use the application's schema checks and backfill logic. Stop the server and back up its entire data directory before upgrading. Restore the directory with the server stopped and verify the last receipt, stock, open shifts and outstanding payments. The CLI's migration history is separate from databases upgraded by the built-in startup runner.

### One store server and two Electron counters

Use three computers on the same private network. Use the same project version on all three. The example below uses store ID `store1` and an example server address of `192.168.1.50`. Run commands from the repository root in PowerShell.

**Computer 1 — store server**

1. Follow the store installation above. In `apps/store-server/.env` set `POS_STORE_ID=store1`, `POS_REGISTER_COUNT=2` (or keep a higher count), `STORE_HOST=0.0.0.0` and `STORE_PORT=41790`. Keep the existing secret and data directory when upgrading.
2. Run `npm run start:store`. Restart an older running server so it returns the store identity header. Use the Wi-Fi or Ethernet IPv4 address shown at startup. Reserve that address on the router if possible.
3. For a private test network, allow inbound TCP 41790 only from the counter computers. HTTP sends credentials in clear text. Use an HTTPS endpoint with a trusted certificate for live use. Keep the port off the public internet.

**Computers 2 and 3 — counters**

On each computer, test the connection and install the app. Replace the sample IP with the server's actual address. Skip the copy command if you already have a counter environment file.

```powershell
Test-NetConnection 192.168.1.50 -Port 41790
npm ci
npm run setup
Copy-Item apps/counter/.env.example apps/counter/.env
```

Check that `TcpTestSucceeded` is true. Edit `apps/counter/.env` on each machine. For packaged Electron use the profile's `userData/.env`. Existing environment variables and the profile file take priority over development files.

```dotenv
COUNTER_STORE_ID=store1
COUNTER_STORE_URL=http://192.168.1.50:41790
COUNTER_ID=
STORE_ACCESS_TOKEN=replace-with-the-same-private-token-as-the-store-server
POS_PORT=41789
```

Leave `COUNTER_ID` empty to generate a unique UUID per machine. To assign one yourself, run `[guid]::NewGuid()` separately on each machine and set its value before first launch. Keep the same Electron profile and local `POS_PORT` so saved drafts and pending checkouts remain accessible. Keep `userData/counter-id` and `userData/counter-store` on their original device. A bound profile rejects a different store or device ID and requires the server URL. Never copy the server database or administrator secrets to a counter.

Run `npm run start:counter` on both machines. Sign in as admin on computer 2 and create staff accounts under **Admin → Employees**. Assign different registers. Use R1 on computer 2 and R2 on computer 3. Open each shift separately. Confirm **Store server** shows **Connected** on both. **Cloud sync** reports the store's own sync state. **Local only** means cloud sync is unconfigured and local sales can continue.

**Check recovery with a test cart**

1. Search for the same product on both counters. Sell one unit on R1. Check that R2 shows the lower stock after the next refresh.
2. Add an item on R2 and disconnect its network. After the next connection check, normal checkout becomes unavailable. Only previously allocated cash stock can be sold through the separate isolated flow. The cart stays in the Electron profile. LAN counters save drafts in SQLite and retain the browser copy for recovery. Pending checkouts exclude the manager PIN.
3. Reconnect R2. If the store process restarted, sign in again on R2. For an interrupted payment the counter checks the original operation for a receipt. If prompted, select **Retry same sale**. Do not charge the card again. A previously committed sale returns its original receipt.

Run `npm run test:ui:lan` for the automated Electron test using a temporary SQLite store and simulated network interruptions.

### Isolated cash checkout

Read [Isolated checkout and failed-device recovery](ISOLATED_CHECKOUT.md) before allocating stock. Open shifts and use **Allocations** as a manager. During a store LAN outage, choose **Allocated cash** for confirmed units only. Keep the counter profile intact. Never copy or roll back an allocation database.

### Counter SQLite setup and recovery

1. Upgrade the store server and both counters together. Run `npm ci` and `npm run setup` in a fresh development checkout. Restart the store server first. Each LAN counter needs its own profile on local storage.
2. Start Electron with `npm run start:counter` and sign in. The counter creates `userData/counter-cache/counter.db` automatically and loads the first catalog. On Windows, look under the application's folder in `%APPDATA%`. No separate database server, SQLite installation or database URL is required.
3. Look for **Product cache → Current** and the last successful check time. The register checks the store revision on refresh. A change downloads a complete catalog and replaces products and packs together in a SQLite transaction. An interrupted refresh leaves the previous version intact. The register marks data stale on disconnect, after a failed refresh or after 30 seconds without a successful check. The timestamp reflects verification against the store server, independently of cloud sync.
4. During an outage, a signed-in cashier can search products, look up exact barcodes, retain the open cart and view recent copies under **Transactions**. Cached quantities are historical. Editing a draft does not reserve inventory. The server validates normal sales. A separate isolated cash ticket can use confirmed allocations. Sign-in still requires a connection. After reconnecting, resolve any pending checkout using the same ID before starting another.

The database stores device identifiers and server origin, prices in cents, pack mappings, restriction flags, tax settings, last successful catalog verification, drafts per register, up to 100 recent receipt copies per register and unconfirmed checkout operations. The database excludes the store access token. Keep the same local port and profile for browser recovery. Never share or reset this folder while a payment is unresolved.

**Storage and packaging limitations**

- The Electron main process uses Prisma's existing packaged SQLite engine with parameterized SQL against a separate file. The counter SQL migration uses SQLite `user_version`. The build includes the migration and the generated Prisma engine with ASAR disabled. Do not point the store migration CLI at the cache. Legacy standalone mode continues to use its own authoritative database.
- On Windows the app creates a private cache folder and uses `whoami.exe` and `icacls.exe` to grant the current Windows user inheritable access and remove inherited permissions. On Unix the directory mode is 0700 and the file mode is 0600. Permission setup failures prevent startup. These controls do not encrypt data. Use a dedicated OS account and protect the entire profile, which includes browser storage and customer information.
- Catalog transfers are full snapshots when the ledger revision changes. Measure network and disk load with your actual catalog and counter count. Name searches support substring matching, which can scan rows. Exact barcodes, product and receipt IDs, and product names have indexes.
- `PendingOperation` reserves optional allocation ID and version columns. Today it records an unresolved server request. It grants no stock and never processes a payment automatically. Counter migration 002_allocations adds LocalAllocation, IsolatedReceipt and IsolatedOutbox. These records are independent of the 100-copy cache limit.

Run `node --test test/cache.test.cjs test/lan.test.cjs` for SQLite and LAN checks. These tests use temporary directories.

### Pack sales and labels

Under **Products → Edit**, enter a unique numeric suffix, a unit price and a barcode for each pack. New products start with single, 6-pack and 12-pack rows. Use **Add pack** or remove a row to customize them. A blank price uses unit price times units. A filled price applies to the entire pack.

In **Current sale**, select the pack, adjust quantity or remove the line. The counter combines matching lines and checks the total units across packs. Verify age only after checking ID. Under **Products**, select one or more products and open **Print labels**. Choose shelf (2 × 1.2 in), small (1.5 × 1 in) or large (3 × 2 in), copies and pack selection. Toggle name, price, barcode and size. The preview uses Code 39 for supported uppercase codes and Code 128 for lowercase codes. Use actual size in the print dialog and test the printed barcode with your scanner.

The store handles authorization, price and tax calculation, stock and customer balances. Local checkout can continue when the internet is down. If the store server is unreachable, the counter retains the normal ticket and offers a separate cash-only flow for previously allocated stock. Card approvals still depend on the external terminal. Standalone installations keep their existing data separately.

## Store API examples

The following PowerShell example assumes a newly seeded development store, an unused R1 and the store token supplied privately in the shell environment. Place the administrator password in the shell's ADMIN_PASSWORD variable for this example. Use the current authenticator code. Each client retains its returned counter ID and uses a separate staff cookie session. Electron handles these details automatically.

```powershell
$origin = 'http://127.0.0.1:41790'
$headers = @{ 'X-POS-Session' = $env:STORE_ACCESS_TOKEN }
$device = Invoke-RestMethod "$origin/api/counters" -Method Post -Headers $headers -ContentType 'application/json' -Body '{}'
$headers['X-Counter-ID'] = $device.id
$login = @{ store='store1'; register='R1'; username='admin'; password=$env:ADMIN_PASSWORD; code=(Read-Host 'TOTP code') }
Invoke-RestMethod "$origin/api/login" -Method Post -Headers $headers -SessionVariable staff -ContentType 'application/json' -Body ($login | ConvertTo-Json)
$base = "$origin/api/store1/R1"
$api = @{ Headers=$headers; WebSession=$staff; ContentType='application/json' }
Invoke-RestMethod "$base/products?q=bourbon&limit=10" @api
$pack = Invoke-RestMethod "$base/barcode/01001" @api

function Invoke-StoreCommand($kind, $data, $operationId) {
  $request = @{ id=$operationId; data=$data } | ConvertTo-Json -Depth 8
  Invoke-RestMethod "$base/action/$kind" @api -Method Post -Body $request
}
Invoke-StoreCommand open @{ opening=5000 } ([guid]::NewGuid().ToString())
$cart = @{ items=@(@{ id=$pack.id; barcode=$pack.barcode; qty=1 }) }
$quote = Invoke-RestMethod "$base/quote" @api -Method Post -Body ($cart | ConvertTo-Json -Depth 6)
$checkoutId = [guid]::NewGuid().ToString()
$order = $cart + @{ method='Cash'; received=4000; expectedTotal=$quote.total; ageVerified=$true }
$sale = Invoke-StoreCommand sale $order $checkoutId
Invoke-RestMethod "$base/receipts/$($sale.id)" @api
```

Use ageVerified only after the cashier checks ID. Prices, tax amounts, tender amounts and floats use integer cents. The server calculates the quote from stored products and settings and recalculates at checkout. Reuse the exact checkout ID and data for retries. After a lost response, GET /completed/{operationId} returns the original receipt or null. A conflicting request using a committed ID returns HTTP 409. Register a known UUID again with POST /api/counters and a JSON body containing id to recover the same registration.

All paths below are relative to /api/{store}/{register}. Send POST /action/{kind} as a JSON object containing a fresh UUID in id and the command fields in data. Errors use a JSON error string. Invalid input returns 400, expired staff sessions return 401, access violations return 403 and missing resources return 404.

| Endpoint | Required input or result |
| --- | --- |
| GET /products and /barcode/{code} | Search names or exact barcodes. Optional category, hidden, limit and offset. Exact pack lookup includes unit count and price. |
| POST /action/product | Manager or admin. Supply name, group, code (numeric suffix), price and stock. Optional packs contain barcode, units and price. To edit, include the product id, previousStock and all current fields. Set hidden to true to retire it. |
| POST /action/stock | Supply product id, signed delta in individual units and reason such as Delivery or Breakage. GET /history/{productId} returns movements. |
| GET /shift and POST /action/open, /action/payout, /action/close | Read the active shift, open with opening, pay out with amount and reason as manager or admin, and reconcile with counted. |
| POST /action/customer and GET /customers/{phone} | Register a name and phone. Use edit=true to update an existing profile. GET /customer/{phone} returns paged purchase and point history. |
| POST /action/points and /action/redeem | Authorized staff can adjust a phone's balance with signed delta and reason. Redeem with phone and reward ID in reward. Attach phone to a sale to accrue points. |
| POST /action/hold, GET /holds, POST /action/discard | Save a cart, list held tickets for the register or discard by id. Include holdId in a sale to consume the ticket. |
| POST /quote, POST /action/sale and GET /receipts/{saleId} | Quote a cart, commit the sale and retrieve its historical receipt. GET /sales lists receipts. |

The store writes stock changes, payment records, receipt, loyalty effects, command metadata, audit event and sync outbox inside the sale transaction. Pending events have a null acknowledgedAt and are indexed by acknowledgment and sequence. Cloud delivery is a separate milestone. Run `npm test -w @cellar/store-server` for the SQLite and HTTP integration suite.

## POS authentication and recovery

See [Accounts and recovery](ACCESS_CONTROL.md) for individual account setup, store and role permissions, MFA enrollment and reset, offline sign-in, employee revocation, cash refunds and audit records. After upgrading, review the employee list. Cashiers and managers need administrator renewal every 30 days. Remove ADMIN_PASSWORD after bootstrap and keep the authenticator secret private.

## Run the cloud API and head office locally

For Neon, use the [private configuration and connection check](NEON.md). If you already ran `npm run cloud:prepare`, preserve the generated tokens and skip manual token generation below.

The cloud API is the only running service that connects to the reporting databases. Each store has its own PostgreSQL database and ingestion token. The API selects the connection from the authenticated token and verifies the database binding. Dashboard users sign in with individual accounts. Reserve CLOUD_REPORT_TOKEN for trusted server integrations with access to all configured stores. Keep all database URLs and ingestion tokens out of Electron, React, Vite settings, the repository root environment file and local POS configuration.

### Provision a store

1. In an authorized administrative environment, create a separate empty PostgreSQL database for the new store. For local PostgreSQL an administrator can run `createdb store1`. With Neon, obtain the database URL for an existing or newly authorized database. The application does not create Neon resources.
2. From the project root run `npm ci` and `npm run generate:cloud`. Copy `apps/cloud-api/.env.example` to `apps/cloud-api/.env` on the cloud host. The template maps five store IDs to individual URL and token variables. Remove unused mappings when testing fewer stores. For an empty dashboard use `CLOUD_STORES_JSON={}`. Direct JSON entries containing `url` and `token` remain supported.
3. Supply a different database URL for each mapped store, including the database name, username and URL-encoded password. Remote connections must specify `sslmode=require` and use the public schema. Generate six independent random secrets for five stores and reporting. For each secret run `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` in a private terminal. Set the five token variables and `CLOUD_REPORT_TOKEN`. Give each store server only its own ingestion token. Keep this separate from its LAN access token.
4. Verify the target database before running `npm run cloud:init -- store1`. The command applies pending Prisma migrations to the selected existing database, checks legacy data and records the permanent store binding. For a pooled runtime connection set `CLOUD_MIGRATION_URL` to the corresponding direct connection for this invocation. Clear or replace that variable before provisioning another store. The command rejects a mismatched migration destination. Use the database owner for provisioning. The runtime role needs read access to StoreBinding and read/insert access to SyncEvent, ReportingEvent, InventoryMovement, ShiftClose and SyncAudit, plus sequence usage for audit IDs and read/insert/update on StoreSnapshot (migration 005_dashboard). It does not need to change the binding.
5. Repeat for store2 through store5. Back up any existing database before an upgrade. Startup never runs migrations. To add more stores, add another mapping and unique credentials, provision it, then restart the API.
6. In a private terminal on the API machine, create accounts for the configured IDs. The commands print a random password once. Save it in a password manager. Use a comma-separated list without spaces for an office account and one ID for a store account.

```sh
npm run dashboard:user -- alex office store1,store2,store3,store4,store5
npm run dashboard:user -- pat store store1
```

7. Run `npm run build` then `npm run start:cloud`. Open http://127.0.0.1:41800 and sign in. For development, keep the cloud API running and run `npm run start:head-office` in a second terminal. Open http://127.0.0.1:41801. The Vite proxy forwards API requests. With an empty mapping use `npm run dashboard:user -- demo office` to try the empty view.
8. Protect the ignored `apps/cloud-api/.dashboard-users.json` file with the service account's filesystem permissions. It contains scrypt hashes and access grants. To revoke a user, remove their object from the array and restart the API. To rotate a password, recreate the removed account. All account edits require a restart. Sessions expire after eight hours or a restart and are held in one API process. Use HTTPS for all remote access. Never put tokens, passwords or database URLs in Vite variables.

Sales, receipt summaries and closed shifts use the selected inclusive UTC dates (last seven calendar days initially). The dashboard refreshes every 30 seconds. A stale store still contributes its recorded sales. An inaccessible database is excluded and flagged. Low stock and pending events are the latest reported values, independent of the date filter. A disconnected store cannot tell the cloud its current queue depth. Last sync is the cloud receipt time of the status update. Last upload is the store's last successful event delivery. Older sales may show the operation ID and no tax breakdown. Full receipt details remain local.

Run `npm test -w @cellar/head-office` for HTTP access and aggregation tests, `npm run test:ui:office` after building for the Electron browser smoke test, and `npm run test:postgres` for the disposable database scenario.

See [the cloud sync contract](../reference/API_DOCUMENTATION.md#cloud-synchronization) for event fields, retries and status checks. To enable automatic delivery and approved downloads, set SYNC_CLOUD_URL and SYNC_STORE_TOKEN only in the store-server environment. Restart the store service. These settings are optional. Existing stores queue eligible sales, shift closes and movement events until a cloud connection is configured. See [Sync protocol and recovery](../reference/SYNC_PROTOCOL.md) for migration order, administrator approvals, receipt preservation, retry behavior and conflict resolution. The desktop PostgreSQL exporter was removed. The legacy administrator recovery helper reads `.env.restore` or `LEGACY_RESTORE_ENV` outside the counter app.

### Test with disposable PostgreSQL

Run `npm run test:postgres` after generating both Prisma clients. The test starts a password-protected temporary cluster on loopback, migrates five databases, tests isolation, concurrent deliveries, offline checkout, restart recovery, approved updates and full replay, then stops and removes the cluster. It does not use configured cloud connections. On Windows the default binary folder is `C:\Program Files\PostgreSQL\19\bin`. Set `PG_BIN` to the directory containing initdb, pg_ctl and createdb for other installations. On Unix use a non-root account with those programs on PATH or set PG_BIN. The usual `npm test` suite does not require PostgreSQL.

