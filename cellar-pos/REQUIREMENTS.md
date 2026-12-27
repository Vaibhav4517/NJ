# Counter requirements

## Scope and sources

The supplied implementation brief defines the standalone phase. The accompanying ER diagram defines stores, registers, staff, inventory, sales, loyalty, vendors, shifts and audit relationships. The separately numbered requirement statements and data-flow diagrams were unavailable. Functional IDs below follow the module ranges given in the brief.

| Functional scope | Acceptance behavior |
| --- | --- |
| FR-01–06, staff | Authenticate by username and password, require administrator TOTP, scope permissions to store and lane, lock inactive sessions and record manager approval above the configurable discount limit. |
| FR-07–20, register | Scan or search products, select packs, maintain cart quantities and notes, attach customers, apply discounts or coupons, validate age and hours, hold and resume, and issue historical receipts. |
| FR-21–27, payment | Recompute prices on the backend, record cash, external card and gift tenders, settle splits exactly, distribute bill-share cents deterministically and reconcile durable terminal approvals. |
| FR-28–40, inventory | Maintain products, supplier and category, arbitrary pack quantities and prices, unique searchable barcodes, reorder levels, unit movements, visibility, history and printable labels. |
| FR-41–50, customers | Maintain contact and consent records, purchases, receipts, tier and points history, reward eligibility, authorized adjustments and customer analytics. |
| FR-51–59, accounts payable | Maintain vendors, invoices, terms, balances, full and partial cash allocations, employee-attributed expenses, vouchers and access restrictions. |
| FR-60–64, drawer | Open and close each lane independently. Reconcile float plus net cash sales less cash payouts, and retain counted cash and variance. |
| FR-65–66, standalone | Operate from local SQLite, retain drafts and receipts across restarts, emit durable unique events, preserve existing data and report actual synchronization status. |
| FR-67–68, customization | Persist device appearance and printer preferences, and administer tax, hours, age, discounts, promotions, loyalty, store identity and lane settings. |

## Integrity and quality

Checkout must settle the backend integer-cent quote and atomically persist the sale, receipt, stock movements, balances, cash effects, audit and outbox. Duplicate submissions must reuse the prior result. The target is under 200 ms for barcode lookup and under one second for common operations. Keyboard, touch, responsive layout and WCAG 2.2 AA are acceptance targets. Secure IPC, server-side privileges, credential protection, backup recovery and durable operation without internet are required.

External cards are approved separately. The app records terminal references. Shared inventory, cloud deployment, headquarters dashboards and multi-machine synchronization are future phases.
