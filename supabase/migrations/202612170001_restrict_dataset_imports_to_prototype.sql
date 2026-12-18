BEGIN;

CREATE OR REPLACE FUNCTION public.create_ingredient_dataset_import_job(
  p_dataset_code text,
  p_created_by uuid,
  p_files jsonb,
  p_dataset_version text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  job_id_value uuid;
  file_item jsonb;
BEGIN
  IF p_dataset_code IS NULL OR p_dataset_code NOT IN ('fda_unii', 'pubchem_cir')
     OR p_created_by IS NULL
     OR jsonb_typeof(p_files) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_files) = 0 THEN
    RAISE EXCEPTION 'Invalid dataset import metadata' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.ingredient_dataset_import_jobs (
    dataset_code, dataset_version, created_by
  )
  VALUES (p_dataset_code, NULLIF(btrim(p_dataset_version), ''), p_created_by)
  RETURNING id INTO job_id_value;

  FOR file_item IN SELECT value FROM jsonb_array_elements(p_files)
  LOOP
    IF jsonb_typeof(file_item) IS DISTINCT FROM 'object'
       OR NULLIF(file_item ->> 'file_name', '') IS NULL
       OR NULLIF(file_item ->> 'relative_path', '') IS NULL
       OR NULLIF(file_item ->> 'byte_length', '') IS NULL
       OR (file_item ->> 'byte_length')::bigint < 0
       OR NULLIF(file_item ->> 'source_url', '') IS NULL
       OR (file_item ->> 'source_url') !~ '^https?://' THEN
      RAISE EXCEPTION 'Invalid dataset import file metadata' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.ingredient_dataset_import_files (
      job_id, file_name, relative_path, byte_length, source_url
    )
    VALUES (
      job_id_value,
      file_item ->> 'file_name',
      file_item ->> 'relative_path',
      (file_item ->> 'byte_length')::bigint,
      file_item ->> 'source_url'
    );
  END LOOP;
  RETURN job_id_value;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_ingredient_dataset_import_job(p_worker_id text)
RETURNS SETOF public.ingredient_dataset_import_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  job_row public.ingredient_dataset_import_jobs%ROWTYPE;
BEGIN
  IF p_worker_id IS NULL OR char_length(btrim(p_worker_id)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Invalid worker identifier' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO job_row
  FROM public.ingredient_dataset_import_jobs
  WHERE dataset_code IN ('fda_unii', 'pubchem_cir')
    AND (
      status = 'queued'
      OR (status = 'processing' AND lease_expires_at < now())
    )
  ORDER BY created_at
  LIMIT 1
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.ingredient_dataset_import_jobs
     SET status = 'processing',
         worker_id = p_worker_id,
         retry_count = retry_count + CASE WHEN status = 'processing' THEN 1 ELSE 0 END,
         lease_expires_at = now() + interval '2 minutes',
         last_heartbeat_at = now(),
         started_at = COALESCE(started_at, now())
   WHERE id = job_row.id
  RETURNING * INTO job_row;
  RETURN NEXT job_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_ingredient_dataset_import_job_status(
  p_job_id uuid,
  p_status text,
  p_actor_id uuid
)
RETURNS public.ingredient_dataset_import_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  job_row public.ingredient_dataset_import_jobs%ROWTYPE;
BEGIN
  IF p_status NOT IN ('paused', 'queued', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid dataset job state transition' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO job_row
    FROM public.ingredient_dataset_import_jobs
   WHERE id = p_job_id
     AND created_by = p_actor_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dataset import job was not found or is not controllable' USING ERRCODE = 'P0002';
  END IF;
  IF job_row.dataset_code = 'fda_srs' THEN
    RAISE EXCEPTION 'FDA SRS job controls are unavailable in this prototype'
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.ingredient_dataset_import_jobs
     SET status = p_status,
         worker_id = NULL,
         lease_expires_at = NULL,
         completed_at = CASE WHEN p_status = 'cancelled' THEN now() ELSE completed_at END
   WHERE id = p_job_id
     AND created_by = p_actor_id
     AND (
       (p_status = 'paused' AND status IN ('queued', 'processing'))
       OR (p_status = 'queued' AND status = 'paused')
       OR (p_status = 'cancelled' AND status IN ('queued', 'processing', 'paused'))
     )
  RETURNING * INTO job_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dataset import job was not found or is not controllable' USING ERRCODE = 'P0002';
  END IF;
  IF p_status = 'cancelled' THEN
    UPDATE public.ingredient_dataset_import_files
       SET status = 'pending'
     WHERE job_id = p_job_id AND status = 'processing';
  END IF;
  RETURN job_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.recover_failed_dataset_import_job(
  p_job_id uuid,
  p_actor_id uuid,
  p_expected_sha256 text
)
RETURNS public.ingredient_dataset_import_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'FDA SRS recovery is unavailable in this prototype'
    USING ERRCODE = '55000';
END;
$$;

ALTER FUNCTION public.create_ingredient_dataset_import_job(text, uuid, jsonb, text)
  OWNER TO postgres;
ALTER FUNCTION public.claim_ingredient_dataset_import_job(text)
  OWNER TO postgres;
ALTER FUNCTION public.set_ingredient_dataset_import_job_status(uuid, text, uuid)
  OWNER TO postgres;
ALTER FUNCTION public.recover_failed_dataset_import_job(uuid, uuid, text)
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_ingredient_dataset_import_job(text, uuid, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.claim_ingredient_dataset_import_job(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_ingredient_dataset_import_job_status(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.recover_failed_dataset_import_job(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_ingredient_dataset_import_job(text, uuid, jsonb, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ingredient_dataset_import_job(text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.set_ingredient_dataset_import_job_status(uuid, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.recover_failed_dataset_import_job(uuid, uuid, text)
  TO service_role;

COMMIT;
