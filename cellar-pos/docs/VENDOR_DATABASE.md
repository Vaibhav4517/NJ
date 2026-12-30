# Purchasing persistence

Migration `prisma/local/migrations/011_purchasing/migration.sql` is additive. The store startup checks for PurchaseDocument and runs the DDL inside one transaction. Original Vendor, VendorBill, VendorPaymentAllocation, Payout and product structures remain in place.

- Entry contains the immutable event payload. CommandMetadata binds retries to the command body, staff and counter. The store serializes commands and checks the database head before preparing an event. Revisions protect edits and receiving. The entry sequence gives unique document numbers with gaps.
- PurchaseDocument holds the latest PO, GRN, discrepancy, invoice, payment or return snapshot. Its lines and unit conversion are JSON. Prior revisions remain in Entry. VendorProduct is keyed by vendor, product and pack barcode. Actual receipt history is independent of draft quotes.
- PurchaseAllocation references noncash payments and existing VendorBill rows. Cash uses Payout and VendorPaymentAllocation. Reserved checks remain part of outstanding dues. Reversals are new events.
- Inventory, StockMovement, AuditLog, SyncEvent and SyncDelivery are written alongside the document. Existing SQLite allocation triggers protect reserved stock. The replay reducer reconstructs orders, applied quantities, payable balances, ledger activity and credits.
- EmailOutbox holds a frozen document and delivery state. Its ID is the command ID. Restore the entire store database using [backup recovery](operations/BACKUP_RECOVERY.md). Keep sending disabled until the restored queue is compared with SMTP logs. Old backups can contain messages delivered after the snapshot. Cloud replay cannot rebuild the local mail history.

Run migration drills on a restored copy, verifying historical counts, due balances, inventory, allocations, receipt IDs, pending sync and pending mail. Never start two store processes on one file.
