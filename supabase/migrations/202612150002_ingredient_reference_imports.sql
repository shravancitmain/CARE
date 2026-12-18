BEGIN;

INSERT INTO public.data_sources (code, name, source_type, base_url)
VALUES
  ('cosing', 'European Commission CosIng', 'regulatory_reference', 'https://ec.europa.eu/growth/tools-databases/cosing/'),
  ('cir', 'Cosmetic Ingredient Review (CIR)', 'other', 'https://www.cir-safety.org/'),
  ('cosmetics_info', 'CosmeticsInfo', 'other', 'https://www.cosmeticsinfo.org/'),
  ('inkee_decoder', 'INKEEDecoder', 'other', 'https://inkeedecoder.com/')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE public.ingredient_reference_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data_source_id uuid NOT NULL REFERENCES public.data_sources(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  input_format text NOT NULL CHECK (input_format IN ('csv', 'json', 'manual')),
  original_filename text,
  dataset_version text,
  file_sha256 text CHECK (file_sha256 IS NULL OR file_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'processing' CHECK (
    status IN ('processing', 'completed', 'completed_with_errors', 'failed')
  ),
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  imported_rows integer NOT NULL DEFAULT 0 CHECK (imported_rows >= 0),
  duplicate_rows integer NOT NULL DEFAULT 0 CHECK (duplicate_rows >= 0),
  conflict_rows integer NOT NULL DEFAULT 0 CHECK (conflict_rows >= 0),
  rejected_rows integer NOT NULL DEFAULT 0 CHECK (rejected_rows >= 0),
  error_report jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(error_report) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX idx_ingredient_reference_imports_owner_created
  ON public.ingredient_reference_imports (created_by, created_at DESC);
CREATE INDEX idx_ingredient_reference_imports_source_status
  ON public.ingredient_reference_imports (data_source_id, status, created_at DESC);

CREATE TRIGGER trg_ingredient_reference_imports_set_updated_at
  BEFORE UPDATE ON public.ingredient_reference_imports
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.ingredient_reference_conflict_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id uuid NOT NULL REFERENCES public.ingredient_reference_imports(id) ON DELETE RESTRICT,
  conflict_key text NOT NULL,
  ingredient_id uuid REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  conflict_type text NOT NULL CHECK (
    conflict_type IN (
      'canonical_identity',
      'identifier',
      'alternative_name',
      'description',
      'function',
      'assessment',
      'other'
    )
  ),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'not_a_conflict')),
  review_notes text,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CONSTRAINT uq_ingredient_reference_conflict_per_import UNIQUE (import_id, conflict_key)
);

CREATE INDEX idx_ingredient_reference_conflicts_ingredient_status
  ON public.ingredient_reference_conflict_groups (ingredient_id, status);

CREATE TRIGGER trg_ingredient_reference_conflicts_set_updated_at
  BEFORE UPDATE ON public.ingredient_reference_conflict_groups
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.ingredient_reference_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id uuid NOT NULL REFERENCES public.ingredient_reference_imports(id) ON DELETE RESTRICT,
  data_source_id uuid NOT NULL REFERENCES public.data_sources(id) ON DELETE RESTRICT,
  ingredient_id uuid REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  conflict_group_id uuid REFERENCES public.ingredient_reference_conflict_groups(id) ON DELETE RESTRICT,
  source_row_number integer CHECK (source_row_number IS NULL OR source_row_number > 0),
  source_identifier_type text,
  source_identifier text,
  source_ingredient_name text NOT NULL CHECK (char_length(btrim(source_ingredient_name)) > 0),
  ingredient_match_status text NOT NULL DEFAULT 'unknown' CHECK (
    ingredient_match_status IN (
      'exact_name',
      'alias_matched',
      'identifier_matched',
      'unknown',
      'ambiguous',
      'conflicting'
    )
  ),
  source_description text,
  source_functions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(source_functions) = 'array'),
  regulatory_references jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(regulatory_references) = 'array'),
  assessment_title text,
  assessment_conclusion text,
  assessment_limitations text,
  supporting_references jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(supporting_references) = 'array'),
  source_url text NOT NULL CHECK (source_url ~ '^https?://'),
  publication_date date,
  retrieved_at timestamptz NOT NULL,
  original_record jsonb NOT NULL CHECK (jsonb_typeof(original_record) = 'object'),
  record_fingerprint text NOT NULL CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  verification_status text NOT NULL DEFAULT 'unverified' CHECK (
    verification_status IN (
      'unverified',
      'source-reported',
      'reference-matched',
      'conflicting',
      'incomplete'
    )
  ),
  review_status text NOT NULL DEFAULT 'pending' CHECK (
    review_status IN ('pending', 'reviewed', 'rejected')
  ),
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ingredient_reference_identifier_pair
    CHECK ((source_identifier_type IS NULL) = (source_identifier IS NULL)),
  CONSTRAINT uq_ingredient_reference_source_fingerprint
    UNIQUE (data_source_id, record_fingerprint)
);

CREATE INDEX idx_ingredient_reference_records_ingredient_created
  ON public.ingredient_reference_records (ingredient_id, created_at DESC);
