BEGIN;

CREATE FUNCTION public.recover_failed_dataset_import_job(
  p_job_id uuid,
  p_actor_id uuid,
  p_expected_sha256 text
)
RETURNS public.ingredient_dataset_import_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  job_row public.ingredient_dataset_import_jobs%ROWTYPE;
  file_row public.ingredient_dataset_import_files%ROWTYPE;
  file_count bigint;
BEGIN
  IF p_job_id IS NULL
     OR p_actor_id IS NULL
     OR p_expected_sha256 IS NULL
     OR p_expected_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid dataset recovery request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO job_row
    FROM public.ingredient_dataset_import_jobs
   WHERE id = p_job_id
   FOR UPDATE;
  IF NOT FOUND OR job_row.created_by IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Dataset import job was not found' USING ERRCODE = 'P0002';
  END IF;
  IF job_row.dataset_code <> 'fda_srs' THEN
    RAISE EXCEPTION 'Only FDA SRS jobs can use this recovery function' USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO file_count
    FROM public.ingredient_dataset_import_files
   WHERE job_id = p_job_id;
  IF file_count <> 1 THEN
    RAISE EXCEPTION 'FDA SRS recovery requires exactly one source file' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO file_row
    FROM public.ingredient_dataset_import_files
   WHERE job_id = p_job_id
   FOR UPDATE;
  IF file_row.file_name NOT IN (
       'other-substance-0001-of-0001.json',
       'other-substance-0001-of-0001.json.gz'
     )
     OR file_row.sha256 IS DISTINCT FROM p_expected_sha256 THEN
    RAISE EXCEPTION 'FDA SRS source checksum does not match the stored import file'
      USING ERRCODE = '22023';
  END IF;

  IF job_row.status = 'queued' THEN
    RETURN job_row;
  END IF;
  IF job_row.status <> 'failed' THEN
    RAISE EXCEPTION 'Dataset import job is not recoverable in its current state'
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.ingredient_dataset_import_jobs
     SET status = 'queued',
         worker_id = NULL,
         lease_expires_at = NULL,
         completed_at = NULL
   WHERE id = p_job_id
     AND status = 'failed'
  RETURNING * INTO job_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dataset import job changed during recovery'
      USING ERRCODE = '55000';
  END IF;

  RETURN job_row;
END;
$$;

COMMENT ON FUNCTION public.recover_failed_dataset_import_job(uuid, uuid, text) IS
  'Requeues an owned failed FDA SRS job only after the backend verifies the pinned source checksum. Preserves its checkpoint, counters, batches, observations, and failure rows; a queued retry is idempotent.';

ALTER FUNCTION public.recover_failed_dataset_import_job(uuid, uuid, text)
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.recover_failed_dataset_import_job(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recover_failed_dataset_import_job(uuid, uuid, text)
  TO service_role;

COMMIT;
