BEGIN;

-- Prototype imports intentionally support FDA UNII and paired PubChem CIR.
-- FDA SRS remains historical/audit data only, so close both RPC-level paths
-- that could reconcile SRS identifiers or persist SRS-shaped batches.

-- Replace the public reconciliation entry point with an unconditional prototype
-- boundary. Historical SRS rows remain readable, but no reconciliation RPC may
-- create identifier links or access SRS observations for reconciliation.
CREATE OR REPLACE FUNCTION public.reconcile_ingredient_dataset_identifiers()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'FDA SRS identifier reconciliation is unavailable in this prototype'
    USING ERRCODE = '55000';
END;
$$;

ALTER FUNCTION public.reconcile_ingredient_dataset_identifiers()
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.reconcile_ingredient_dataset_identifiers()
  FROM PUBLIC, anon, authenticated, service_role;

-- Preserve the batch implementation for UNII and CIR, but remove direct access
-- to the old implementation and route every service-role batch call through a
-- strict allowlist wrapper.
ALTER FUNCTION public.persist_ingredient_dataset_import_batch(
  uuid,
  uuid,
  text,
  jsonb,
  jsonb,
  jsonb,
  text,
  text,
  uuid
)
RENAME TO persist_ingredient_dataset_import_batch_prototype_original;

REVOKE ALL ON FUNCTION public.persist_ingredient_dataset_import_batch_prototype_original(
  uuid,
  uuid,
  text,
  jsonb,
  jsonb,
  jsonb,
  text,
  text,
  uuid
)
FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.persist_ingredient_dataset_import_batch(
  p_job_id uuid,
  p_file_id uuid,
  p_dataset_code text,
  p_records jsonb,
  p_failures jsonb,
  p_checkpoint jsonb,
  p_payload_sha256 text,
  p_worker_id text,
  p_batch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_dataset_code IS NULL
     OR p_dataset_code NOT IN ('fda_unii', 'pubchem_cir') THEN
    RAISE EXCEPTION 'FDA SRS batch persistence is unavailable in this prototype'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(p_records) = 'array' THEN p_records
          ELSE '[]'::jsonb
        END
      ) AS record_item(value)
     WHERE jsonb_typeof(record_item.value) = 'object'
       AND record_item.value ?| ARRAY[
         'source_uuid',
         'source_version',
         'external_codes',
         'source_references',
         'relationships',
         'structure_summary',
         'class_specific',
         'validation_warnings'
       ]
  ) OR EXISTS (
    SELECT 1
      FROM jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(p_failures) = 'array' THEN p_failures
          ELSE '[]'::jsonb
        END
      ) AS failure_item(value)
     WHERE failure_item.value ->> 'error_code' = 'SRS_UUID_MISSING'
  ) THEN
    RAISE EXCEPTION 'FDA SRS batch payloads are unavailable in this prototype'
      USING ERRCODE = '55000';
  END IF;

  RETURN public.persist_ingredient_dataset_import_batch_prototype_original(
    p_job_id,
    p_file_id,
    p_dataset_code,
    p_records,
    p_failures,
    p_checkpoint,
    p_payload_sha256,
    p_worker_id,
    p_batch_id
  );
END;
$$;

ALTER FUNCTION public.persist_ingredient_dataset_import_batch(
  uuid,
  uuid,
  text,
  jsonb,
  jsonb,
  jsonb,
  text,
  text,
  uuid
)
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.persist_ingredient_dataset_import_batch(
  uuid,
  uuid,
  text,
  jsonb,
  jsonb,
  jsonb,
  text,
  text,
  uuid
)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.persist_ingredient_dataset_import_batch(
  uuid,
  uuid,
  text,
  jsonb,
  jsonb,
  jsonb,
  text,
  text,
  uuid
)
TO service_role;

-- SRS observation tables are audit/staging history only in prototype mode.
-- Remove direct write privileges from service_role while retaining read-only
-- visibility for diagnostics and historical UI queries.
REVOKE ALL ON TABLE
  public.ingredient_fda_srs_observations,
  public.ingredient_fda_srs_observation_files,
  public.ingredient_dataset_identifier_links
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE
  public.ingredient_fda_srs_observations,
  public.ingredient_fda_srs_observation_files,
  public.ingredient_dataset_identifier_links
TO service_role;

COMMIT;
