# Vendors & Purchasing

Managers and administrators see this page on authenticated LAN counters. Use the existing Products editor to add missing items. The legacy Back office vendor bill and drawer payout screens still work. Use Vendors & Purchasing for new itemized orders and invoices.

## Install on a test system

Use a clean checkout on a test computer. Keep test configuration separate from any live .env files and databases. Install the lockfile dependencies with `npm ci`. Stop running Electron, store and cloud processes before `npm run setup` on Windows. The generated Prisma DLLs must be unlocked. This command generates clients and builds the workspaces. The first start of the updated store service applies migration 011 to its configured data directory. Back up and test a restored copy before upgrading a live store. Never reset a populated database.

Update the cloud API before enabling store synchronization. Older cloud APIs reject purchase.recorded and interrupt ordered delivery. The cloud journal holds purchasing metadata and inventory movements. Local records are required for invoice details, AP, contacts and document history. Keep the local encrypted backup schedule.

For a test LAN follow [setup](operations/SETUP.md) and [two-laptop testing](VENDOR_TESTING.md). Start the test store with `npm run start:store` and each test counter with `npm run start:counter`. For an NSIS build use `npm run dist:win` on Windows with the servers closed. The counter installer does not install the store server. Keep SMTP and database settings off counters.

## Reference

- [Daily workflow](VENDOR_WORKFLOW.md)
- [Storage and recovery](VENDOR_DATABASE.md)
- [HTTP contract](VENDOR_API.md)
- [Mail setup](VENDOR_EMAIL_SETUP.md)
- [Progress and limits](planning/VENDOR_MODULE_PROGRESS.md)
