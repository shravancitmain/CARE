BEGIN;

ALTER TABLE public.ingredient_dataset_import_files
  ADD COLUMN content_sha256_verified_at timestamptz;

COMMENT ON COLUMN public.ingredient_dataset_import_files.content_sha256_verified_at IS
  'Set only after the worker hashes an immutable full-file snapshot before persisting its batches; null means existing rows are not proven to match the pinned source bytes.';

CREATE FUNCTION public.mark_ingredient_dataset_import_file_verified(
  p_job_id uuid,
  p_file_id uuid,
  p_file_index integer,
  p_sha256 text,
  p_worker_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  job_row public.ingredient_dataset_import_jobs%ROWTYPE;
  file_row public.ingredient_dataset_import_files%ROWTYPE;
  saved_file_index integer;
  saved_record_number bigint;
BEGIN
  IF p_file_index IS NULL OR p_file_index < 0
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid dataset source verification request'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO job_row
    FROM public.ingredient_dataset_import_jobs
   WHERE id = p_job_id
     AND status = 'processing'
     AND worker_id = p_worker_id
   FOR UPDATE;
  IF NOT FOUND OR job_row.dataset_code NOT IN ('fda_srs', 'fda_unii') THEN
    RAISE EXCEPTION 'Dataset import job is not processable'
      USING ERRCODE = '55000';
  END IF;

  SELECT * INTO file_row
    FROM public.ingredient_dataset_import_files
   WHERE id = p_file_id
     AND job_id = p_job_id
   FOR UPDATE;
  IF NOT FOUND OR file_row.sha256 IS DISTINCT FROM p_sha256 THEN
    RAISE EXCEPTION 'Dataset source checksum is not pinned to this file'
      USING ERRCODE = '22023';
  END IF;
  IF file_row.content_sha256_verified_at IS NOT NULL THEN
    RETURN true;
  END IF;

  saved_file_index := CASE
    WHEN job_row.checkpoint ->> 'file_index' ~ '^-?[0-9]+$'
      THEN (job_row.checkpoint ->> 'file_index')::integer
    ELSE -1
  END;
  saved_record_number := CASE
    WHEN job_row.checkpoint ->> 'record_number' ~ '^[0-9]+$'
      THEN (job_row.checkpoint ->> 'record_number')::bigint
    ELSE 0
  END;
  IF saved_file_index > p_file_index
     OR (saved_file_index = p_file_index AND saved_record_number > 0) THEN
    RETURN false;
  END IF;

  UPDATE public.ingredient_dataset_import_files
     SET content_sha256_verified_at = now()
   WHERE id = p_file_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_ingredient_dataset_identifiers()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  srs_job_id uuid;
  unii_job_id uuid;
  cir_job_id uuid;
  unii_links bigint := 0;
  cid_candidates bigint := 0;
BEGIN
  -- SRS errors qualify only when every source row is accounted for and the
  -- worker verified the exact full-file snapshot before committing batches.
  SELECT job.id INTO srs_job_id
    FROM public.ingredient_dataset_import_jobs AS job
    JOIN public.ingredient_dataset_import_files AS source_file
      ON source_file.job_id = job.id
   WHERE job.dataset_code = 'fda_srs'
     AND job.status IN ('completed', 'completed_with_errors')
     AND job.completed_at IS NOT NULL
     AND job.total_records > 0
     AND job.processed_records = job.total_records
     AND job.imported_records + job.duplicate_records + job.failed_records =
         job.processed_records
     AND job.checkpoint ->> 'file_index' = '0'
     AND CASE
           WHEN job.checkpoint ->> 'record_number' ~ '^[0-9]+$'
             THEN (job.checkpoint ->> 'record_number')::bigint
           ELSE NULL
         END = job.total_records
     AND source_file.status = 'completed'
     AND source_file.record_count = job.total_records
     AND source_file.content_sha256_verified_at IS NOT NULL
     AND source_file.sha256 ~ '^[0-9a-f]{64}$'
     AND (
       SELECT count(*)
         FROM public.ingredient_dataset_import_files AS all_files
        WHERE all_files.job_id = job.id
     ) = 1
     AND (
       SELECT count(*)
         FROM public.ingredient_dataset_import_failures AS failure
        WHERE failure.job_id = job.id
     ) = job.failed_records
     AND (
       (job.status = 'completed' AND job.failed_records = 0)
       OR (
         job.status = 'completed_with_errors'
         AND job.failed_records > 0
         AND NOT EXISTS (
           SELECT 1
             FROM public.ingredient_dataset_import_failures AS failure
            WHERE failure.job_id = job.id
              AND (
                failure.source_file_id IS DISTINCT FROM source_file.id
                OR failure.error_code <> 'SRS_UUID_MISSING'
                OR failure.source_row_number IS NULL
                OR failure.source_row_number < 1
                OR failure.source_row_number > job.total_records
              )
         )
         AND (
           SELECT count(DISTINCT failure.source_row_number)
             FROM public.ingredient_dataset_import_failures AS failure
            WHERE failure.job_id = job.id
         ) = job.failed_records
       )
     )
     AND (
       SELECT count(DISTINCT observation_file.source_row_number)
         FROM public.ingredient_fda_srs_observation_files AS observation_file
        WHERE observation_file.source_file_id = source_file.id
     ) = job.imported_records + job.duplicate_records
     AND NOT EXISTS (
       SELECT 1
         FROM public.ingredient_fda_srs_observation_files AS observation_file
        WHERE observation_file.source_file_id = source_file.id
          AND (
            observation_file.source_row_number < 1
            OR observation_file.source_row_number > job.total_records
          )
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.ingredient_dataset_import_failures AS failure
         JOIN public.ingredient_fda_srs_observation_files AS observation_file
           ON observation_file.source_file_id = source_file.id
          AND observation_file.source_row_number = failure.source_row_number
        WHERE failure.job_id = job.id
          AND failure.source_file_id = source_file.id
     )
   ORDER BY job.completed_at DESC NULLS LAST, job.created_at DESC
   LIMIT 1;

  SELECT id INTO unii_job_id
    FROM public.ingredient_dataset_import_jobs
   WHERE dataset_code = 'fda_unii' AND status = 'completed'
   ORDER BY completed_at DESC NULLS LAST, created_at DESC LIMIT 1;
  SELECT id INTO cir_job_id
    FROM public.ingredient_dataset_import_jobs
   WHERE dataset_code = 'pubchem_cir' AND status = 'completed'
   ORDER BY completed_at DESC NULLS LAST, created_at DESC LIMIT 1;

  IF srs_job_id IS NOT NULL AND unii_job_id IS NOT NULL THEN
    INSERT INTO public.ingredient_dataset_identifier_links (
      job_id, from_dataset, from_record_key, to_dataset, to_identifier_type,
      to_identifier_value, match_method, status, provenance
    )
    SELECT srs_job_id, 'fda_srs', srs.source_uuid, 'fda_unii', 'fda_unii',
           srs.unii, 'exact_identifier', 'unreviewed',
           jsonb_build_object(
             'method', 'exact UNII equality',
             'srs_uuid', srs.source_uuid,
             'srs_job_id', srs_job_id,
             'unii_job_id', unii_job_id
           )
      FROM public.ingredient_fda_srs_observations AS srs
      JOIN public.ingredient_fda_srs_observation_files AS srs_observation_file
        ON srs_observation_file.observation_id = srs.id
      JOIN public.ingredient_dataset_import_files AS srs_file
        ON srs_file.id = srs_observation_file.source_file_id
      JOIN public.ingredient_dataset_import_files AS unii_file
        ON unii_file.job_id = unii_job_id
      JOIN public.ingredient_fda_unii_name_observations AS unii
        ON unii.unii = srs.unii
      JOIN public.ingredient_fda_unii_name_observation_files AS unii_observation_file
        ON unii_observation_file.observation_id = unii.id
       AND unii_observation_file.source_file_id = unii_file.id
     WHERE srs_file.job_id = srs_job_id
       AND srs.unii IS NOT NULL
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS unii_links = ROW_COUNT;
  END IF;

  IF cir_job_id IS NOT NULL AND srs_job_id IS NOT NULL THEN
    INSERT INTO public.ingredient_dataset_identifier_links (
      job_id, from_dataset, from_record_key, to_dataset, to_identifier_type,
      to_identifier_value, match_method, status, provenance
    )
    SELECT cir_job_id, 'pubchem_cir',
           annotation.anid || ':' || annotation.record_fingerprint,
           'fda_srs', 'fda_srs_uuid',
           srs.source_uuid, 'candidate', 'unreviewed',
           jsonb_build_object(
             'source_code_system', code_item ->> 'code_system',
             'source_code', code_item ->> 'code',
             'cir_job_id', cir_job_id,
             'srs_job_id', srs_job_id,
             'link', 'CID-to-source-code match requires contributor verification'
           )
      FROM public.ingredient_pubchem_cir_annotations AS annotation
      JOIN public.ingredient_pubchem_cir_annotation_files AS cir_annotation_file
        ON cir_annotation_file.annotation_id = annotation.id
      JOIN public.ingredient_dataset_import_files AS cir_file
        ON cir_file.id = cir_annotation_file.source_file_id
      JOIN public.ingredient_pubchem_cir_annotation_identifiers AS cir_identifier
        ON cir_identifier.annotation_id = annotation.id
       AND cir_identifier.identifier_type = 'pubchem_cid'
      JOIN public.ingredient_dataset_import_files AS srs_file
        ON srs_file.job_id = srs_job_id
      JOIN public.ingredient_fda_srs_observations AS srs
        ON EXISTS (
          SELECT 1
            FROM public.ingredient_fda_srs_observation_files AS srs_observation_file
           WHERE srs_observation_file.observation_id = srs.id
             AND srs_observation_file.source_file_id = srs_file.id
        )
      CROSS JOIN LATERAL jsonb_array_elements(srs.external_codes) AS code_item
     WHERE cir_file.job_id = cir_job_id
       AND upper(code_item ->> 'code_system') = 'PUBCHEM'
       AND code_item ->> 'code' = cir_identifier.identifier_value
       AND cir_identifier.identifier_value ~ '^[0-9]+$'
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS cid_candidates = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'srs_unii_links', unii_links,
    'pubchem_cid_candidates', cid_candidates,
    'srs_job_id', srs_job_id,
    'unii_job_id', unii_job_id,
    'cir_job_id', cir_job_id
  );
END;
$$;

ALTER FUNCTION public.mark_ingredient_dataset_import_file_verified(uuid, uuid, integer, text, text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mark_ingredient_dataset_import_file_verified(uuid, uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_ingredient_dataset_import_file_verified(uuid, uuid, integer, text, text)
  TO service_role;
ALTER FUNCTION public.reconcile_ingredient_dataset_identifiers()
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reconcile_ingredient_dataset_identifiers()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_ingredient_dataset_identifiers()
  TO service_role;

COMMIT;
