-- Standalone read-only archive verification, not a migration or retention plan.
-- Compare results from the source snapshot and its isolated restore.
-- This does not print individual records, identifiers, odds, or timestamps.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle TO 'ISO, YMD';
SET LOCAL row_security TO off;
SET LOCAL search_path TO pg_catalog, public;

WITH closing_rows AS MATERIALIZED (
  SELECT c.* FROM public.unified_data_closing_records c
),
reference_ids AS MATERIALIZED (
  SELECT opening_snapshot_id AS id FROM closing_rows WHERE opening_snapshot_id IS NOT NULL
  UNION
  SELECT closing_snapshot_id AS id FROM closing_rows WHERE closing_snapshot_id IS NOT NULL
),
linked_snapshots AS MATERIALIZED (
  SELECT s.* FROM public.unified_data_snapshots s JOIN reference_ids i USING (id)
),
linked_observations AS MATERIALIZED (
  SELECT o.* FROM public.unified_data_provider_observations o JOIN reference_ids i ON i.id = o.snapshot_id
),
-- Hash a fixed-order sequence of fixed-length row digests. Stable UUID order
-- and UTC serialization avoid server locale / time zone affecting comparison.
closing_fingerprint AS (
  SELECT count(*) AS rows,
         count(*) FILTER (WHERE opening_snapshot_id IS NOT NULL AND closing_snapshot_id IS NOT NULL) AS paired,
         encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(to_jsonb(c)::text,'UTF8')),'hex'), '' ORDER BY c.id),''),'UTF8')),'hex') AS sha256
  FROM closing_rows c
),
snapshot_fingerprint AS (
  SELECT count(*) AS rows,
         encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex'), '' ORDER BY s.id),''),'UTF8')),'hex') AS sha256
  FROM linked_snapshots s
),
observation_fingerprint AS (
  SELECT count(*) AS rows,
         encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(to_jsonb(o)::text,'UTF8')),'hex'), '' ORDER BY o.id),''),'UTF8')),'hex') AS sha256
  FROM linked_observations o
)
SELECT jsonb_build_object(
  'format', 'scorecaster-closing-provenance-v1',
  'closing', to_jsonb(c),
  'linked_snapshots', to_jsonb(s),
  'linked_observations', to_jsonb(o),
  'missing_snapshot_ids', (SELECT count(*) FROM reference_ids) - s.rows
)::text
FROM closing_fingerprint c CROSS JOIN snapshot_fingerprint s CROSS JOIN observation_fingerprint o;

COMMIT;
