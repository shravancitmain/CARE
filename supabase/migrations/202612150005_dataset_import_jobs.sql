-- One-shot transactional migration. If application fails, check migration
-- history and catalog state before recovery; do not rerun partial statements
-- or add IF NOT EXISTS guards that conceal drift.
BEGIN;

INSERT INTO public.data_sources (code, name, source_type, base_url)
VALUES
  ('openfda_srs', 'openFDA Substance Registration System', 'regulatory_reference', 'https://open.fda.gov/apis/other/substance/'),
  ('openfda_unii', 'openFDA UNII listing', 'regulatory_reference', 'https://open.fda.gov/apis/other/unii/')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE public.ingredient_dataset_import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_code text NOT NULL CHECK (dataset_code IN ('fda_srs', 'fda_unii', 'pubchem_cir')),
  dataset_version text,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'paused', 'completed', 'completed_with_errors', 'failed', 'cancelled')),
  total_records bigint NOT NULL DEFAULT 0 CHECK (total_records >= 0),
  processed_records bigint NOT NULL DEFAULT 0 CHECK (processed_records >= 0),
  imported_records bigint NOT NULL DEFAULT 0 CHECK (imported_records >= 0),
  duplicate_records bigint NOT NULL DEFAULT 0 CHECK (duplicate_records >= 0),
  conflict_records bigint NOT NULL DEFAULT 0 CHECK (conflict_records >= 0),
  failed_records bigint NOT NULL DEFAULT 0 CHECK (failed_records >= 0),
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(checkpoint) = 'object'),
  error_summary jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(error_summary) = 'array'),
  worker_id text,
  lease_expires_at timestamptz,
  last_heartbeat_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ingredient_dataset_import_jobs_status_lease
  ON public.ingredient_dataset_import_jobs (status, lease_expires_at, created_at);
CREATE INDEX idx_ingredient_dataset_import_jobs_owner_created
  ON public.ingredient_dataset_import_jobs (created_by, created_at DESC);

CREATE TRIGGER trg_ingredient_dataset_import_jobs_set_updated_at
  BEFORE UPDATE ON public.ingredient_dataset_import_jobs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.ingredient_dataset_import_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_jobs(id) ON DELETE RESTRICT,
  file_name text NOT NULL CHECK (file_name = btrim(file_name) AND file_name <> ''),
  relative_path text NOT NULL CHECK (relative_path = btrim(relative_path) AND relative_path <> ''),
  byte_length bigint NOT NULL CHECK (byte_length >= 0),
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  source_url text NOT NULL CHECK (source_url ~ '^https?://'),
  record_count bigint NOT NULL DEFAULT 0 CHECK (record_count >= 0),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_dataset_import_file UNIQUE (job_id, file_name)
);

CREATE TABLE public.ingredient_dataset_import_failures (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_jobs(id) ON DELETE RESTRICT,
  source_file_id uuid REFERENCES public.ingredient_dataset_import_files(id) ON DELETE RESTRICT,
  source_row_number bigint CHECK (source_row_number IS NULL OR source_row_number > 0),
  source_record_key text,
  error_code text NOT NULL CHECK (error_code = btrim(error_code) AND error_code <> ''),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_dataset_failure UNIQUE (job_id, source_file_id, source_row_number, error_code)
);

CREATE TABLE public.ingredient_dataset_import_batches (
  job_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_jobs(id) ON DELETE RESTRICT,
  source_file_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_files(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  checkpoint jsonb NOT NULL CHECK (jsonb_typeof(checkpoint) = 'object'),
  processed_records bigint NOT NULL DEFAULT 0 CHECK (processed_records >= 0),
  imported_records bigint NOT NULL DEFAULT 0 CHECK (imported_records >= 0),
  duplicate_records bigint NOT NULL DEFAULT 0 CHECK (duplicate_records >= 0),
  conflict_records bigint NOT NULL DEFAULT 0 CHECK (conflict_records >= 0),
  failed_records bigint NOT NULL DEFAULT 0 CHECK (failed_records >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, source_file_id, batch_id)
);

COMMENT ON COLUMN public.ingredient_dataset_import_batches.payload_sha256 IS
  'Canonical backend SHA-256 of job, file, dataset, records, failures, and checkpoint; prevents reusing a batch key with different input.';

CREATE TABLE public.ingredient_fda_srs_observations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_uuid text NOT NULL CHECK (source_uuid = btrim(source_uuid) AND source_uuid <> ''),
  source_version text NOT NULL CHECK (source_version = btrim(source_version) AND source_version <> ''),
  unii text,
  substance_class text,
  definition_type text,
  definition_level text,
  names jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(names) = 'array'),
  external_codes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(external_codes) = 'array'),
  source_references jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(source_references) = 'array'),
  relationships jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(relationships) = 'array'),
  structure_summary jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(structure_summary) = 'object'),
  properties jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(properties) = 'array'),
  class_specific jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(class_specific) = 'object'),
  validation_warnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(validation_warnings) = 'array'),
  source_file_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_files(id) ON DELETE RESTRICT,
  source_row_number bigint NOT NULL CHECK (source_row_number > 0),
  record_fingerprint text NOT NULL CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_fda_srs_observation UNIQUE (source_uuid, record_fingerprint)
);

