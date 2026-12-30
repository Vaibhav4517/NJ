# Purchasing progress
- [x] Map Entry replay, Store.command, VendorBill, Payout, inventory, allocation guards and SyncDelivery
- [x] Additive migration and projections
- [x] Vendor history and orders
- [x] Receiving and payable verification
- [x] Settlement and returns
- [x] Documents, queued mail and mock retry
- [x] Reporting and LAN counter workflow
- [x] SQLite regression, PostgreSQL store isolation, restore, LAN and standalone Electron smoke tests
- [x] Simulated 2, 5 and 10 register workload, including the full 10-register synthetic dataset
- [x] Windows NSIS build
- [ ] Physical two-laptop test, real printer, signed installer deployment and operational mail verification

## Implementation boundaries

- New purchasing screens require LAN mode and a Manager or Admin session. The project has no separate inventory employee role. Existing cashier checkout stays independent. Approval uses the posting manager's identity. Independent second-person approval is not enforced.
- Document pages are limited to 40. Product matches are capped at 60 and receipt/allocation pickers at 100. The server still calculates aggregate reports from replayed state and CSV exports materialize matching rows. High-volume purchasing reports need further profiling.
- An invoice with excess quantity records its submitted value and payable portion separately. Correct disputed quantities through follow-up receipts and separately referenced invoices. There is no standalone dispute adjudication screen.
- A return is a compensating inventory event. Credits require an explicit reference and must be applied against a bill. A recorded refund is a supplier outcome and does not move bank funds. Automated bank reconciliation and delivery tracking beyond SMTP acceptance are outside this implementation.
- The standalone back-office cash workflow remains available for legacy accounts. New itemized purchasing requires the LAN service. Cloud synchronization stores summaries and movement details. Full purchasing history remains in the local backup.
- Local drafts persist product rows and charges. Recheck other form fields after reopening. Mail history and payment reversals require manager review. Confirm vendor corrections with a new audited event.
- Testing used the current Windows environment and isolated directories. Windows locked an active engine DLL in the working tree. Setup and packaging were run on separate copies to avoid interrupting running services. No active store or Neon database was used.
