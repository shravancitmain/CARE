BEGIN;

CREATE TABLE public.external_data_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  barcode text NOT NULL CHECK (
    barcode = btrim(barcode)
    AND barcode ~ '^[0-9]+$'
    AND char_length(barcode) IN (8, 12, 13, 14)
  ),
  source text NOT NULL CHECK (source IN ('open_beauty_facts')),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'completed', 'failed', 'needs_review')
  ),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  error_code text,
  error_message text,
  result_reference text,
  result_payload jsonb,
  retrieval_path text CHECK (
    retrieval_path IS NULL OR retrieval_path IN (
      'n8n',
      'direct_open_beauty_facts',
      'direct_open_beauty_facts_fallback'
    )
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX idx_external_data_jobs_user_created
  ON public.external_data_jobs (user_id, created_at DESC);
CREATE INDEX idx_external_data_jobs_status_created
  ON public.external_data_jobs (status, created_at);

CREATE TRIGGER trg_external_data_jobs_set_updated_at
  BEFORE UPDATE ON public.external_data_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.external_data_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY external_data_jobs_select_own
  ON public.external_data_jobs
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY external_data_jobs_insert_own_pending
  ON public.external_data_jobs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND status = 'pending'
    AND attempt_count = 0
    AND error_code IS NULL
    AND error_message IS NULL
    AND result_reference IS NULL
    AND result_payload IS NULL
    AND retrieval_path IS NULL
    AND completed_at IS NULL
  );

REVOKE ALL ON TABLE public.external_data_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.external_data_jobs TO authenticated;
GRANT INSERT (request_id, user_id, barcode, source)
  ON TABLE public.external_data_jobs TO authenticated;
GRANT ALL ON TABLE public.external_data_jobs TO service_role;

CREATE OR REPLACE FUNCTION public.complete_external_data_job(
  p_request_id uuid,
  p_evidence jsonb,
  p_result_payload jsonb,
  p_job_status text,
  p_retrieval_path text
)
RETURNS TABLE (evidence_id uuid, job_status text, was_duplicate boolean)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  job_row public.external_data_jobs%ROWTYPE;
  source_id uuid;
  new_evidence_id uuid;
BEGIN
  IF p_job_status IS NULL OR p_job_status NOT IN ('completed', 'needs_review') THEN
    RAISE EXCEPTION 'Invalid completed job status' USING ERRCODE = '22023';
  END IF;

  IF p_retrieval_path IS NULL OR p_retrieval_path NOT IN (
    'n8n',
    'direct_open_beauty_facts',
    'direct_open_beauty_facts_fallback'
  ) THEN
    RAISE EXCEPTION 'Invalid external retrieval path' USING ERRCODE = '22023';
  END IF;

  IF p_evidence IS NULL
     OR jsonb_typeof(p_evidence) <> 'object'
     OR p_result_payload IS NULL
     OR jsonb_typeof(p_result_payload) <> 'object' THEN
    RAISE EXCEPTION 'Invalid external result payload' USING ERRCODE = '22023';
  END IF;

  IF p_evidence ->> 'evidence_status' IS NULL
     OR p_evidence ->> 'evidence_status' NOT IN (
    'Source-reported',
    'Conflicting',
    'Incomplete',
    'Needs review'
  ) THEN
    RAISE EXCEPTION 'Invalid external evidence status' USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO job_row
    FROM public.external_data_jobs
   WHERE request_id = p_request_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'External data job was not found' USING ERRCODE = 'P0002';
  END IF;

  IF job_row.status IN ('completed', 'needs_review') THEN
    RETURN QUERY
      SELECT NULLIF(job_row.result_reference, '')::uuid, job_row.status, true;
    RETURN;
  END IF;

  IF job_row.status NOT IN ('pending', 'processing') THEN
    RAISE EXCEPTION 'External data job is not processable' USING ERRCODE = '55000';
  END IF;

  IF job_row.source <> 'open_beauty_facts'
     OR (p_evidence ->> 'barcode') IS DISTINCT FROM job_row.barcode THEN
    RAISE EXCEPTION 'External result does not match the requested job' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.data_sources (code, name, source_type, base_url)
  VALUES (
    'open_beauty_facts',
    'Open Beauty Facts',
    'public_api',
    'https://world.openbeautyfacts.org'
  )
  ON CONFLICT (code) DO NOTHING;

  SELECT id
    INTO source_id
    FROM public.data_sources
   WHERE code = 'open_beauty_facts';

  INSERT INTO public.evidence_records (
    data_source_id,
    product_id,
    product_version_id,
    barcode,
    external_record_id,
    source_url,
    original_product_name,
    original_brand,
    original_category,
    original_ingredient_text,
    original_variant_info,
    raw_payload,
    evidence_status,
    conflict_notes,
    retrieved_at
  )
  VALUES (
    source_id,
    NULLIF(p_evidence ->> 'product_id', '')::uuid,
    NULLIF(p_evidence ->> 'product_version_id', '')::uuid,
    p_evidence ->> 'barcode',
    p_evidence ->> 'external_record_id',
    p_evidence ->> 'source_url',
    p_evidence ->> 'original_product_name',
    p_evidence ->> 'original_brand',
    p_evidence ->> 'original_category',
    p_evidence ->> 'original_ingredient_text',
    p_evidence ->> 'original_variant_info',
    p_evidence -> 'raw_payload',
    p_evidence ->> 'evidence_status',
    p_evidence ->> 'conflict_notes',
    COALESCE(NULLIF(p_evidence ->> 'retrieved_at', '')::timestamptz, now())
  )
  RETURNING id INTO new_evidence_id;

  UPDATE public.external_data_jobs
     SET status = p_job_status,
         error_code = NULL,
         error_message = NULL,
         result_reference = new_evidence_id::text,
         result_payload = p_result_payload,
         retrieval_path = p_retrieval_path,
         completed_at = now()
   WHERE id = job_row.id;

  RETURN QUERY SELECT new_evidence_id, p_job_status, false;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_external_data_job(uuid, jsonb, jsonb, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_external_data_job(uuid, jsonb, jsonb, text, text)
  TO service_role;

COMMIT;
