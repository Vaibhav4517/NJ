# Cellar Counter

An Electron retail register, an Express store server, an Express reporting API and a React head-office dashboard. The existing Windows counter can still run standalone. It can also use a store server for checkout, without an internet or cloud dependency.

## Repository layout

| Path | Purpose |
| --- | --- |
| apps/counter | Electron main process, printer bridge, React register and loopback API proxy for LAN mode |
| apps/store-server | Express POS API, staff sessions, store SQLite, checkout and operational projections |
| apps/cloud-api | Express sale ingestion and per-store reporting backed by Prisma PostgreSQL |
| apps/head-office | React sales report with store totals and time of last received event |
| packages/shared | Validation, constants, pricing, inventory and tender rules |
| prisma/local | Store SQLite schema and migration history, also used by standalone counters |
| prisma/cloud | PostgreSQL schema and migrations for the legacy ledger and sales reporting |
| test and scripts | Domain, SQLite, HTTP, Electron and packaged smoke tests, bootstrap and legacy recovery helpers |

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

Startup applies the versioned files under prisma/local/migrations, including the generated 006_store_authority migration, and replays existing ledger entries. Existing installations use the application's schema checks and backfill logic. Stop the server and back up its entire data directory before upgrading. Restore the directory with the server stopped and verify the last receipt, stock, open shifts and outstanding payments. The CLI's migration history is separate from databases upgraded by the built-in startup runner.

In each counter's userData/.env or the root development .env, set COUNTER_STORE_URL to the store API origin and STORE_ACCESS_TOKEN to the store's token. Use http://127.0.0.1:41790 for same-machine development. Run `npm run start:counter`. Electron creates a UUID in its own userData/counter-id file and registers it on login. Preserve this file on restart and give each device its own profile. A counter identifies a device. A register identifies the drawer selected at login. The current shared-token enrollment assumes trusted store devices.

The store handles authorization, price and tax calculation, stock and customer balances. Local checkout can continue when the internet is down. If the store server is unreachable, the counter retains the ticket and cannot commit another sale until it reconnects. Card approvals still depend on the external terminal. Standalone installations keep their existing data separately.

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

## Run the cloud API and head office locally

Copy apps/cloud-api/.env.example to apps/cloud-api/.env. Set CLOUD_REPORT_TOKEN to a private value of at least 32 characters and leave CLOUD_STORES_JSON={} to run without any PostgreSQL connection. Then run `npm run start:cloud` and open http://127.0.0.1:41800 after building. For Vite development, run `npm run start:head-office` and open http://127.0.0.1:41801. Its development server proxies /api to the cloud API. Set CLOUD_PORT in both environments when using a different API port.

When testing with a disposable PostgreSQL instance, map each store ID in CLOUD_STORES_JSON to an object with its own url and token. Apply prisma/cloud migrations explicitly to that disposable database before ingestion. No PostgreSQL migration runs at startup. The sales ingestion endpoint accepts a bearer store token and one record with id, register, occurredAt (UTC ISO timestamp) and totalCents at POST /api/v1/stores/{store}/sales. Retries with the same ID and payload return the existing acknowledgment. GET /api/v1/report/sales uses the report token and returns aggregate totals and last receipt time for each configured store. The dashboard accepts the report token at runtime and keeps it in React memory.

The new ingestion endpoint is available for integration. A store-to-cloud delivery worker, durable acknowledgment cursors, and production head-office identities are later milestones. The existing optional desktop ledger exporter is a separate legacy path and remains off by default.

## Commands

Install once with `npm ci`. Use `npm run generate` for both Prisma clients or `npm run generate:local` and `npm run generate:cloud` separately. Prisma lives at the repository root and generates into generated/store-sqlite and generated/cloud-api. Component scripts below are run from the root.

| Component | Build | Start | Test |
| --- | --- | --- | --- |
| Counter | npm run build -w @cellar/counter | npm run start:counter | npm run test:ui |
| Store server | npm run build -w @cellar/store-server | npm run start:store | npm test -w @cellar/store-server |
| Cloud API | npm run build -w @cellar/cloud-api | npm run start:cloud | npm test -w @cellar/cloud-api |
| Head office | npm run build -w @cellar/head-office | npm run start:head-office | npm test -w @cellar/head-office |
| Shared | npm run build -w @cellar/shared | Library only | npm test -w @cellar/shared |

`npm run build` checks all workspaces and writes the UI bundles to dist/counter and dist/head-office. The head-office test exercises its report API contract. `npm test` runs the Node suite, including the LAN-mode smoke against temporary SQLite and cloud HTTP tests against an injected repository. `npm run test:ui` opens Electron with a temporary profile. Clear ELECTRON_RUN_AS_NODE in the shell if it is set. `npm run setup` generates both clients and builds all workspaces.

See DEVELOPMENT_PLAN.md for the rollout and release gates and USER_GUIDE.md for counter workflows.