CREATE INDEX idx_ingredient_reference_records_source_identifier
  ON public.ingredient_reference_records (data_source_id, source_identifier_type, source_identifier);
CREATE INDEX idx_ingredient_reference_records_import_row
  ON public.ingredient_reference_records (import_id, source_row_number);
CREATE INDEX idx_ingredient_reference_records_conflict_group
  ON public.ingredient_reference_records (conflict_group_id)
  WHERE conflict_group_id IS NOT NULL;
CREATE INDEX idx_ingredient_reference_records_review
  ON public.ingredient_reference_records (review_status, created_at DESC);

CREATE TABLE public.ingredient_reference_names (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_record_id uuid NOT NULL REFERENCES public.ingredient_reference_records(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(btrim(name)) > 0),
  normalized_name text NOT NULL CHECK (
    normalized_name = lower(btrim(normalized_name)) AND char_length(normalized_name) > 0
  ),
  name_type text NOT NULL CHECK (
    name_type IN ('source_name', 'inci', 'synonym', 'common_name', 'historical_name', 'translation', 'other')
  ),
  language_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_reference_name_per_record
    UNIQUE (reference_record_id, normalized_name, name_type)
);

CREATE INDEX idx_ingredient_reference_names_normalized
  ON public.ingredient_reference_names (normalized_name);

COMMENT ON TABLE public.ingredient_reference_imports IS
  'Import batch metadata and row-level validation summaries; dry-run previews are not persisted.';
COMMENT ON TABLE public.ingredient_reference_records IS
  'Append-oriented source observations for ingredient references, separate from product evidence and canonical ingredient fields.';
COMMENT ON COLUMN public.ingredient_reference_records.ingredient_id IS
  'Nullable deterministic link to an existing canonical ingredient; unknown or ambiguous matches remain NULL.';
COMMENT ON COLUMN public.ingredient_reference_records.original_record IS
  'Original source row/object retained for provenance; not used to overwrite canonical ingredients or product formulations.';
COMMENT ON TABLE public.ingredient_reference_names IS
  'Source-reported names attached to a reference record; these are not automatically promoted to ingredient_aliases.';
COMMENT ON TABLE public.ingredient_reference_conflict_groups IS
  'Review groups linking conflicting source observations without replacing either observation.';

ALTER TABLE public.ingredient_reference_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_reference_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_reference_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_reference_conflict_groups ENABLE ROW LEVEL SECURITY;

CREATE POLICY ingredient_reference_imports_select_own
  ON public.ingredient_reference_imports
  FOR SELECT
  TO authenticated
  USING (auth.uid() = created_by);

CREATE POLICY ingredient_reference_records_select_authenticated
  ON public.ingredient_reference_records
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY ingredient_reference_names_select_authenticated
  ON public.ingredient_reference_names
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY ingredient_reference_conflicts_select_authenticated
  ON public.ingredient_reference_conflict_groups
  FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE
  public.ingredient_reference_imports,
  public.ingredient_reference_records,
  public.ingredient_reference_names,
  public.ingredient_reference_conflict_groups
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.ingredient_reference_imports,
  public.ingredient_reference_records,
  public.ingredient_reference_names,
  public.ingredient_reference_conflict_groups
TO authenticated;

GRANT ALL ON TABLE
  public.ingredient_reference_imports,
  public.ingredient_reference_records,
  public.ingredient_reference_names,
  public.ingredient_reference_conflict_groups
TO service_role;