CREATE INDEX idx_ingredient_fda_srs_unii ON public.ingredient_fda_srs_observations (unii);
CREATE INDEX idx_ingredient_fda_srs_class ON public.ingredient_fda_srs_observations (substance_class);

CREATE TABLE public.ingredient_fda_srs_observation_files (
  observation_id bigint NOT NULL REFERENCES public.ingredient_fda_srs_observations(id) ON DELETE RESTRICT,
  source_file_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_files(id) ON DELETE RESTRICT,
  source_row_number bigint NOT NULL CHECK (source_row_number > 0),
  PRIMARY KEY (observation_id, source_file_id, source_row_number)
);
CREATE INDEX idx_ingredient_fda_srs_observation_files_source
  ON public.ingredient_fda_srs_observation_files (source_file_id);

CREATE TABLE public.ingredient_fda_unii_name_observations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unii text NOT NULL CHECK (unii ~ '^[A-Z0-9]{10}$'),
  substance_name text NOT NULL CHECK (char_length(btrim(substance_name)) > 0),
  normalized_name text NOT NULL CHECK (normalized_name = lower(btrim(normalized_name))),
  source_file_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_files(id) ON DELETE RESTRICT,
  source_row_number bigint NOT NULL CHECK (source_row_number > 0),
  record_fingerprint text NOT NULL CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_fda_unii_name_observation UNIQUE (unii, normalized_name, record_fingerprint)
);

CREATE INDEX idx_ingredient_fda_unii_lookup
  ON public.ingredient_fda_unii_name_observations (unii);
CREATE INDEX idx_ingredient_fda_unii_name
  ON public.ingredient_fda_unii_name_observations (normalized_name);

CREATE TABLE public.ingredient_fda_unii_name_observation_files (
  observation_id bigint NOT NULL REFERENCES public.ingredient_fda_unii_name_observations(id) ON DELETE RESTRICT,
  source_file_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_files(id) ON DELETE RESTRICT,
  source_row_number bigint NOT NULL CHECK (source_row_number > 0),
  PRIMARY KEY (observation_id, source_file_id, source_row_number)
);
CREATE INDEX idx_ingredient_fda_unii_observation_files_source
  ON public.ingredient_fda_unii_name_observation_files (source_file_id);

CREATE TABLE public.ingredient_pubchem_cir_annotations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  anid text NOT NULL CHECK (anid = btrim(anid) AND anid <> ''),
  source_id text NOT NULL CHECK (source_id = btrim(source_id) AND source_id <> ''),
  annotation_name text NOT NULL CHECK (char_length(btrim(annotation_name)) > 0),
  cosmetics_section jsonb CHECK (cosmetics_section IS NULL OR jsonb_typeof(cosmetics_section) = 'object'),
  uses_section jsonb CHECK (uses_section IS NULL OR jsonb_typeof(uses_section) = 'object'),
  source_urls jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(source_urls) = 'array'),
  license_urls jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(license_urls) = 'array'),
  supporting_references jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(supporting_references) = 'array'),
  original_records jsonb NOT NULL CHECK (jsonb_typeof(original_records) = 'array'),
  is_conflicting boolean NOT NULL DEFAULT false,
  source_file_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_files(id) ON DELETE RESTRICT,
  source_row_number bigint NOT NULL CHECK (source_row_number > 0),
  reference_record_id uuid REFERENCES public.ingredient_reference_records(id) ON DELETE RESTRICT,
  record_fingerprint text NOT NULL CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_pubchem_cir_annotation UNIQUE (anid, record_fingerprint)
);

