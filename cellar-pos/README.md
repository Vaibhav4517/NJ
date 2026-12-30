# Cellar Counter

An Electron retail register, an Express store server, an Express reporting API and a React head-office dashboard. The existing Windows counter can still run standalone. It can also use a store server for checkout, without an internet or cloud dependency.

## Start here

1. Install dependencies with `npm ci` and generate both clients and applications with `npm run setup`.
2. Follow [store and counter setup](docs/operations/SETUP.md#set-up-one-store-server) for the local network.
3. Follow [Neon setup](docs/operations/NEON.md) for the cloud API. Run `npm run cloud:check` before starting synchronization.

See [Vendors & Purchasing](docs/VENDOR_MODULE.md) for orders, receiving, invoice matching, payables, checks, returns, email and reporting. The [Windows test guide](docs/VENDOR_TESTING.md) covers the isolated register simulator.

| Area | Guides |
| --- | --- |
| Daily operations | [Register guide](docs/operations/USER_GUIDE.md) · [Accounts and MFA](docs/operations/ACCESS_CONTROL.md) · [Isolated checkout](docs/operations/ISOLATED_CHECKOUT.md) |
| Engineering | [HTTP API](docs/reference/API_DOCUMENTATION.md) · [Database design](docs/reference/DATABASE_DESIGN.md) · [Sync protocol](docs/reference/SYNC_PROTOCOL.md) |
| Planning | [Requirements](docs/planning/REQUIREMENTS.md) · [Traceability](docs/planning/REQUIREMENTS_TRACEABILITY.md) · [Development plan](docs/planning/DEVELOPMENT_PLAN.md) |
| Verification | [Test report](docs/verification/TEST_REPORT.md) · [Pilot](docs/verification/PILOT_TEST_REPORT.md) · [Restore drill](docs/verification/RESTORE_DRILL.md) |

## Five-store pilot

See [pilot results and rollout checks](docs/verification/PILOT_TEST_REPORT.md). Run `npm run test:pilot` with both Prisma clients generated and the PostgreSQL tools installed. The harness creates five disposable databases on loopback and five independent SQLite stores. It does not use the configured store databases.

## Backup and monitoring

Follow the [recovery runbook](docs/operations/BACKUP_RECOVERY.md) to configure a worker on each store server and counter and one for the five cloud databases. Escrow keys separately. After setting POS_OPS_CONFIG and POS_OPS_ENV, run `npm run backup`, verify a restore, then run `npm run monitor` and schedule `npm run ops`. Installing the POS does not start the worker.

Use `npm run restore` for encrypted archives and `npm run replay` for supervised outbox recovery. The older scripts/restore.cjs reads a legacy ledger and cannot recover a current installation. See the [restore drill results](docs/verification/RESTORE_DRILL.md).

## Repository layout

| Path | Purpose |
| --- | --- |
| apps/counter | Electron main process, printer bridge, React register and loopback API proxy for LAN mode |
| apps/store-server | Express POS API, staff sessions, store SQLite, checkout and operational projections |
| apps/cloud-api | Express sale ingestion and per-store reporting backed by Prisma PostgreSQL |
| apps/head-office | React dashboard for sales, receipts, closed shifts, stock and sync health |
| packages/shared | Validation, constants, pricing, inventory and tender rules |
| prisma/local | Store SQLite schema and migration history, also used by standalone counters |
| prisma/counter | Versioned SQLite migration for the device cache on each LAN counter |
| prisma/cloud | PostgreSQL store binding, event journal, audit, sales, movements, shift closes and legacy ledger |
| scripts | Account setup, monitoring, backup and recovery utilities |
| scripts/verification | Disposable PostgreSQL scenarios, five-store pilot and Electron smoke checks |
| test | Automated Node tests for services, storage and workflows |
| docs | Operations, engineering reference, planning and verification |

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

