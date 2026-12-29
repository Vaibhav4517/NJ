# Verification report

## Automated evidence

Eleven Node test groups passed against the domain engine, loopback API and temporary SQLite databases. npm run build produced the Vite production bundle. The tests exercise the following acceptance cases.

| Cases in brief | Evidence |
| --- | --- |
| 1–3, 32 | api.test.cjs checks administrator MFA, cashier sign-in, denied administrative actions, store and lane isolation, forged approver rejection and manager PIN approval. |
| 4–6 | operations.test.cjs creates and edits a product, rejects a duplicate pack barcode and consumes twelve individual units for two six-packs. |
| 7–11 | domain.test.cjs checks restricted items, overnight hours, exemption, percentage discounts, tax rounding and invalid coupons. operations.test.cjs covers fixed discounts. |
| 12–18 | Domain, API and operational tests cover exact change, required card approval, recovery of an approved attempt after rejection, cash/card/gift splits, cent-rounded shares, settlement rejection and checkout replay. |
| 19–21 | store.test.cjs serializes competing purchases of the final unit and reloads a committed receipt. operations.test.cjs injects a database failure at receipt insertion and checks rollback. Domain tests check register ownership and held-ticket consumption. |
| 22–26 | Customer creation, points accrual, redemption, insufficient points, vendor bills, partial payment, excess allocation rejection, payout and shift reconciliation run against the business services. |
| 27–29 | scripts/verification/ui-smoke.cjs drives Electron with an isolated profile. Storage tests reopen SQLite without cloud configuration and verify persisted receipts and stock. Physical printer and scanner tests remain open. |
| 30–31 | recovery.test.cjs upgrades an original-schema fixture, copies a closed database, reopens the copy and checks its receipt, stock and outbox. Benchmark uses 10,000 additional products and 30,000 indexed pack barcodes. |

One measured Windows run recorded 2.14 ms p95 and 2.52 ms maximum across 150 indexed pack lookups. Opening a shift and committing one cash checkout together took 51.58 ms. These are local database and service measurements. Scanner-to-screen latency and sustained throughput at a busy store still require terminal testing.

## Acceptance boundaries

The desktop smoke workflow covers login, shift opening, product selection, F12 checkout, receipt display, catalog, transaction history and the employee management screen. Additional UI steps registered a customer, opened their profile, created a vendor and invoice, made a partial drawer payment, opened the payout voucher, inspected printer preferences and closed the shift. The tests do not establish complete accessibility conformance, physical drawer or printer operation, every management form, prolonged operation under load, production Windows access controls, code signing or multi-register server coordination. Test receipts, taxes, ID procedures and gift-card policies against the store's approved configuration before deployment.

## Windows and print results

The x64 NSIS build produced release/Cellar Counter Setup 1.0.0.exe. The unpacked executable started with a new temporary Windows profile, initialized SQLite, accepted an administrator TOTP and committed a $31.98 cash sale with $8.02 change. The source desktop UI smoke drove a sale using the visible controls, checked the register screenshot and rendered nonempty receipt and Code 128 label PDFs. The installer wizard, clean-machine installation and physical peripherals remain unverified.

Repeat the packaged check from the project root with `node --experimental-websocket scripts/verification/packaged-smoke.cjs` after building the installer. The script uses the unpacked executable and temporary data.

Final Windows installer SHA-256: `C61B943269D2507C9DEA88FEEFB1034E091510B26CC25F0C79CAEC1417C08E14`.
