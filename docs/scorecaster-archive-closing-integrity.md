# Verify closing-price evidence in a Scorecaster archive

A restored table can have the correct number of closing-price rows while
missing their opening or closing snapshot links. The database uses
`ON DELETE SET NULL` for these links and `ON DELETE CASCADE` for provider
observations linked to the snapshots. A row-count match is not enough.

[The standalone comparison SQL](sql/scorecaster-closing-provenance.sql)
reads data without performing a migration. It returns counts and SHA-256
fingerprints for:

- All closing records, including which snapshot is the opening and closing source.
- The referenced snapshot rows, including their captured time and price.
- The provider observations attached to those snapshots, including their source,
  original observation time and saved evidence.

## When running an authorized archive

1. Follow the [encrypted backup and isolated restore runbook](https://github.com/vv-glitchhub/CasterDev/blob/main/ops/scorecaster/README.md)
   on a trusted workstation. Use the same frozen source state for the manifest
   and dump: keep all writers stopped through both captures, or use a
   separately reviewed shared PostgreSQL snapshot procedure. Two serial reads
   of a changing source are not a common snapshot. Do not pause or change
   production jobs without approval.
2. Run the same SQL from the same checkout against the frozen source and the
   isolated restored database using their separately configured protected
   connections. For each, the psql flags are
   `-XAtq -v ON_ERROR_STOP=1 -f docs/sql/scorecaster-closing-provenance.sql`.
   Save the single JSON line on the encrypted workstation. Do not copy
   connection details, manifests, or database data to GitHub or chat.
   Use an authorized full-reader connection: the SQL sets `row_security=off`
   to reject an accidentally policy-filtered result.
3. Accept this check only if both psql executions succeeded, each produced
   exactly one nonempty JSON result in the expected format, the source result
   is consistent with the expected nonempty history, neither reports a missing
   snapshot, and counts and all three fingerprints are identical. A version
   difference that changes serialization may require re-verification on the
   matching supported PostgreSQL version. Do not weaken the check to make it pass.
4. Keep this evidence with the independently verified encrypted archive.
   This is one additional check, not a substitute for complete restore
   validation, Auth/Storage recovery, safe retention review, or explicit
   approval of any production change. It neither authorizes deletion nor
   proves that Top Picks is ready.

The SQL was checked in a synthetic PostgreSQL 17 engine using the existing
table definitions. An unchanged sample matched; swaps of opening and closing
IDs and changes to a source timestamp or snapshot price were detected even
with matching counts. This does not certify a production archive.


## Shared snapshot alternative: synthetic rehearsal only

A separate PostgreSQL 17 rehearsal exercised a custom archive and its
provenance manifest while a writer committed a price and observation-time
change. Both reads used one [exported PostgreSQL snapshot](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-SNAPSHOT-SYNCHRONIZATION).
The isolated restore matched the shared manifest; a separately timed dump
had the same row counts but failed the snapshot and observation fingerprints.

For a reviewed implementation, keep the read-only export transaction open
until the manifest and [custom-format dump](https://www.postgresql.org/docs/17/app-pgdump.html)
finish. Import the snapshot in the manifest transaction immediately after
`BEGIN`, before its first read; pass the same snapshot to `pg_dump --snapshot`.
Use the same database and a connection that keeps the export session
open. The linked standalone script does not import a snapshot by itself,
and the existing backup runbook does not coordinate these sessions.
This rehearsal did not cover a managed Supabase connection, concurrent
schema changes, or full Auth/Storage recovery. Do not treat it as a tested
production backup or use it to authorize retention.

## Account and paper-history recovery gate

This check and the public-schema archive are **not a full Supabase backup**.
Application rows can reference original `auth.users` IDs. Recreating the same
email address with a new UUID is not equivalent. A restore using
`--no-owner --no-acl` also does not prove that the correct roles can see the
correct rows.

Before relying on an archive as a rollback option:

- Inventory public-to-managed dependencies and required project configuration
  separately. Keep authorized account data and any required sensitive settings
  in an approved, encrypted archive on a trusted device, never alongside a
  public SQL manifest or in GitHub. See the [Supabase backup and restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
  and [Auth migration notes](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects).
- Use a disposable, isolated restore target. Disable outbound jobs and provider
  calls before testing. Verify the original owner references resolve. Reproduce
  the test with two synthetic test accounts: each sees its own pending and
  resolved paper records, cannot see the other's, and no account-specific rows
  are visible without a session. Use fresh sessions in this target, not
  production session tokens. Also verify the actual Auth configuration and
  supported sign-in flow without sending real account email from the test.
- Mark recovery as incomplete if the user IDs, expected account history,
  effective permissions, or sign-in are not verified, even if the closing
  fingerprints and row counts match. No production write or retention change
  follows automatically from passing these checks.

### Isolate the target before the first restore

Do not use the dashboard's [Restore to a new project](https://supabase.com/docs/guides/platform/clone-project)
as the zero-cost rehearsal. It requires a paid plan with physical backups,
and copied database jobs can start as soon as restoration finishes.

For a logical restore, enforce working deny-by-default network egress on
the disposable target before importing anything. Inspect the archive for
scheduled jobs, webhooks, queued requests, and functions or triggers that
can enqueue them. Keep those actors disabled or omit their operational
data during the rehearsal; record omissions explicitly. Do not copy
production API credentials into the test. Verify with a local synthetic
sentinel and connection logs that no production service can be reached.
Do not start a hosted clone or change source jobs for this check.

Inventory Vault dependencies separately. The [logical restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
distinguishes encrypted database rows from their root key. Use test secrets
to verify integration behavior in isolation. If an actual recovery needs
Vault material, require a separately authorized encrypted recovery procedure;
do not infer it from a public-schema dump or export secret values for the
rehearsal.
