BEGIN;

CREATE OR REPLACE FUNCTION public.recover_failed_ingredient_dataset_import_job(
  p_job_id uuid,
  p_actor_id uuid,
  p_verified_sources jsonb
)
RETURNS public.ingredient_dataset_import_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  job_row public.ingredient_dataset_import_jobs%ROWTYPE;
  source_item jsonb;
  file_count bigint;
  verified_count bigint;
  manifest_sha256_value text;
  manifest_sha256_count bigint;
  file_index_text text;
  record_number_text text;
  record_number_bigint bigint;
BEGIN
  IF p_job_id IS NULL
     OR p_actor_id IS NULL
     OR p_verified_sources IS NULL
     OR jsonb_typeof(p_verified_sources) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid dataset recovery request' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_verified_sources) < 1 THEN
    RAISE EXCEPTION 'Invalid dataset recovery request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO job_row
    FROM public.ingredient_dataset_import_jobs
   WHERE id = p_job_id
   FOR UPDATE;
  IF NOT FOUND OR job_row.created_by IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Dataset import job was not found' USING ERRCODE = 'P0002';
  END IF;
  IF job_row.status <> 'failed' THEN
    RAISE EXCEPTION 'Dataset import job is not recoverable in its current state'
      USING ERRCODE = '55000';
  END IF;
  IF job_row.dataset_code NOT IN ('fda_unii', 'pubchem_cir') THEN
    RAISE EXCEPTION 'Unsupported dataset import recovery'
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO file_count
    FROM public.ingredient_dataset_import_files
   WHERE job_id = p_job_id;

  IF job_row.dataset_code = 'fda_unii' THEN
    IF file_count <> 1 OR jsonb_array_length(p_verified_sources) <> 1 THEN
      RAISE EXCEPTION 'FDA UNII recovery requires exactly one verified source file'
        USING ERRCODE = '22023';
    END IF;
  ELSE
    IF file_count <> 14 OR jsonb_array_length(p_verified_sources) <> 14 THEN
      RAISE EXCEPTION 'CIR recovery requires exactly fourteen verified page files'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  FOR source_item IN
    SELECT source_value
      FROM jsonb_array_elements(p_verified_sources) AS source_values(source_value)
  LOOP
    IF jsonb_typeof(source_item) IS DISTINCT FROM 'object'
       OR NULLIF(source_item ->> 'file_id', '') IS NULL
       OR source_item ->> 'file_id' !~
         '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR NULLIF(source_item ->> 'sha256', '') IS NULL
       OR char_length(source_item ->> 'sha256') <> 64
       OR source_item ->> 'sha256' !~ '^[0-9a-f]{64}$'
       OR (
         job_row.dataset_code = 'pubchem_cir'
         AND (
           NULLIF(source_item ->> 'manifest_sha256', '') IS NULL
           OR char_length(source_item ->> 'manifest_sha256') <> 64
           OR source_item ->> 'manifest_sha256' !~ '^[0-9a-f]{64}$'
         )
       )
       OR NOT EXISTS (
         SELECT 1
           FROM public.ingredient_dataset_import_files AS source_file
          WHERE source_file.id::text = source_item ->> 'file_id'
            AND source_file.job_id = p_job_id
            AND source_file.sha256 IS NOT DISTINCT FROM source_item ->> 'sha256'
       ) THEN
      RAISE EXCEPTION 'Verified source metadata does not match the import job'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  SELECT count(DISTINCT source_item ->> 'file_id')
    INTO verified_count
    FROM jsonb_array_elements(p_verified_sources) AS source_values(source_item);
  IF verified_count <> file_count
     OR jsonb_array_length(p_verified_sources) <> file_count
     OR EXISTS (
       SELECT 1
         FROM public.ingredient_dataset_import_files AS source_file
        WHERE source_file.job_id = p_job_id
          AND NOT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(p_verified_sources) AS source_values(source_item)
             WHERE (source_item ->> 'file_id')::text =
                   source_file.id::text
          )
     )
     OR EXISTS (
       SELECT 1
         FROM jsonb_array_elements(p_verified_sources) AS source_values(source_item)
        WHERE NOT EXISTS (
          SELECT 1
            FROM public.ingredient_dataset_import_files AS source_file
           WHERE source_file.job_id = p_job_id
             AND source_file.id::text =
                 (source_item ->> 'file_id')::text
        )
     ) THEN
    RAISE EXCEPTION 'Every source file must be independently verified for recovery'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.ingredient_dataset_import_batches AS batch
     WHERE batch.job_id = p_job_id
       AND (
         batch.payload_sha256 IS NULL
         OR char_length(batch.payload_sha256) <> 64
         OR batch.payload_sha256 !~ '^[0-9a-f]{64}$'
         OR NOT EXISTS (
           SELECT 1
             FROM public.ingredient_dataset_import_files AS source_file
            WHERE source_file.id = batch.source_file_id
              AND source_file.job_id = p_job_id
         )
       )
  ) THEN
    RAISE EXCEPTION 'The import batch ledger is inconsistent'
      USING ERRCODE = '55000';
  END IF;

  file_index_text := COALESCE(job_row.checkpoint ->> 'file_index', '');
  record_number_text := COALESCE(job_row.checkpoint ->> 'record_number', '');

  IF job_row.total_records IS NULL OR job_row.total_records < 0 THEN
    RAISE EXCEPTION 'Dataset import total record count is inconsistent'
      USING ERRCODE = '55000';
  END IF;

  IF job_row.dataset_code = 'fda_unii' THEN
    IF file_index_text = '' THEN
      file_index_text := '0';
    END IF;
    IF record_number_text = '' THEN
      record_number_text := '0';
    END IF;
    IF file_index_text IS NULL
       OR file_index_text <> '0'
       OR record_number_text IS NULL
       OR char_length(record_number_text) > 19
       OR NOT (record_number_text ~ '^[0-9]+$')
       OR (
         char_length(record_number_text) = 19
         AND record_number_text > '9223372036854775807'
       ) THEN
      RAISE EXCEPTION 'FDA UNII recovery checkpoint is inconsistent'
        USING ERRCODE = '55000';
    END IF;
    record_number_bigint := record_number_text::bigint;
    IF record_number_bigint > job_row.total_records THEN
      RAISE EXCEPTION 'FDA UNII recovery checkpoint is inconsistent'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    SELECT count(DISTINCT source_item ->> 'manifest_sha256'),
           min(source_item ->> 'manifest_sha256')
      INTO manifest_sha256_count, manifest_sha256_value
      FROM jsonb_array_elements(p_verified_sources) AS source_values(source_item);
    IF manifest_sha256_count <> 1
       OR manifest_sha256_value IS NULL
       OR manifest_sha256_value !~ '^[0-9a-f]{64}$'
       OR job_row.dataset_version IS DISTINCT FROM
          'pubchem-cir-manifest-sha256:' || manifest_sha256_value THEN
      RAISE EXCEPTION 'CIR manifest checksum does not match the failed job'
        USING ERRCODE = '22023';
    END IF;
    IF file_index_text = '' THEN
      file_index_text := '1';
    END IF;
    IF record_number_text = '' THEN
      record_number_text := '0';
    END IF;
    IF file_index_text IS NULL
       OR file_index_text <> '1'
       OR record_number_text IS NULL
       OR char_length(record_number_text) > 19
       OR NOT (record_number_text ~ '^[0-9]+$')
       OR (
         char_length(record_number_text) = 19
         AND record_number_text > '9223372036854775807'
       ) THEN
      RAISE EXCEPTION 'CIR recovery checkpoint is inconsistent'
        USING ERRCODE = '55000';
    END IF;
    record_number_bigint := record_number_text::bigint;
    IF record_number_bigint > job_row.total_records THEN
      RAISE EXCEPTION 'CIR recovery checkpoint is inconsistent'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  UPDATE public.ingredient_dataset_import_jobs
     SET status = 'queued',
         worker_id = NULL,
         lease_expires_at = NULL,
         completed_at = NULL
   WHERE id = p_job_id
     AND status = 'failed'
     AND created_by = p_actor_id
  RETURNING * INTO job_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dataset import job changed during recovery'
      USING ERRCODE = '55000';
  END IF;

  RETURN job_row;
END;
$$;

ALTER FUNCTION public.recover_failed_ingredient_dataset_import_job(uuid, uuid, jsonb)
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.recover_failed_ingredient_dataset_import_job(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recover_failed_ingredient_dataset_import_job(uuid, uuid, jsonb)
  TO service_role;

COMMIT;
