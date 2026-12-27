# Local database design

Each store has a private SQLite database and independent staff records. The Prisma model definitions and versioned SQL are in prisma/local. The schema follows the supplied ER diagram for registers, shifts, product packs, individual-unit inventory, sales, receipts, loyalty, vendors and payouts. Usernames snapshot the responsible employee on financial events. Some historical events have no employee identity.

| Migration | Purpose |
| --- | --- |
| 001_ledger | Original sequenced Entry journal with unique operation IDs |
| 002_staff | Local employee credentials, role and optional lane assignment |
| 003_operations | Relational inventory, pack barcode index, financial and loyalty records, settings, audit, outbox and terminal attempts |
| 004_device | Session metadata, durable drafts, employee administration audit and register configuration |

Startup recognizes existing schemas, applies missing structures and projects old journal rows in sequence inside a transaction. Legacy unit quantities, prices and recorded tax totals remain on the original receipts. New sales save pack quantity, units, prices, per-line allocated discounts and tax, tender entries and change. Event sequence and writer identity guard replay. Every sale uses one database transaction for the ledger and related projections. Conditional SQL checks stock, gift-card and invoice balances inside the write transaction.

Approved external terminal attempts commit independently of checkout. Employee session tokens live in process memory. SQLite retains session metadata. Operational projections are reproducible from Entry, while staff credentials, drafts and unfinished terminal attempts require a full local backup.

The legacy PostgreSQL schema is a ledger receiver. The normalized store-server schema, event acknowledgements, conflict resolution and inventory allocation belong to the future shared-server deployment. Never attach independent writing counters to copies of the same store inventory.

Migration 005_employee_links adds stable foreign keys from audit entries, shifts and manager approvals to staff, associates vendor payouts with their supplier and links unit sales to a product pack. Legacy rows retain their original employee snapshots. The username can change without changing the operator ID on a new sale.
