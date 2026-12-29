# Connect the cloud API to Neon

The store servers send events to Express. Only the cloud API and authorized database operations use PostgreSQL credentials. Electron, React and the store servers never need a Neon URL.

## Prepare the private environment

Run from the repository root on the cloud API host.

```powershell
npm run generate:cloud
npm run cloud:prepare
```

The second command creates an ignored apps/cloud-api/.env with five random store tokens and a separate reporting token. Existing files are preserved. Restrict access to the service account. Never copy this file to counters or commit it.

## Choose the database mapping

For five databases named store1 through store5 on the same branch, set NEON_DATABASE_URL to the pooled or direct PostgreSQL URL from the selected Neon project and branch. Include the username, URL-encoded password, an existing database name and sslmode=require. The checker connects to this initial database to count visible store databases. The application substitutes the five database names and preserves the remaining URL settings.

For independent roles, endpoints or custom database names, leave NEON_DATABASE_URL blank and set CLOUD_STORE1_URL through CLOUD_STORE5_URL separately. Explicit store URLs take precedence. Prefer individual least-privilege roles for live service. A shared role can access multiple databases even though Express enforces store isolation.

## Check before provisioning

Run `npm run cloud:check`. This reads database metadata, binding and reporting tables. It prints no secrets. A nonzero exit means at least one target needs attention.

| Result | Action |
| --- | --- |
| Empty database | Verify the project, branch and store assignment before applying migrations. |
| Wrong or missing binding, existing schema | Stop and inspect the target. Never overwrite another store. |
| Connection or access failure | Check database existence, role, TLS, network and migration state. |
| Ready | The expected binding and reporting reads succeeded. Write access still needs a supervised sync check. |

The checker never creates databases. For approved empty databases, run `npm run cloud:init -- store1` once per store, changing the ID each time. For Neon pooler URLs, cloud:init automatically uses the direct endpoint for migrations and leaves runtime connections pooled. An explicit CLOUD_MIGRATION_URL must point to the same store database. Back up existing data before upgrading. Run the check again, then `npm run start:cloud`. Follow [dashboard and store setup](SETUP.md#run-the-cloud-api-and-head-office-locally) to provision users and configure each store's own SYNC_STORE_TOKEN and HTTPS SYNC_CLOUD_URL. Confirm a test receipt reaches the assigned dashboard only.
