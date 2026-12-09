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
