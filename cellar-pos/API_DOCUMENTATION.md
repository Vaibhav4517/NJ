# Local HTTP API

Electron starts Express on loopback and supplies X-POS-Session. Staff sign-in adds an HTTP-only SameSite cookie. Money is integer cents. Tax rates use thousandths of a percent. Requests and responses use JSON. Errors return an error message. Missing staff credentials return 401, and role or register violations return 403.

| Method and route | Operation |
| --- | --- |
| POST /api/login | username, password, store, register, plus administrator code |
| GET /api/me | Active staff identity and assignment |
| POST /api/activity, /api/logout | Extend an active session or sign out |
| GET or POST /api/staff | Administrator account listing, creation, editing and disabling |

The following routes are below /api/{store}/{register}. The session must match both path components.

| Method and path | Operation |
| --- | --- |
| GET /state | Screen payload. q, group, sort, page, mode, min, max and offset select a catalog page. ids and phone retain cart context. |
| POST /quote | Validate cart and compute authoritative items, subtotal, discount, tax and total |
| GET /barcode/{code}, /history/{productId} | Indexed pack lookup and recent movements |
| GET or POST /draft | Recover or persist the active lane draft |
| GET /sales, /audit | Paged receipts or administrator audit history. Supply offset, 50 records per page. |
| GET /customer/{phone} | Paged purchase and point history |
| GET /gift/{code} | Manager gift balance and transaction history |
| GET or POST /attempts | Recover unresolved card attempts or record a pending, approved or failed attempt |
| GET /completed/{operationId} | Recover receipt after an interrupted response |
| GET or POST /registers | List lanes or update a lane as administrator |
| POST /action/{kind} | Submit a command with id (UUID) and data. A retry of the same operation returns the committed result. |

Command kinds include product, stock, customer, hold, discard, open, close, sale, payout, vendor, bill, points, redeem, reward, coupon, giftIssue, giftStatus and settings. Sale accepts items with product id, optional pack barcode and quantity. Each payment supplies method and amount. Cash can include received. Gift requires code. Card requires the approved reference and attemptId. Manager approval uses manager and pin on the sale request. The PIN is removed before writing the ledger.

Hardware integration uses a narrow Electron preload bridge. counterPrinter.list enumerates OS printers. counterPrinter.print accepts device and paper, checks the sender and opens the system print dialog.