CREATE INDEX idx_ingredient_pubchem_cir_anid ON public.ingredient_pubchem_cir_annotations (anid);
CREATE INDEX idx_ingredient_pubchem_cir_reference
  ON public.ingredient_pubchem_cir_annotations (reference_record_id)
  WHERE reference_record_id IS NOT NULL;

CREATE TABLE public.ingredient_pubchem_cir_annotation_identifiers (
  annotation_id bigint NOT NULL REFERENCES public.ingredient_pubchem_cir_annotations(id) ON DELETE RESTRICT,
  identifier_type text NOT NULL CHECK (identifier_type IN ('pubchem_cid', 'pubchem_refchem_id')),
  identifier_value text NOT NULL CHECK (identifier_value = btrim(identifier_value) AND identifier_value <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (annotation_id, identifier_type, identifier_value)
);

CREATE INDEX idx_ingredient_pubchem_cir_identifier
  ON public.ingredient_pubchem_cir_annotation_identifiers (identifier_type, identifier_value);

CREATE TABLE public.ingredient_pubchem_cir_annotation_files (
  annotation_id bigint NOT NULL REFERENCES public.ingredient_pubchem_cir_annotations(id) ON DELETE RESTRICT,
  source_file_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_files(id) ON DELETE RESTRICT,
  source_row_number bigint NOT NULL CHECK (source_row_number > 0),
  section_heading text NOT NULL CHECK (section_heading IN ('Cosmetics', 'Uses')),
  PRIMARY KEY (annotation_id, source_file_id, section_heading, source_row_number)
);

CREATE TABLE public.ingredient_dataset_identifier_links (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES public.ingredient_dataset_import_jobs(id) ON DELETE RESTRICT,
  from_dataset text NOT NULL CHECK (from_dataset IN ('fda_srs', 'fda_unii', 'pubchem_cir')),
  from_record_key text NOT NULL,
  to_dataset text NOT NULL CHECK (to_dataset IN ('fda_srs', 'fda_unii', 'pubchem_cir')),
  to_identifier_type text NOT NULL CHECK (
    to_identifier_type IN ('fda_unii', 'pubchem_cid', 'pubchem_refchem_id', 'pubchem_anid', 'fda_srs_uuid')
  ),
  to_identifier_value text NOT NULL CHECK (to_identifier_value = btrim(to_identifier_value) AND to_identifier_value <> ''),
  match_method text NOT NULL CHECK (match_method IN ('exact_identifier', 'candidate')),
  status text NOT NULL DEFAULT 'unreviewed' CHECK (status IN ('unreviewed', 'reviewed', 'conflicting', 'rejected')),
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(provenance) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_dataset_identifier_link
    UNIQUE (job_id, from_dataset, from_record_key, to_dataset, to_identifier_type, to_identifier_value)
);

CREATE INDEX idx_ingredient_dataset_identifier_link_target
  ON public.ingredient_dataset_identifier_links (to_dataset, to_identifier_type, to_identifier_value);

ALTER TABLE public.ingredient_dataset_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_dataset_import_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_dataset_import_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_dataset_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_fda_srs_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_fda_srs_observation_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_fda_unii_name_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_fda_unii_name_observation_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_pubchem_cir_annotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_pubchem_cir_annotation_identifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_pubchem_cir_annotation_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_dataset_identifier_links ENABLE ROW LEVEL SECURITY;

CREATE POLICY ingredient_dataset_import_jobs_select_own
  ON public.ingredient_dataset_import_jobs FOR SELECT TO authenticated
  USING (auth.uid() = created_by);

REVOKE ALL ON TABLE
  public.ingredient_dataset_import_jobs,
  public.ingredient_dataset_import_files,
  public.ingredient_dataset_import_failures,
  public.ingredient_dataset_import_batches,
  public.ingredient_fda_srs_observations,
  public.ingredient_fda_unii_name_observations,
  public.ingredient_pubchem_cir_annotations,
  public.ingredient_pubchem_cir_annotation_identifiers,
  public.ingredient_pubchem_cir_annotation_files,
  public.ingredient_dataset_identifier_links,
  public.ingredient_fda_srs_observation_files,
  public.ingredient_fda_unii_name_observation_files
FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ingredient_dataset_import_jobs TO authenticated;
GRANT SELECT, UPDATE ON TABLE
  public.ingredient_dataset_import_jobs,
  public.ingredient_dataset_import_files,
  public.ingredient_dataset_import_failures,
  public.ingredient_fda_srs_observations,
  public.ingredient_fda_unii_name_observations,
  public.ingredient_pubchem_cir_annotations,
  public.ingredient_pubchem_cir_annotation_identifiers,
  public.ingredient_pubchem_cir_annotation_files,
  public.ingredient_dataset_identifier_links
TO service_role;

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
  IF p_dataset_code IS NULL OR p_dataset_code NOT IN ('fda_srs', 'fda_unii', 'pubchem_cir')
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
  WHERE status = 'queued'
     OR (status = 'processing' AND lease_expires_at < now())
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
DECLARE
  job_row public.ingredient_dataset_import_jobs%ROWTYPE;
  record_item jsonb;
  failure_item jsonb;
  imported_count bigint := 0;
  duplicate_count bigint := 0;
  processed_count bigint := 0;
  inserted_id bigint;
  record_inserted boolean;
  identifier_item jsonb;
  section_item jsonb;
  conflict_count bigint := 0;
  batch_row public.ingredient_dataset_import_batches%ROWTYPE;
BEGIN
  IF jsonb_typeof(p_records) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_failures) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_checkpoint) IS DISTINCT FROM 'object'
     OR p_payload_sha256 IS NULL
     OR p_payload_sha256 !~ '^[0-9a-f]{64}$'
     OR p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Invalid dataset import batch' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO job_row
    FROM public.ingredient_dataset_import_jobs
   WHERE id = p_job_id
     AND status = 'processing'
     AND worker_id = p_worker_id
   FOR UPDATE;
  IF NOT FOUND OR job_row.dataset_code <> p_dataset_code THEN
    RAISE EXCEPTION 'Dataset import job is not processable' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ingredient_dataset_import_files
     WHERE id = p_file_id AND job_id = p_job_id
  ) THEN
    RAISE EXCEPTION 'Dataset import file does not belong to this job' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.ingredient_dataset_import_batches (
    job_id, source_file_id, batch_id, payload_sha256, checkpoint
  )
  VALUES (p_job_id, p_file_id, p_batch_id, p_payload_sha256, p_checkpoint)
  ON CONFLICT DO NOTHING
  RETURNING * INTO batch_row;
  IF NOT FOUND THEN
    SELECT * INTO batch_row
      FROM public.ingredient_dataset_import_batches
     WHERE job_id = p_job_id
       AND source_file_id = p_file_id
       AND batch_id = p_batch_id;
    IF batch_row.payload_sha256 IS DISTINCT FROM p_payload_sha256 THEN
      RAISE EXCEPTION 'Batch identifier was reused with a different payload'
        USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object(
      'processed', batch_row.processed_records,
      'imported', batch_row.imported_records,
      'duplicates', batch_row.duplicate_records,
      'conflicts', batch_row.conflict_records,
      'failed', batch_row.failed_records
    );
  END IF;

  FOR record_item IN SELECT value FROM jsonb_array_elements(p_records)
  LOOP
    inserted_id := NULL;
    record_inserted := false;
    IF p_dataset_code = 'fda_srs' THEN
      INSERT INTO public.ingredient_fda_srs_observations (
        source_uuid, source_version, unii, substance_class, definition_type, definition_level,
        names, external_codes, source_references, relationships, structure_summary, properties,
        class_specific, validation_warnings, source_file_id, source_row_number, record_fingerprint
      )
      VALUES (
        record_item ->> 'source_uuid',
        COALESCE(NULLIF(record_item ->> 'source_version', ''), 'unknown'),
        NULLIF(record_item ->> 'unii', ''),
        NULLIF(record_item ->> 'substance_class', ''),
        NULLIF(record_item ->> 'definition_type', ''),
        NULLIF(record_item ->> 'definition_level', ''),
        COALESCE(record_item -> 'names', '[]'::jsonb),
        COALESCE(record_item -> 'external_codes', '[]'::jsonb),
        COALESCE(record_item -> 'source_references', '[]'::jsonb),
        COALESCE(record_item -> 'relationships', '[]'::jsonb),
        COALESCE(record_item -> 'structure_summary', '{}'::jsonb),
        COALESCE(record_item -> 'properties', '[]'::jsonb),
        COALESCE(record_item -> 'class_specific', '{}'::jsonb),
        COALESCE(record_item -> 'validation_warnings', '[]'::jsonb),
        p_file_id,
        (record_item ->> 'source_row_number')::bigint,
        record_item ->> 'record_fingerprint'
      )
      ON CONFLICT (source_uuid, record_fingerprint) DO NOTHING
      RETURNING id INTO inserted_id;
      record_inserted := inserted_id IS NOT NULL;
      IF inserted_id IS NULL THEN
        SELECT id INTO inserted_id
          FROM public.ingredient_fda_srs_observations
         WHERE source_uuid = record_item ->> 'source_uuid'
           AND record_fingerprint = record_item ->> 'record_fingerprint';
      END IF;
      IF inserted_id IS NOT NULL THEN
        INSERT INTO public.ingredient_fda_srs_observation_files (
          observation_id, source_file_id, source_row_number
        )
        VALUES (
          inserted_id, p_file_id, (record_item ->> 'source_row_number')::bigint
        )
        ON CONFLICT DO NOTHING;
      END IF;
    ELSIF p_dataset_code = 'fda_unii' THEN
      INSERT INTO public.ingredient_fda_unii_name_observations (
        unii, substance_name, normalized_name, source_file_id, source_row_number, record_fingerprint
      )
      VALUES (
        record_item ->> 'unii',
        record_item ->> 'substance_name',
        lower(btrim(record_item ->> 'substance_name')),
        p_file_id,
        (record_item ->> 'source_row_number')::bigint,
        record_item ->> 'record_fingerprint'
      )
      ON CONFLICT (unii, normalized_name, record_fingerprint) DO NOTHING
      RETURNING id INTO inserted_id;
      record_inserted := inserted_id IS NOT NULL;
      IF inserted_id IS NULL THEN
        SELECT id INTO inserted_id
          FROM public.ingredient_fda_unii_name_observations
         WHERE unii = record_item ->> 'unii'
           AND normalized_name = lower(btrim(record_item ->> 'substance_name'))
           AND record_fingerprint = record_item ->> 'record_fingerprint';
      END IF;
      IF inserted_id IS NOT NULL THEN
        INSERT INTO public.ingredient_fda_unii_name_observation_files (
          observation_id, source_file_id, source_row_number
        )
        VALUES (
          inserted_id, p_file_id, (record_item ->> 'source_row_number')::bigint
        )
        ON CONFLICT DO NOTHING;
      END IF;
    ELSIF p_dataset_code = 'pubchem_cir' THEN
      IF EXISTS (
        SELECT 1
          FROM jsonb_array_elements(
            COALESCE(record_item -> 'source_file_rows', '[]'::jsonb)
          ) AS source_row(value)
          LEFT JOIN public.ingredient_dataset_import_files AS source_file
            ON source_file.id = NULLIF(source_row.value ->> 'source_file_id', '')::uuid
         WHERE source_file.job_id IS DISTINCT FROM p_job_id
      ) THEN
        RAISE EXCEPTION 'CIR source row file does not belong to this import job'
          USING ERRCODE = '22023';
      END IF;
      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(
            COALESCE(record_item -> 'source_file_rows', '[]'::jsonb)
          ) AS source_row(value)
          JOIN public.ingredient_dataset_import_files AS source_file
            ON source_file.id = NULLIF(source_row.value ->> 'source_file_id', '')::uuid
           AND source_file.job_id = p_job_id
         WHERE source_row.value ->> 'source_file_id' = record_item ->> 'source_file_id'
           AND NULLIF(source_row.value ->> 'source_row_number', '')::bigint =
               NULLIF(record_item ->> 'source_row_number', '')::bigint
      ) THEN
        RAISE EXCEPTION 'CIR parent provenance must identify one of its source rows'
          USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.ingredient_pubchem_cir_annotations (
        anid, source_id, annotation_name, cosmetics_section, uses_section,
        source_urls, license_urls, supporting_references, original_records,
        is_conflicting, source_file_id, source_row_number, record_fingerprint
      )
      VALUES (
        record_item ->> 'anid',
        record_item ->> 'source_id',
        record_item ->> 'annotation_name',
        record_item -> 'cosmetics_section',
        record_item -> 'uses_section',
        COALESCE(record_item -> 'source_urls', '[]'::jsonb),
        COALESCE(record_item -> 'license_urls', '[]'::jsonb),
        COALESCE(record_item -> 'supporting_references', '[]'::jsonb),
        COALESCE(record_item -> 'original_records', '[]'::jsonb),
        COALESCE((record_item ->> 'is_conflicting')::boolean, false),
        (record_item ->> 'source_file_id')::uuid,
        (record_item ->> 'source_row_number')::bigint,
        record_item ->> 'record_fingerprint'
      )
      ON CONFLICT (anid, record_fingerprint) DO NOTHING
      RETURNING id INTO inserted_id;
      record_inserted := inserted_id IS NOT NULL;
      IF COALESCE((record_item ->> 'is_conflicting')::boolean, false) THEN
        conflict_count := conflict_count + 1;
      END IF;
      IF inserted_id IS NULL THEN
        SELECT id INTO inserted_id
          FROM public.ingredient_pubchem_cir_annotations
         WHERE anid = record_item ->> 'anid'
           AND record_fingerprint = record_item ->> 'record_fingerprint';
      END IF;
      IF inserted_id IS NOT NULL THEN
        FOR identifier_item IN SELECT value FROM jsonb_array_elements(COALESCE(record_item -> 'identifiers', '[]'::jsonb))
        LOOP
          INSERT INTO public.ingredient_pubchem_cir_annotation_identifiers (
            annotation_id, identifier_type, identifier_value
          )
          VALUES (
            inserted_id,
            identifier_item ->> 'identifier_type',
            identifier_item ->> 'identifier_value'
          )
          ON CONFLICT DO NOTHING;
        END LOOP;
        FOR section_item IN SELECT value FROM jsonb_array_elements(COALESCE(record_item -> 'source_file_rows', '[]'::jsonb))
        LOOP
          INSERT INTO public.ingredient_pubchem_cir_annotation_files (
            annotation_id, source_file_id, source_row_number, section_heading
          )
          VALUES (
            inserted_id,
            (section_item ->> 'source_file_id')::uuid,
            (section_item ->> 'source_row_number')::bigint,
            section_item ->> 'section_heading'
          )
          ON CONFLICT DO NOTHING;
        END LOOP;
      END IF;

    ELSE
      RAISE EXCEPTION 'Unsupported dataset code' USING ERRCODE = '22023';
    END IF;

    IF NOT record_inserted THEN duplicate_count := duplicate_count + 1;
    ELSE imported_count := imported_count + 1; END IF;
  END LOOP;

  FOR failure_item IN SELECT value FROM jsonb_array_elements(p_failures)
  LOOP
    INSERT INTO public.ingredient_dataset_import_failures (
      job_id, source_file_id, source_row_number, source_record_key, error_code, details
    )
    VALUES (
      p_job_id, p_file_id,
      NULLIF(failure_item ->> 'source_row_number', '')::bigint,
      NULLIF(failure_item ->> 'source_record_key', ''),
      failure_item ->> 'error_code',
      COALESCE(failure_item -> 'details', '{}'::jsonb)
    )
    ON CONFLICT (job_id, source_file_id, source_row_number, error_code) DO NOTHING;
  END LOOP;

  SELECT count(DISTINCT source_row_number)::bigint
    INTO processed_count
    FROM (
      SELECT source_record.value ->> 'source_row_number' AS source_row_number
        FROM jsonb_array_elements(p_records) AS source_record(value)
      UNION ALL
      SELECT source_failure.value ->> 'source_row_number' AS source_row_number
        FROM jsonb_array_elements(p_failures) AS source_failure(value)
    ) AS source_rows
   WHERE source_row_number IS NOT NULL;
  UPDATE public.ingredient_dataset_import_jobs
     SET checkpoint = p_checkpoint,
         processed_records = processed_records + processed_count,
         imported_records = imported_records + imported_count,
         duplicate_records = duplicate_records + duplicate_count
           + COALESCE(NULLIF(p_checkpoint ->> 'duplicate_delta', '')::bigint, 0),
         conflict_records = conflict_records + conflict_count,
         failed_records = failed_records + jsonb_array_length(p_failures),
         total_records = GREATEST(total_records, COALESCE(NULLIF(p_checkpoint ->> 'total_records', '')::bigint, 0)),
         last_heartbeat_at = now(),
         lease_expires_at = now() + interval '2 minutes'
   WHERE id = p_job_id;
  UPDATE public.ingredient_dataset_import_files
     SET record_count = record_count + processed_count,
         status = 'processing'
   WHERE id = p_file_id;
  UPDATE public.ingredient_dataset_import_batches
     SET processed_records = processed_count,
         imported_records = imported_count,
         duplicate_records = duplicate_count
           + COALESCE(NULLIF(p_checkpoint ->> 'duplicate_delta', '')::bigint, 0),
         conflict_records = conflict_count,
         failed_records = jsonb_array_length(p_failures)
   WHERE job_id = p_job_id
     AND source_file_id = p_file_id
     AND batch_id = p_batch_id;

  RETURN jsonb_build_object(
    'processed', processed_count,
    'imported', imported_count,
    'duplicates', duplicate_count,
    'conflicts', conflict_count,
    'failed', jsonb_array_length(p_failures)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_ingredient_dataset_import_job(
  p_job_id uuid,
  p_status text,
  p_error_summary jsonb,
  p_worker_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  job_row public.ingredient_dataset_import_jobs%ROWTYPE;
BEGIN
  IF p_status NOT IN ('completed', 'completed_with_errors', 'failed', 'cancelled')
     OR p_worker_id IS NULL
     OR jsonb_typeof(p_error_summary) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid dataset import completion state' USING ERRCODE = '22023';
  END IF;
  UPDATE public.ingredient_dataset_import_jobs
     SET status = p_status,
         error_summary = p_error_summary,
         worker_id = NULL,
         lease_expires_at = NULL,
         completed_at = now()
   WHERE id = p_job_id
     AND status = 'processing'
     AND worker_id = p_worker_id
  RETURNING * INTO job_row;
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE public.ingredient_dataset_import_files
     SET status = CASE
       WHEN status = 'completed' THEN 'completed'
       WHEN job_row.status = 'failed' AND status = 'processing' THEN 'failed'
       WHEN job_row.status = 'failed' THEN status
       ELSE 'completed'
     END
   WHERE job_id = p_job_id;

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
  -- Reconciliation treats only zero-failure completed jobs as full snapshots.
  -- FDA imports are count-checked; CIR completeness relies on the importer
  -- receiving both full official exports because those files have no total count.
  -- Partial/incomplete jobs remain staged and must not hide the last complete one.
  SELECT id INTO srs_job_id
    FROM public.ingredient_dataset_import_jobs
   WHERE dataset_code = 'fda_srs' AND status = 'completed'
   ORDER BY completed_at DESC NULLS LAST, created_at DESC LIMIT 1;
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

ALTER FUNCTION public.create_ingredient_dataset_import_job(text, uuid, jsonb, text)
  OWNER TO postgres;
ALTER FUNCTION public.claim_ingredient_dataset_import_job(text)
  OWNER TO postgres;
ALTER FUNCTION public.set_ingredient_dataset_import_job_status(uuid, text, uuid)
  OWNER TO postgres;
ALTER FUNCTION public.persist_ingredient_dataset_import_batch(uuid, uuid, text, jsonb, jsonb, jsonb, text, text, uuid)
  OWNER TO postgres;
ALTER FUNCTION public.finish_ingredient_dataset_import_job(uuid, text, jsonb, text)
  OWNER TO postgres;
ALTER FUNCTION public.reconcile_ingredient_dataset_identifiers()
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_ingredient_dataset_import_job(text, uuid, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.claim_ingredient_dataset_import_job(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_ingredient_dataset_import_job_status(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.persist_ingredient_dataset_import_batch(uuid, uuid, text, jsonb, jsonb, jsonb, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.finish_ingredient_dataset_import_job(uuid, text, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reconcile_ingredient_dataset_identifiers()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_ingredient_dataset_import_job(text, uuid, jsonb, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ingredient_dataset_import_job(text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.set_ingredient_dataset_import_job_status(uuid, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.persist_ingredient_dataset_import_batch(uuid, uuid, text, jsonb, jsonb, jsonb, text, text, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_ingredient_dataset_import_job(uuid, text, jsonb, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_ingredient_dataset_identifiers()
  TO service_role;

COMMIT;
