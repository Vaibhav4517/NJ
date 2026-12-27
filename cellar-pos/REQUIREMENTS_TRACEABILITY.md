# Requirement traceability

The implementation brief supplies group ranges. The subsequent ER diagram supplies entity relationships. The individual FR and NFR statements and data-flow diagrams were unavailable. Attribution below uses the supplied ranges. Exact acceptance against individual identifiers remains open.

| Requirement range | Implementation | Verification and status |
| --- | --- | --- |
| FR-01–06 | staff.cjs, staff.jsx and api.cjs. Hashed staff passwords and approval PINs, TOTP, employee administration, expiring scoped sessions and manager approvals | API tests cover principal sign-in and authorization paths. Inactivity timing and account edits need further UI coverage. |
| FR-07–20 | main.jsx, domain.cjs and catalog.cjs. Scan, pack selection, draft, notes, customers, promotions, exemptions, hours, holds, reprints and authoritative quotes | Domain, API and Electron smoke tests cover primary checkout. Per-promotion and cart interaction coverage is partial. |
| FR-21–27 | checkout.jsx, operations.cjs, PaymentAttempt, Payment and GiftCardTransaction. Cash, change, terminal reconciliation, split tenders and deterministic bill shares | API and SQLite integration tests. External terminal certification and hardware checks outstanding. |
| FR-28–40 | Product and pack editor, stock adjustments, unit inventory, indexed barcode lookup, filters, supplier mapping, reorder levels, movement history and labels | Pack, duplicate, rollback, edit and lookup tests. Verify printed labels on target stock. |
| FR-41–50 | Customer profiles, analytics, purchase history, tiers, multipliers, rewards, points adjustments and consent | Domain and integration tests cover registration, earning and bounded redemption. Full profile UI acceptance outstanding. |
| FR-51–59 | office.jsx, vendor, bill and payout commands, allocation records and printable vouchers | SQLite tests cover partial cash allocations, excess payment rejection and drawer impact. |
| FR-60–64 | Open and close commands, split cash accounting, counted variance, reconciliation print and closed shift history | Domain, SQLite and UI tests. Refund workflow outside current implementation. |
| FR-65–66 | Local SQLite, cold backup, migration replay, register drafts, immutable receipts and durable outbox IDs | Local restart, contention, migration and recovery tests. Shared stock allocation and cloud deployment deferred. |
| FR-67–68 | Device appearance, print preferences, employees, register configuration, taxes, approval limits, age and hours, coupons, gift cards and loyalty settings | Build, selected API tests and desktop smoke. All combinations of settings and assistive technology require acceptance. |
| NFR-01–18 | Context-isolated Electron window, restricted print bridge, scoped HTTP access, atomic writes, indexed pack search, paged catalog/history, performance and recovery tests | Evidence and unverified operational targets are in TEST_REPORT.md. Source IDs require reconciliation against the numbered specification. |
