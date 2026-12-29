# Counter user guide

## Sell and collect

1. Select a store and lane, then sign in. Open a shift and enter the physical opening float.
2. Focus **Search or scan** and scan a barcode followed by Enter. Select a tile for one unit. In **Current sale**, use the pack list to switch between singles and packs. Use the quantity buttons to change the count and the remove button to delete a line. Scan 02001 for the seeded six-pack of the first SKU. Quantities on the receipt count the selected pack. Inventory counts individual units.
3. Enter a customer phone, coupon or sale note when applicable. Choose Discount for a percentage or fixed dollar amount. Above the configured limit, have a manager enter their username and PIN at payment.
4. Press F2 to hold a ticket. Open Held sales on the same lane to resume it into an empty cart. Press F12 for the authoritative quote.
5. For cash, enter the amount applied and the amount received. For split tenders, reduce the first applied amount and add another tender. The remaining balance must be zero. Bill shares distribute leftover cents to the first shares.
6. For card, start the terminal entry before operating the external terminal. Enter its approval reference or record failure. If interrupted, inspect the pending or approved entry in Payment and check the terminal record before resuming. An approved entry can settle once. Gift payments use a locally issued card code and verify the available balance.
7. Verify ID if requested. Complete the sale, inspect the receipt and print. Last receipt and Transactions allow reprinting.

## When the connection drops

Check **Store server** and **Product cache** in the sidebar. If the cache is stale, the quantities and prices are from the last update. You can search, scan and prepare a draft. **Transactions** shows recent receipt copies for this register. Checkout requires a connection to the store server, even if the product appears to be in stock. Cloud sync is separate.

If payment was interrupted, reconnect and wait for the original receipt. If prompted, select **Retry same sale** and avoid charging a second time. After a server restart, sign back in on the same device and register.

## Products and customers

Managers can create and edit products, assign suppliers and tax overrides, and configure custom packs. Enter units, a unique barcode and an optional total pack price in each row. Leave the price blank for automatic pricing. Use Add pack for another size. Use Adjust stock for deliveries, breakage or count corrections. Enter negative changes for breakage. Select products for batch labels. Choose a size, number of copies and which packs to include. Check the preview and adjust the name, price, barcode and size options before printing. Customize controls the system printer and paper size.

Use Customers to register or edit a profile and record marketing consent. View a customer to inspect visits, average basket, lifetime spend, receipts and points. Redeem an eligible reward from the profile. A manager can enter a signed points adjustment and reason. Administrators manage thresholds and multipliers in Store settings.

## Cash office and administration

See [Accounts and recovery](ACCESS_CONTROL.md) for employee renewals, access recovery and eligible cash refunds. Cashiers must request a manager's approval for tax exemptions.

Back office holds suppliers, invoices, gift cards and the reward catalog. Select Pay from drawer on an invoice to record a partial or full allocation. Paid out records other cash expenses. Click a payout amount to print its voucher. Close the shift with the physical cash count. Expected cash equals opening float plus cash applied to sales minus payouts. For eligible cash receipts, use the manager refund controls. See [isolated checkout](ISOLATED_CHECKOUT.md) for allocated cash sales, transfers and recovery.

Admin contains staff assignments, store settings, register configuration, closed shifts and the audit history. Lock register before leaving the till. Employee activity extends the 15-minute session. A local clock change affects authenticator codes and selling-hour checks.