CREATE OR REPLACE FUNCTION public.persist_ingredient_reference_import(
  p_import jsonb,
  p_records jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  import_id_value uuid;
  record_item jsonb;
  name_item jsonb;
  new_record_id uuid;
  conflict_group_id_value uuid;
  imported_count integer := 0;
  duplicate_count integer;
  conflict_count integer := 0;
  rejected_count integer;
  total_count integer;
  data_source_id_value uuid;
  created_by_value uuid;
BEGIN
  IF p_import IS NULL
     OR jsonb_typeof(p_import) IS DISTINCT FROM 'object'
     OR p_records IS NULL
     OR jsonb_typeof(p_records) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid ingredient reference import payload' USING ERRCODE = '22023';
  END IF;

  data_source_id_value := NULLIF(p_import ->> 'data_source_id', '')::uuid;
  created_by_value := NULLIF(p_import ->> 'created_by', '')::uuid;
  total_count := NULLIF(p_import ->> 'total_rows', '')::integer;
  duplicate_count := NULLIF(p_import ->> 'duplicate_rows', '')::integer;
  rejected_count := NULLIF(p_import ->> 'rejected_rows', '')::integer;

  IF data_source_id_value IS NULL
     OR created_by_value IS NULL
     OR total_count IS NULL OR total_count < 0
     OR duplicate_count IS NULL OR duplicate_count < 0
     OR rejected_count IS NULL OR rejected_count < 0
     OR jsonb_typeof(p_import -> 'error_report') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid ingredient reference import metadata' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.ingredient_reference_imports (
    data_source_id,
    created_by,
    input_format,
    original_filename,
    dataset_version,
    file_sha256,
    total_rows,
    rejected_rows,
    error_report
  )
  VALUES (
    data_source_id_value,
    created_by_value,
    p_import ->> 'input_format',
    NULLIF(p_import ->> 'original_filename', ''),
    NULLIF(p_import ->> 'dataset_version', ''),
    NULLIF(p_import ->> 'file_sha256', ''),
    total_count,
    rejected_count,
    p_import -> 'error_report'
  )
  RETURNING id INTO import_id_value;

  FOR record_item IN SELECT value FROM jsonb_array_elements(p_records)
  LOOP
    new_record_id := NULL;
    conflict_group_id_value := NULL;
    IF jsonb_typeof(record_item) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid ingredient reference record' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.ingredient_reference_records (
      import_id,
      data_source_id,
      source_row_number,
      source_identifier_type,
      source_identifier,
      ingredient_id,
      source_ingredient_name,
      ingredient_match_status,
      source_description,
      source_functions,
      regulatory_references,
      assessment_title,
      assessment_conclusion,
      assessment_limitations,
      supporting_references,
      source_url,
      publication_date,
      retrieved_at,
      original_record,
      record_fingerprint
    )
    VALUES (
      import_id_value,
      data_source_id_value,
      NULLIF(record_item ->> 'source_row_number', '')::integer,
      NULLIF(record_item ->> 'source_identifier_type', ''),
      NULLIF(record_item ->> 'source_identifier', ''),
      NULLIF(record_item ->> 'ingredient_id', '')::uuid,
      record_item ->> 'source_ingredient_name',
      record_item ->> 'ingredient_match_status',
      NULLIF(record_item ->> 'source_description', ''),
      COALESCE(record_item -> 'source_functions', '[]'::jsonb),
      COALESCE(record_item -> 'regulatory_references', '[]'::jsonb),
      NULLIF(record_item ->> 'assessment_title', ''),
      NULLIF(record_item ->> 'assessment_conclusion', ''),
      NULLIF(record_item ->> 'assessment_limitations', ''),
      COALESCE(record_item -> 'supporting_references', '[]'::jsonb),
      record_item ->> 'source_url',
      NULLIF(record_item ->> 'publication_date', '')::date,
      (record_item ->> 'retrieved_at')::timestamptz,
      record_item -> 'original_record',
      record_item ->> 'record_fingerprint'
    )
    ON CONFLICT (data_source_id, record_fingerprint) DO NOTHING
    RETURNING id INTO new_record_id;

    IF new_record_id IS NULL THEN
      duplicate_count := duplicate_count + 1;
      CONTINUE;
    END IF;

    imported_count := imported_count + 1;

    IF NULLIF(record_item ->> 'conflict_key', '') IS NOT NULL THEN
      INSERT INTO public.ingredient_reference_conflict_groups (
        import_id,
        conflict_key,
        ingredient_id,
        conflict_type,
        created_by
      )
      VALUES (
        import_id_value,
        record_item ->> 'conflict_key',
        NULLIF(record_item ->> 'ingredient_id', '')::uuid,
        record_item ->> 'conflict_type',
        created_by_value
      )
      ON CONFLICT (import_id, conflict_key) DO NOTHING;

      SELECT id
        INTO conflict_group_id_value
        FROM public.ingredient_reference_conflict_groups
       WHERE import_id = import_id_value
         AND conflict_key = record_item ->> 'conflict_key';

      UPDATE public.ingredient_reference_records
         SET conflict_group_id = conflict_group_id_value,
             verification_status = 'conflicting'
       WHERE id = new_record_id;
      conflict_count := conflict_count + 1;
    END IF;

    IF jsonb_typeof(record_item -> 'names') = 'array' THEN
      FOR name_item IN SELECT value FROM jsonb_array_elements(record_item -> 'names')
      LOOP
        INSERT INTO public.ingredient_reference_names (
          reference_record_id,
          name,
          normalized_name,
          name_type,
          language_code
        )
        VALUES (
          new_record_id,
          name_item ->> 'name',
          name_item ->> 'normalized_name',
          name_item ->> 'name_type',
          NULLIF(name_item ->> 'language_code', '')
        )
        ON CONFLICT (reference_record_id, normalized_name, name_type) DO NOTHING;
      END LOOP;
    END IF;
  END LOOP;

  UPDATE public.ingredient_reference_imports
     SET status = CASE WHEN rejected_count > 0 THEN 'completed_with_errors' ELSE 'completed' END,
         imported_rows = imported_count,
         duplicate_rows = duplicate_count,
         conflict_rows = conflict_count,
         completed_at = now()
   WHERE id = import_id_value;

  RETURN jsonb_build_object(
    'import_id', import_id_value,
    'status', CASE WHEN rejected_count > 0 THEN 'completed_with_errors' ELSE 'completed' END,
    'total_rows', total_count,
    'imported_rows', imported_count,
    'duplicate_rows', duplicate_count,
    'conflict_rows', conflict_count,
    'rejected_rows', rejected_count,
    'error_report', p_import -> 'error_report'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.persist_ingredient_reference_import(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_ingredient_reference_import(jsonb, jsonb)
  TO service_role;

COMMIT;
