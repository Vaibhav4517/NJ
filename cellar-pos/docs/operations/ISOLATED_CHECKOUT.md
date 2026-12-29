# Isolated cash checkout

## Before an outage

Back up the store database and each counter profile while stopped. Run `npm run generate:local` and `npm run build` with the POS processes stopped. Start the updated store server before the updated LAN counters. Store migration 010_allocations and counter migration 002_allocations are applied on startup. Standalone mode has no allocation service.

1. Use one Windows profile and a unique, stable counter ID per device. Protect the LAN with HTTPS. Sign in and open a separate shift on each register. The first authenticated state refresh enrolls a locally generated installation credential. The store retains its fingerprint.
2. As a manager, select the product search results on the register, then **Allocations**. Select a product, enter base units, and choose **Reserve units**. Wait until the actual balance is displayed on the intended device. A pending request or a stock count is never spending authority.
3. The store keeps physical on-hand stock and subtracts all outstanding reservations when selling shared stock. For example, reserving six of ten bottles leaves four available for normal online checkout, even on the counter holding the reservation. A six-pack consumes six allocated bottles. Only one outstanding lot per product per counter is supported. Return or exhaust the current lot before requesting a replacement.
4. Keep reservations small and reconcile at shift changes. Store prices, pack definitions, tax, age restrictions and selling hours are captured at issue. Return and reissue lots before price, tax or restriction changes. Lots cannot be used for another shift.

## When the store server is unreachable

Internet loss alone does not change the normal LAN checkout procedure. When the store link fails, normal payment is disabled. A cashier with an existing valid store session and an open shift can select **Allocated cash**. Select packs from the separate allocated list, review tax and total, verify age when required, enter the cash received, then complete the sale. Confirm the receipt and change before giving goods to the customer. The original normal cart remains saved. Clear any duplicate draft lines before using it again.

The separate ticket accepts cash only, up to 40 lines. It excludes loyalty, gift cards, holds, discounts, tax exemptions and split tender. The local service validates quantities and applies issued terms, including selling hours. A normal unconfirmed checkout or unresolved terminal activity blocks isolated sales. Never retry a terminal charge or take replacement cash until the actual external terminal and the original attempt have been reconciled. The software cannot determine a terminal outcome from loss of connectivity.

The existing session deadline still applies. A counter cannot refresh its session while disconnected. Restarting the app retains balances, receipts and the outbox, but signing in again requires the store server. Automatic receipt delivery can proceed before sign-in. Do not share an account or bypass an expired session.

## Transfer and return

Both devices should be connected. Open a shift on the destination. On the **source** counter, sign in as a manager on the original register. Check that it has no pending or disputed sales. Select the destination or shared stock under Allocations and choose **Move all**. The source first sets the entire remaining local lot to zero and saves the transfer ID in the same transaction. Only then does the store atomically close the source reservation and optionally issue a new lot. Wait for the destination's own confirmation before disconnecting it.

If the response is lost, the source remains unable to spend the sealed units. Select **Retry transfer**. If a destination was invalid, **Return if uncommitted** uses the same operation ID. A previously committed transfer stands. Check the store's balances after either action. If the source fails mid-transfer, investigate it like any other failed device. Time alone never releases stock.

## Reconnection and reconciliation

Each successful isolated checkout deducts local units and writes an immutable receipt plus an outbox record in one SQLite transaction. The original UUID stays with the sale. The main process retries on startup, periodically and on store refresh. Keep the device powered and connected until there are no pending operations. Store acceptance validates the enrolled device, original operator, register, shift, issued pricing and remaining grant. The store posts the exact receipt, tender, stock movements, audit and cloud events in its normal ledger transaction. Acknowledgments do not replace the local balance. A repeated accepted ID returns the original result. Original sale time is retained.

A manager can open **Allocations → Reconciliation** on a connected counter. Compare receipt ID, source device, cash, customer copy and shift records before recording a note and accepting a delayed receipt. A closed shift or frozen device requires review. Acceptance does not rewrite the prior drawer close. Record any variance in the cash-office reconciliation. Approval cannot override a conflicting ID, invalid pricing or insufficient reserved units. Leave those receipts in review, secure both databases, and escalate for a supervised investigation. Do not create a replacement sale or delete outbox rows.

## Failed or missing counter

1. From another device, open **Allocations → Store allocations**. Match the counter ID, document the incident and freeze the device. Secure its physical terminal and LAN access. A freeze cannot notify an unreachable machine. Its remaining stock stays reserved, and subsequently uploaded sales require review.
2. For recoverable equipment, preserve the original disk, database and SQLite sidecar files. Reconnect only that installation. Review late receipts and reconcile cash. Once the manager confirms exclusive control, mark it recovered and return remaining stock from the original device.
3. If equipment is missing or a copy may exist, leave the reservation frozen indefinitely. A replacement requires a new ID, profile and separate free stock. Never clone a profile, roll a counter back, or pair a restored copy to the same counter.
4. Only after verified destruction, review all surviving records and physically count the stock. An administrator may use **Permanent loss adjustment** on each frozen lot with documented evidence and the exact confirmation word. This permanently retires the device and writes off the outstanding balance as a stock adjustment. It creates no new free stock. Record verified recovered physical units separately through normal count correction. A write-off cannot reconstruct a destroyed receipt.

## Remaining risks and verification

The design trusts a single untampered installation, its system clock, the local OS account and durable storage. It cannot prevent double spending by cloned or rolled-back disks or an administrator editing SQLite. The SQLite triggers protect ordinary writes, not privileged file access. A store backup restored independently of counter databases may forget outstanding grants or accepted receipts. Stop trading and reconcile every device before reopening after restore. Disconnected devices cannot learn about account revocation, recalls or legal changes. Suspend affected sales if the issued rules may be obsolete. Cloud and store reporting lag until uploads finish. Monitor disk space because isolated receipts and delivery history are retained.

Run `node --test test/isolation.test.cjs` and `npm run test:ui:lan` after building. They use disposable databases and simulated network outages. Perform a separate pilot with actual registers, printers, network interruptions, clock drift and terminal reconciliation before rollout.