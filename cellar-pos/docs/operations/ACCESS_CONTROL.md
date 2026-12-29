# Accounts and recovery

## Choose the right account

Give each person their own username. Create accounts separately in each store they work in. A POS account has no cloud reporting rights. Use a separate dashboard account for reports. Never share an administrator login or manager PIN.

| Role | Where to sign in | Allowed actions |
| --- | --- | --- |
| Cashier | Assigned store and permitted register | Open and close that register's shift, search and scan, hold and resume sales, check out, manage customer profiles, redeem rewards and retrieve register receipts |
| Store manager (Manager) | Assigned store and permitted register | Cashier actions, price and stock changes, shift operations, eligible refunds, payouts, suppliers, gift and point administration, sync pause and retry, PIN approvals |
| Administrator (Admin) | Assigned store with password and authenticator code | Manager operations, employee and register administration, store settings, coupon and reward rules, sync review resolution and audit history |
| Head-office user (office) | Cloud dashboard | Read reports for explicitly assigned stores. The dashboard's single-store role (store) restricts reporting to one assigned store |

Manual discounts above the configured limit require a manager approval. Cashier tax exemptions also require the manager's username and PIN. An approval requires an active manager authorized for that store and register. A manager PIN cannot sign in to a till.

## Start or upgrade a store

1. Stop the service and back up the entire store data directory. Run `npm run generate:local` and `npm run build` from the project root. Update the cloud API before enabling returns so that it accepts Refund movements.
2. Start the store as described in the README. Startup applies 009_access. Existing UserStore assignments receive an initial 30-day grant. Review the employee list and disable departed users immediately. Missing assignments are denied. Signing in never creates a new employee assignment.
3. For a fresh store, run `node scripts/admin.cjs` in a private terminal and follow the README for first sign-in. Assign the initial admin account to a single custodian. Set a unique password and authenticator seed per store. Remove ADMIN_PASSWORD after bootstrap and restart. Keep ADMIN_TOTP_SECRET for future codes. A named administrator can also be created directly on an initialized store with the console procedure below.
4. Under **Admin → Employees**, create each cashier or manager with an individual password (10 to 128 characters), a specific register or all registers in that store, and Enabled selected. Managers also need their own 6 to 10 digit approval PIN. Transfer credentials privately. Protect store databases, backups and environment files with service-account permissions. Use HTTPS for LAN traffic. The device access token alone cannot perform staff operations.

## Internet outages and expiration

The store server authenticates against local SQLite without contacting the cloud. It must remain reachable from the counter. The POS uses Node's scrypt password hashing with random salts, and OTPAuth for administrator codes. Credentials are never downloaded from head office. A disconnected counter cannot sign in independently. An existing session can use [isolated cash checkout](ISOLATED_CHECKOUT.md) with previously confirmed units.

Cashier and manager grants expire 30 days after creation or the last administrator save, including when connected. A successful login does not extend this deadline. The next request, manager approval or login fails once a grant expires. An administrator must verify continued employment and store assignment, then save the enabled account to renew it. Restoring the internet alone does not renew access. Administrators use local MFA on every sign-in and are exempt from this staff renewal deadline so they can restore staff access during an outage. Maintain the server clock and check the authenticator clock. A used code cannot be reused after restart. Wait for the next code if necessary.

The POS session is tied to one counter, store and register. It expires after 15 minutes without activity, after eight hours total, or at the staff grant deadline, whichever comes first. Logout, employee updates, disablement and service restart invalidate access. To revoke an employee, disable their account at **every assigned store**. An internet outage cannot propagate a remote revocation. A disconnected device may still show previously cached information until its local session expires. Secure the device physically.

## Recover access

- **Employee password or PIN** — Verify the employee in person. Select their account under Employees, set a new password or PIN, check role, register and Enabled, and save. All existing sessions for that employee in this store end.
- **Dashboard password** — On the cloud host remove the user's object from the protected .dashboard-users.json array, restart the API, and recreate the account with the approved list. For example, run `npm run dashboard:user -- alex office store1,store3`. Save the new password privately and restart the API again. To revoke access, omit recreation. Dashboard sessions expire after eight hours or restart.
- **Administrator password or lost authenticator** — An authorized operator with local filesystem access must stop the service and back up the data directory. Use a private terminal at the project root. Choose one command below and replace the store, username and directory with the actual values. For standalone installations use the directory containing the store database. Use lowercase names beginning with a letter and containing only letters, digits and underscores.

```powershell
npm run store:admin -- create store1 jordan "C:\POS\store1"
npm run store:admin -- reset store1 jordan "C:\POS\store1"
npm run store:admin -- disable store1 jordan "C:\POS\store1"
```

Create and reset print a new password and MFA environment entry once. Reset re-enables the named administrator. Enroll their authenticator, replace the corresponding environment entry on the server, and restart. Use ADMIN_TOTP_SECRET for admin and ADMIN_MFA_JORDAN for jordan. Never save the printed password in the configuration. Test the new account before disabling the last working administrator. Remove obsolete MFA secrets after disablement. Protect console access as a recovery privilege. The console cannot promote an existing cashier or manager.

## Refunds and audit

Open an eligible receipt as a manager or administrator. Check that all items were returned and can be restocked. Enter the reason, select Refund, and hand over cash only after confirmation. If the connection drops, reopen the receipt and check its status before handing over money. Only full cash sales from the current register's active shift without linked loyalty are supported. Card, gift, mixed-tender, loyalty, partial and previous-shift returns require separate reconciliation. Gross sales reports retain the original sale. The reversal records a payout, reduces expected drawer cash and restores inventory through stock movements. The printed receipt stays unchanged.

Use the administrator audit view for store sign-ins, denials, sign-outs, employee changes, console recovery, price changes, stock actions, approvals recorded on sales, refunds and other operations. SQLite SecurityEvent records authentication events, AccountAudit records employee changes and AuditLog links committed operations to their Entry payload. Review the protected cloud service logs for dashboard sign-in and logout events. Configure persistent log collection on the host. Do not log passwords, PINs, codes, cookies or bearer tokens.

Run `node --test test/access.test.cjs test/api.test.cjs test/dashboard.test.cjs` for the store and dashboard access tests.
