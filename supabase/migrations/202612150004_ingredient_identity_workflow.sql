BEGIN;

ALTER TABLE public.ingredients
  ADD COLUMN identity_status text NOT NULL DEFAULT 'active'
    CHECK (identity_status IN ('active', 'retired'));

CREATE TABLE public.ingredient_identifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id uuid NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  identifier_type text NOT NULL CHECK (identifier_type IN ('cas', 'ec')),
  identifier_value text NOT NULL CHECK (
    identifier_value = btrim(identifier_value)
    AND char_length(identifier_value) > 0
    AND (
      (identifier_type = 'cas' AND identifier_value ~ '^[0-9]{2,7}-[0-9]{2}-[0-9]$')
      OR (identifier_type = 'ec' AND identifier_value ~ '^[0-9]{3}-[0-9]{3}-[0-9]$')
    )
  ),
  association_status text NOT NULL DEFAULT 'verified'
    CHECK (association_status IN ('verified', 'ambiguous')),
  reviewed_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ingredient_identifier_per_ingredient
    UNIQUE (ingredient_id, identifier_type, identifier_value)
);

CREATE INDEX idx_ingredient_identifiers_lookup
  ON public.ingredient_identifiers (identifier_type, identifier_value);
CREATE INDEX idx_ingredient_identifiers_ingredient
  ON public.ingredient_identifiers (ingredient_id);

CREATE TABLE public.ingredient_identity_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposed_inci_name text NOT NULL CHECK (char_length(btrim(proposed_inci_name)) > 0),
  normalized_name text NOT NULL CHECK (
    normalized_name = lower(btrim(normalized_name))
    AND normalized_name = lower(btrim(proposed_inci_name))
    AND char_length(normalized_name) > 0
  ),
  status text NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'approved', 'rejected', 'unresolved', 'conflicting')),
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  approved_ingredient_id uuid REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  conflict_ingredient_id uuid REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ingredient_identity_candidate_approval
    CHECK ((status = 'approved') = (approved_ingredient_id IS NOT NULL)),
  CONSTRAINT chk_ingredient_identity_candidate_conflict
    CHECK ((status = 'conflicting') = (conflict_ingredient_id IS NOT NULL))
);

CREATE INDEX idx_ingredient_identity_candidates_status
  ON public.ingredient_identity_candidates (status, created_at);
CREATE INDEX idx_ingredient_identity_candidates_normalized
  ON public.ingredient_identity_candidates (normalized_name);

CREATE TABLE public.ingredient_identity_candidate_name_evidence (
  candidate_id uuid NOT NULL REFERENCES public.ingredient_identity_candidates(id) ON DELETE RESTRICT,
  reference_record_id uuid NOT NULL REFERENCES public.ingredient_reference_records(id) ON DELETE RESTRICT,
  evidence_role text NOT NULL DEFAULT 'supports'
    CHECK (evidence_role IN ('supports', 'contradicts', 'context')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (candidate_id, reference_record_id, evidence_role)
);

CREATE INDEX idx_identity_candidate_name_evidence_reference
  ON public.ingredient_identity_candidate_name_evidence (reference_record_id);

CREATE TABLE public.ingredient_identity_candidate_identifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES public.ingredient_identity_candidates(id) ON DELETE RESTRICT,
  identifier_type text NOT NULL CHECK (identifier_type IN ('cas', 'ec')),
  identifier_value text NOT NULL CHECK (
    identifier_value = btrim(identifier_value)
    AND char_length(identifier_value) > 0
    AND (
      (identifier_type = 'cas' AND identifier_value ~ '^[0-9]{2,7}-[0-9]{2}-[0-9]$')
      OR (identifier_type = 'ec' AND identifier_value ~ '^[0-9]{3}-[0-9]{3}-[0-9]$')
    )
  ),
  status text NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'approved', 'ambiguous', 'rejected', 'conflicting')),
  ingredient_identifier_id uuid REFERENCES public.ingredient_identifiers(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_candidate_identifier
    UNIQUE (candidate_id, identifier_type, identifier_value),
  CONSTRAINT chk_candidate_identifier_approval
    CHECK ((status = 'approved') = (ingredient_identifier_id IS NOT NULL))
);

CREATE INDEX idx_identity_candidate_identifiers_lookup
  ON public.ingredient_identity_candidate_identifiers (identifier_type, identifier_value);
CREATE INDEX idx_identity_candidate_identifiers_candidate
  ON public.ingredient_identity_candidate_identifiers (candidate_id);

CREATE TABLE public.ingredient_identity_candidate_identifier_evidence (
  candidate_identifier_id uuid NOT NULL
    REFERENCES public.ingredient_identity_candidate_identifiers(id) ON DELETE RESTRICT,
  reference_record_id uuid NOT NULL REFERENCES public.ingredient_reference_records(id) ON DELETE RESTRICT,
  evidence_role text NOT NULL DEFAULT 'supports'
    CHECK (evidence_role IN ('supports', 'contradicts', 'context')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (candidate_identifier_id, reference_record_id, evidence_role)
);

CREATE INDEX idx_identity_candidate_identifier_evidence_reference
  ON public.ingredient_identity_candidate_identifier_evidence (reference_record_id);

CREATE TABLE public.ingredient_identity_candidate_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES public.ingredient_identity_candidates(id) ON DELETE RESTRICT,
  alias_name text NOT NULL CHECK (char_length(btrim(alias_name)) > 0),
  normalized_alias text NOT NULL CHECK (
    normalized_alias = lower(btrim(normalized_alias))
    AND normalized_alias = lower(btrim(alias_name))
    AND char_length(normalized_alias) > 0
  ),
  language_code text,
  alias_type text NOT NULL CHECK (
    alias_type IN ('common_name', 'inci_variant', 'synonym', 'translation', 'abbreviated', 'other')
  ),
  status text NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'approved', 'ambiguous', 'rejected', 'conflicting')),
  ingredient_alias_id uuid REFERENCES public.ingredient_aliases(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_candidate_alias_approval
    CHECK ((status = 'approved') = (ingredient_alias_id IS NOT NULL))
);

CREATE UNIQUE INDEX uq_candidate_alias
  ON public.ingredient_identity_candidate_aliases (
    candidate_id,
    normalized_alias,
    alias_type,
    COALESCE(language_code, '')
  );
CREATE INDEX idx_identity_candidate_aliases_lookup
  ON public.ingredient_identity_candidate_aliases (normalized_alias);
CREATE INDEX idx_identity_candidate_aliases_candidate
  ON public.ingredient_identity_candidate_aliases (candidate_id);

CREATE TABLE public.ingredient_identity_candidate_alias_evidence (
  candidate_alias_id uuid NOT NULL
    REFERENCES public.ingredient_identity_candidate_aliases(id) ON DELETE RESTRICT,
  reference_record_id uuid NOT NULL REFERENCES public.ingredient_reference_records(id) ON DELETE RESTRICT,
  evidence_role text NOT NULL DEFAULT 'supports'
    CHECK (evidence_role IN ('supports', 'contradicts', 'context')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (candidate_alias_id, reference_record_id, evidence_role)
);

CREATE INDEX idx_identity_candidate_alias_evidence_reference
  ON public.ingredient_identity_candidate_alias_evidence (reference_record_id);

CREATE TABLE public.ingredient_identifier_evidence (
  ingredient_identifier_id uuid NOT NULL
    REFERENCES public.ingredient_identifiers(id) ON DELETE RESTRICT,
  reference_record_id uuid NOT NULL REFERENCES public.ingredient_reference_records(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ingredient_identifier_id, reference_record_id)
);

CREATE INDEX idx_ingredient_identifier_evidence_reference
  ON public.ingredient_identifier_evidence (reference_record_id);

CREATE TABLE public.ingredient_alias_evidence (
  ingredient_alias_id uuid NOT NULL REFERENCES public.ingredient_aliases(id) ON DELETE RESTRICT,
  reference_record_id uuid NOT NULL REFERENCES public.ingredient_reference_records(id) ON DELETE RESTRICT,
  reviewed_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ingredient_alias_id, reference_record_id)
);

CREATE INDEX idx_ingredient_alias_evidence_reference
  ON public.ingredient_alias_evidence (reference_record_id);

CREATE TABLE public.ingredient_identity_review_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES public.ingredient_identity_candidates(id) ON DELETE RESTRICT,
  subject_type text NOT NULL CHECK (
    subject_type IN ('candidate', 'identifier', 'alias')
  ),
  subject_id uuid NOT NULL,
  event_type text NOT NULL CHECK (
    event_type IN (
      'candidate_submitted',
      'candidate_reopened',
      'candidate_approved',
      'candidate_rejected',
      'candidate_unresolved',
      'candidate_conflicting',
      'identifier_approved',
      'identifier_ambiguous',
      'identifier_rejected',
      'alias_approved',
      'alias_ambiguous',
      'alias_conflicting',
      'alias_rejected'
    )
  ),
  reviewed_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  review_notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ingredient_identity_review_history_candidate
  ON public.ingredient_identity_review_history (candidate_id, created_at);

CREATE TABLE public.ingredient_name_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE,
  ingredient_id uuid NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  change_type text NOT NULL CHECK (change_type IN ('renamed', 'retired', 'superseded')),
  previous_name text NOT NULL CHECK (char_length(btrim(previous_name)) > 0),
  previous_normalized_name text NOT NULL CHECK (
    previous_normalized_name = lower(btrim(previous_normalized_name))
    AND previous_normalized_name = lower(btrim(previous_name))
    AND char_length(previous_normalized_name) > 0
  ),
  new_name text,
  new_normalized_name text,
  replacement_ingredient_id uuid REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  reviewed_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  review_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ingredient_name_history_new_name
    CHECK (
      (
        change_type = 'renamed'
        AND new_name IS NOT NULL
        AND new_normalized_name IS NOT NULL
        AND new_normalized_name = lower(btrim(new_name))
      )
      OR
      (change_type IN ('retired', 'superseded') AND new_name IS NULL AND new_normalized_name IS NULL)
    ),
  CONSTRAINT chk_ingredient_name_history_replacement
    CHECK (
      (change_type = 'superseded' AND replacement_ingredient_id IS NOT NULL)
      OR
      (change_type IN ('renamed', 'retired') AND replacement_ingredient_id IS NULL)
    )
);

CREATE INDEX idx_ingredient_name_history_ingredient
  ON public.ingredient_name_history (ingredient_id, created_at);
CREATE INDEX idx_ingredient_name_history_previous_name
  ON public.ingredient_name_history (previous_normalized_name);
CREATE INDEX idx_ingredient_name_history_new_name
  ON public.ingredient_name_history (new_normalized_name)
  WHERE new_normalized_name IS NOT NULL;

CREATE TABLE public.ingredient_name_history_evidence (
  name_history_id uuid NOT NULL REFERENCES public.ingredient_name_history(id) ON DELETE RESTRICT,
  reference_record_id uuid NOT NULL REFERENCES public.ingredient_reference_records(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (name_history_id, reference_record_id)
);

CREATE INDEX idx_ingredient_name_history_evidence_reference
  ON public.ingredient_name_history_evidence (reference_record_id);

CREATE OR REPLACE FUNCTION public.set_ingredient_identity_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ingredient_identity_candidates_set_updated_at
  BEFORE UPDATE ON public.ingredient_identity_candidates
  FOR EACH ROW
  EXECUTE FUNCTION public.set_ingredient_identity_updated_at();

CREATE TRIGGER trg_ingredient_identity_candidate_identifiers_set_updated_at
  BEFORE UPDATE ON public.ingredient_identity_candidate_identifiers
  FOR EACH ROW
  EXECUTE FUNCTION public.set_ingredient_identity_updated_at();

CREATE TRIGGER trg_ingredient_identity_candidate_aliases_set_updated_at
  BEFORE UPDATE ON public.ingredient_identity_candidate_aliases
  FOR EACH ROW
  EXECUTE FUNCTION public.set_ingredient_identity_updated_at();

CREATE OR REPLACE FUNCTION public.validate_ingredient_identity_review_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.subject_type = 'candidate' THEN
    IF NEW.subject_id <> NEW.candidate_id
       OR pg_catalog.left(NEW.event_type, 10) <> 'candidate_' THEN
      RAISE EXCEPTION 'Candidate review subject does not match its candidate'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.subject_type = 'identifier' THEN
    IF pg_catalog.left(NEW.event_type, 11) <> 'identifier_'
       OR NOT EXISTS (
      SELECT 1
      FROM public.ingredient_identity_candidate_identifiers AS candidate_identifier
      WHERE candidate_identifier.id = NEW.subject_id
        AND candidate_identifier.candidate_id = NEW.candidate_id
    ) THEN
      RAISE EXCEPTION 'Identifier review subject does not belong to its candidate'
        USING ERRCODE = '23514';
    END IF;
  ELSIF pg_catalog.left(NEW.event_type, 6) <> 'alias_' OR NOT EXISTS (
    SELECT 1
    FROM public.ingredient_identity_candidate_aliases AS candidate_alias
    WHERE candidate_alias.id = NEW.subject_id
      AND candidate_alias.candidate_id = NEW.candidate_id
  ) THEN
    RAISE EXCEPTION 'Alias review subject does not belong to its candidate'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ingredient_identity_review_history_validate
  BEFORE INSERT ON public.ingredient_identity_review_history
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_ingredient_identity_review_event();

CREATE OR REPLACE FUNCTION public.validate_ingredient_identity_initial_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status <> 'pending_review' THEN
    RAISE EXCEPTION 'New identity candidates must start in pending_review'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ingredient_identity_candidates_initial_status
  BEFORE INSERT ON public.ingredient_identity_candidates
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_ingredient_identity_initial_status();

CREATE TRIGGER trg_ingredient_identity_candidate_identifiers_initial_status
  BEFORE INSERT ON public.ingredient_identity_candidate_identifiers
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_ingredient_identity_initial_status();

CREATE TRIGGER trg_ingredient_identity_candidate_aliases_initial_status
  BEFORE INSERT ON public.ingredient_identity_candidate_aliases
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_ingredient_identity_initial_status();

CREATE OR REPLACE FUNCTION public.guard_ingredient_identity_name_collisions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  normalized_value text;
  ingredient_id_value uuid;
BEGIN
  IF TG_TABLE_NAME = 'ingredients' THEN
    IF TG_OP = 'UPDATE'
       AND NEW.normalized_name IS NOT DISTINCT FROM OLD.normalized_name THEN
      RETURN NEW;
    END IF;
    normalized_value := NEW.normalized_name;
    ingredient_id_value := NEW.id;
  ELSE
    IF TG_OP = 'UPDATE'
       AND NEW.normalized_alias IS NOT DISTINCT FROM OLD.normalized_alias THEN
      RETURN NEW;
    END IF;
    normalized_value := NEW.normalized_alias;
    ingredient_id_value := NEW.ingredient_id;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ingredient-alias:' || normalized_value, 0)
  );

  IF TG_TABLE_NAME = 'ingredients' THEN
    IF EXISTS (
      SELECT 1
      FROM public.ingredient_aliases AS alias
      WHERE alias.normalized_alias = normalized_value
        AND alias.ingredient_id <> ingredient_id_value
    ) OR EXISTS (
      SELECT 1
      FROM public.ingredient_name_history AS history
      WHERE history.ingredient_id <> ingredient_id_value
        AND (
          history.previous_normalized_name = normalized_value
          OR history.new_normalized_name = normalized_value
        )
    ) THEN
      RAISE EXCEPTION 'CARE_IDENTITY_COLLISION: canonical ingredient name conflicts with an alias or historical name'
        USING ERRCODE = '23505';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM public.ingredients AS ingredient
      WHERE ingredient.normalized_name = normalized_value
        AND ingredient.id <> ingredient_id_value
    ) OR EXISTS (
      SELECT 1
      FROM public.ingredient_name_history AS history
      WHERE history.ingredient_id <> ingredient_id_value
        AND (
          history.previous_normalized_name = normalized_value
          OR history.new_normalized_name = normalized_value
        )
    ) THEN
      RAISE EXCEPTION 'CARE_IDENTITY_COLLISION: ingredient alias conflicts with a canonical or historical name'
        USING ERRCODE = '23505';
    END IF;

    IF pg_catalog.current_setting('care.allow_ambiguous_ingredient_alias', true)
         IS DISTINCT FROM 'on'
       AND EXISTS (
         SELECT 1
         FROM public.ingredient_aliases AS alias
         WHERE alias.normalized_alias = normalized_value
           AND alias.ingredient_id <> ingredient_id_value
       ) THEN
      RAISE EXCEPTION 'CARE_IDENTITY_COLLISION: ingredient alias is already associated with another identity'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_ingredient_identifier_collisions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  target_count integer;
BEGIN
  IF TG_TABLE_NAME = 'ingredients' THEN
    IF TG_OP = 'UPDATE'
       AND NEW.cas_number IS NOT DISTINCT FROM OLD.cas_number
       AND NEW.ec_number IS NOT DISTINCT FROM OLD.ec_number THEN
      RETURN NEW;
    END IF;

    IF NEW.cas_number IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('ingredient-identifier:cas:' || NEW.cas_number, 0)
      );
      IF EXISTS (
        SELECT 1
        FROM public.ingredients AS ingredient
        WHERE ingredient.cas_number = NEW.cas_number
          AND ingredient.id <> NEW.id
          AND ingredient.normalized_name <> NEW.normalized_name
      ) OR EXISTS (
        SELECT 1
        FROM public.ingredient_identifiers AS identifier
        JOIN public.ingredients AS ingredient
          ON ingredient.id = identifier.ingredient_id
        WHERE identifier.identifier_type = 'cas'
          AND identifier.identifier_value = NEW.cas_number
          AND identifier.ingredient_id <> NEW.id
          AND ingredient.normalized_name <> NEW.normalized_name
      ) THEN
        RAISE EXCEPTION 'CARE_IDENTITY_COLLISION: CAS identifier is already associated with another ingredient'
          USING ERRCODE = '23505';
      END IF;
    END IF;

    IF NEW.ec_number IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('ingredient-identifier:ec:' || NEW.ec_number, 0)
      );
      IF EXISTS (
        SELECT 1
        FROM public.ingredients AS ingredient
        WHERE ingredient.ec_number = NEW.ec_number
          AND ingredient.id <> NEW.id
          AND ingredient.normalized_name <> NEW.normalized_name
      ) OR EXISTS (
        SELECT 1
        FROM public.ingredient_identifiers AS identifier
        JOIN public.ingredients AS ingredient
          ON ingredient.id = identifier.ingredient_id
        WHERE identifier.identifier_type = 'ec'
          AND identifier.identifier_value = NEW.ec_number
          AND identifier.ingredient_id <> NEW.id
          AND ingredient.normalized_name <> NEW.normalized_name
      ) THEN
        RAISE EXCEPTION 'CARE_IDENTITY_COLLISION: EC identifier is already associated with another ingredient'
          USING ERRCODE = '23505';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'ingredient-identifier:' || NEW.identifier_type || ':' || NEW.identifier_value,
      0
    )
  );

  SELECT count(DISTINCT target.ingredient_id)
    INTO target_count
    FROM (
      SELECT ingredient.id AS ingredient_id
      FROM public.ingredients AS ingredient
      WHERE ((NEW.identifier_type = 'cas' AND ingredient.cas_number = NEW.identifier_value)
          OR (NEW.identifier_type = 'ec' AND ingredient.ec_number = NEW.identifier_value))
        AND ingredient.id <> NEW.ingredient_id
      UNION
      SELECT identifier.ingredient_id
      FROM public.ingredient_identifiers AS identifier
      WHERE identifier.identifier_type = NEW.identifier_type
        AND identifier.identifier_value = NEW.identifier_value
        AND identifier.ingredient_id <> NEW.ingredient_id
    ) AS target;

  IF target_count > 0 AND NEW.association_status <> 'ambiguous' THEN
    RAISE EXCEPTION 'CARE_IDENTITY_COLLISION: identifier requires an explicit ambiguous association'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ingredients_identity_name_collision_guard
  BEFORE INSERT OR UPDATE OF normalized_name ON public.ingredients
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_ingredient_identity_name_collisions();

CREATE TRIGGER trg_ingredients_identifier_collision_guard
  BEFORE INSERT OR UPDATE OF cas_number, ec_number ON public.ingredients
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_ingredient_identifier_collisions();

CREATE TRIGGER trg_ingredient_identifiers_collision_guard
  BEFORE INSERT OR UPDATE OF identifier_type, identifier_value, association_status ON public.ingredient_identifiers
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_ingredient_identifier_collisions();

CREATE TRIGGER trg_ingredient_aliases_identity_name_collision_guard
  BEFORE INSERT OR UPDATE OF normalized_alias ON public.ingredient_aliases
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_ingredient_identity_name_collisions();

CREATE OR REPLACE FUNCTION public.record_ingredient_identity_candidate_submission()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.ingredient_identity_review_history (
    candidate_id, subject_type, subject_id, event_type, reviewed_by
  )
  VALUES (
    NEW.id, 'candidate', NEW.id, 'candidate_submitted', NEW.created_by
  );
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ingredient_identity_candidate_submission_history
  AFTER INSERT ON public.ingredient_identity_candidates
  FOR EACH ROW
  EXECUTE FUNCTION public.record_ingredient_identity_candidate_submission();

CREATE OR REPLACE FUNCTION public.submit_ingredient_identity_candidate(
  p_candidate jsonb,
  p_created_by uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  candidate_id_value uuid;
  proposed_inci_name_value text;
  item jsonb;
  evidence_item jsonb;
  identifier_id_value uuid;
  alias_id_value uuid;
BEGIN
  IF p_candidate IS NULL
     OR pg_catalog.jsonb_typeof(p_candidate) <> 'object'
     OR p_created_by IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_created_by) THEN
    RAISE EXCEPTION 'A candidate object and valid creator are required'
      USING ERRCODE = '22023';
  END IF;

  proposed_inci_name_value := NULLIF(btrim(p_candidate ->> 'proposed_inci_name'), '');
  IF proposed_inci_name_value IS NULL
     OR pg_catalog.jsonb_typeof(p_candidate -> 'name_evidence') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_candidate -> 'name_evidence') = 0
     OR pg_catalog.jsonb_typeof(COALESCE(p_candidate -> 'identifiers', '[]'::jsonb)) <> 'array'
     OR pg_catalog.jsonb_typeof(COALESCE(p_candidate -> 'aliases', '[]'::jsonb)) <> 'array'
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.jsonb_array_elements(p_candidate -> 'name_evidence') AS evidence(value)
       WHERE evidence.value ->> 'evidence_role' = 'supports'
     ) THEN
    RAISE EXCEPTION 'A proposed name requires supporting evidence and valid child arrays'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.ingredient_identity_candidates (
    proposed_inci_name, normalized_name, created_by
  )
  VALUES (
    proposed_inci_name_value,
    lower(proposed_inci_name_value),
    p_created_by
  )
  RETURNING id INTO candidate_id_value;

  FOR evidence_item IN
    SELECT value
    FROM pg_catalog.jsonb_array_elements(p_candidate -> 'name_evidence')
  LOOP
    IF pg_catalog.jsonb_typeof(evidence_item) <> 'object'
       OR evidence_item ->> 'evidence_role' NOT IN ('supports', 'contradicts', 'context') THEN
      RAISE EXCEPTION 'Proposed-name evidence is invalid'
        USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.ingredient_identity_candidate_name_evidence (
      candidate_id, reference_record_id, evidence_role
    )
    VALUES (
      candidate_id_value,
      (evidence_item ->> 'reference_record_id')::uuid,
      evidence_item ->> 'evidence_role'
    );
  END LOOP;

  FOR item IN
    SELECT value
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_candidate -> 'identifiers', '[]'::jsonb))
  LOOP
    IF pg_catalog.jsonb_typeof(item) <> 'object'
       OR item ->> 'identifier_type' NOT IN ('cas', 'ec')
       OR NULLIF(btrim(item ->> 'identifier_value'), '') IS NULL
       OR pg_catalog.jsonb_typeof(item -> 'evidence') IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(item -> 'evidence') = 0
       OR NOT EXISTS (
         SELECT 1
         FROM pg_catalog.jsonb_array_elements(item -> 'evidence') AS evidence(value)
         WHERE evidence.value ->> 'evidence_role' = 'supports'
       ) THEN
      RAISE EXCEPTION 'Each proposed identifier requires valid supporting evidence'
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.ingredient_identity_candidate_identifiers (
      candidate_id, identifier_type, identifier_value
    )
    VALUES (
      candidate_id_value,
      item ->> 'identifier_type',
      btrim(item ->> 'identifier_value')
    )
    RETURNING id INTO identifier_id_value;

    FOR evidence_item IN
      SELECT value
      FROM pg_catalog.jsonb_array_elements(item -> 'evidence')
    LOOP
      IF pg_catalog.jsonb_typeof(evidence_item) <> 'object'
         OR evidence_item ->> 'evidence_role' NOT IN ('supports', 'contradicts', 'context') THEN
        RAISE EXCEPTION 'Identifier evidence is invalid'
          USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.ingredient_identity_candidate_identifier_evidence (
        candidate_identifier_id, reference_record_id, evidence_role
      )
      VALUES (
        identifier_id_value,
        (evidence_item ->> 'reference_record_id')::uuid,
        evidence_item ->> 'evidence_role'
      );
    END LOOP;
  END LOOP;

  FOR item IN
    SELECT value
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_candidate -> 'aliases', '[]'::jsonb))
  LOOP
    IF pg_catalog.jsonb_typeof(item) <> 'object'
       OR NULLIF(btrim(item ->> 'alias_name'), '') IS NULL
       OR item ->> 'alias_type' NOT IN (
         'common_name', 'inci_variant', 'synonym', 'translation', 'abbreviated', 'other'
       )
       OR pg_catalog.jsonb_typeof(item -> 'evidence') IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(item -> 'evidence') = 0
       OR NOT EXISTS (
         SELECT 1
         FROM pg_catalog.jsonb_array_elements(item -> 'evidence') AS evidence(value)
         WHERE evidence.value ->> 'evidence_role' = 'supports'
       ) THEN
      RAISE EXCEPTION 'Each proposed alias requires valid supporting evidence'
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.ingredient_identity_candidate_aliases (
      candidate_id, alias_name, normalized_alias, language_code, alias_type
    )
    VALUES (
      candidate_id_value,
      btrim(item ->> 'alias_name'),
      lower(btrim(item ->> 'alias_name')),
      NULLIF(btrim(item ->> 'language_code'), ''),
      item ->> 'alias_type'
    )
    RETURNING id INTO alias_id_value;

    FOR evidence_item IN
      SELECT value
      FROM pg_catalog.jsonb_array_elements(item -> 'evidence')
    LOOP
      IF pg_catalog.jsonb_typeof(evidence_item) <> 'object'
         OR evidence_item ->> 'evidence_role' NOT IN ('supports', 'contradicts', 'context') THEN
        RAISE EXCEPTION 'Alias evidence is invalid'
          USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.ingredient_identity_candidate_alias_evidence (
        candidate_alias_id, reference_record_id, evidence_role
      )
      VALUES (
        alias_id_value,
        (evidence_item ->> 'reference_record_id')::uuid,
        evidence_item ->> 'evidence_role'
      );
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'candidate_id', candidate_id_value,
    'status', 'pending_review'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_ingredient_identity_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Ingredient identity history is append-only'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER trg_ingredient_identity_review_history_append_only
  BEFORE UPDATE OR DELETE ON public.ingredient_identity_review_history
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_ingredient_identity_history_mutation();

CREATE TRIGGER trg_ingredient_name_history_append_only
  BEFORE UPDATE OR DELETE ON public.ingredient_name_history
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_ingredient_identity_history_mutation();

CREATE OR REPLACE FUNCTION public.approve_ingredient_identity_candidate(
  p_candidate_id uuid,
  p_reviewer_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  candidate_row public.ingredient_identity_candidates%ROWTYPE;
  ingredient_id_value uuid;
  identifier_row record;
  alias_row record;
  identifier_id_value uuid;
  alias_id_value uuid;
  target_count integer;
  conflicting_evidence_ingredient_id uuid;
  conflicting_alias_ingredient_id uuid;
  conflicting_historical_ingredient_id uuid;
  evidence_target_ids uuid[];
  cas_count integer;
  ec_count integer;
  cas_value text;
  ec_value text;
BEGIN
  IF p_candidate_id IS NULL OR p_reviewer_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_reviewer_id) THEN
    RAISE EXCEPTION 'A valid candidate and reviewer are required' USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO candidate_row
    FROM public.ingredient_identity_candidates
   WHERE id = p_candidate_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingredient identity candidate was not found' USING ERRCODE = 'P0002';
  END IF;

  IF candidate_row.status = 'approved' THEN
    RETURN jsonb_build_object(
      'status', 'approved',
      'candidate_id', candidate_row.id,
      'ingredient_id', candidate_row.approved_ingredient_id,
      'idempotent', true
    );
  END IF;

  IF candidate_row.status <> 'pending_review' THEN
    RAISE EXCEPTION 'Only pending ingredient identity candidates can be approved'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.ingredient_identity_candidate_name_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
   WHERE evidence.candidate_id = candidate_row.id
   ORDER BY reference.id
   FOR SHARE OF reference;

  PERFORM 1
    FROM public.ingredient_identity_candidate_identifier_evidence AS evidence
    JOIN public.ingredient_identity_candidate_identifiers AS identifier
      ON identifier.id = evidence.candidate_identifier_id
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
   WHERE identifier.candidate_id = candidate_row.id
   ORDER BY reference.id
   FOR SHARE OF reference;

  PERFORM 1
    FROM public.ingredient_identity_candidate_alias_evidence AS evidence
    JOIN public.ingredient_identity_candidate_aliases AS alias
      ON alias.id = evidence.candidate_alias_id
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
   WHERE alias.candidate_id = candidate_row.id
   ORDER BY reference.id
   FOR SHARE OF reference;

  IF EXISTS (
    SELECT 1
    FROM public.ingredient_identity_candidate_name_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
    WHERE evidence.candidate_id = candidate_row.id
      AND reference.review_status <> 'rejected'
      AND (
        evidence.evidence_role = 'contradicts'
        OR (
          evidence.evidence_role = 'supports'
          AND (
            reference.verification_status IN ('conflicting', 'incomplete')
            OR reference.ingredient_match_status IN ('ambiguous', 'conflicting')
          )
        )
      )
  ) THEN
    UPDATE public.ingredient_identity_candidates
       SET status = 'unresolved'
     WHERE id = candidate_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'candidate', candidate_row.id, 'candidate_unresolved',
      p_reviewer_id, 'Supporting source evidence is contradictory or unresolved.'
    );
    RETURN jsonb_build_object(
      'status', 'unresolved',
      'candidate_id', candidate_row.id,
      'idempotent', false
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.ingredient_identity_candidate_name_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
    WHERE evidence.candidate_id = candidate_row.id
      AND evidence.evidence_role = 'supports'
      AND reference.review_status <> 'rejected'
  ) THEN
    RAISE EXCEPTION 'The proposed INCI name requires non-rejected supporting source evidence'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ingredient-name:' || candidate_row.normalized_name, 0)
  );

  SELECT ingredient.id
    INTO ingredient_id_value
    FROM public.ingredients AS ingredient
   WHERE ingredient.normalized_name = candidate_row.normalized_name
   LIMIT 1;

  IF ingredient_id_value IS NOT NULL THEN
    UPDATE public.ingredient_identity_candidates
       SET status = 'conflicting',
           conflict_ingredient_id = ingredient_id_value
     WHERE id = candidate_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'candidate', candidate_row.id, 'candidate_conflicting',
      p_reviewer_id, 'Canonical normalized name already exists.'
    );
    RETURN jsonb_build_object(
      'status', 'conflicting',
      'candidate_id', candidate_row.id,
      'conflict_ingredient_id', ingredient_id_value,
      'idempotent', false
    );
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ingredient-alias:' || candidate_row.normalized_name, 0)
  );

  SELECT history.ingredient_id
    INTO conflicting_historical_ingredient_id
    FROM public.ingredient_name_history AS history
   WHERE history.previous_normalized_name = candidate_row.normalized_name
      OR history.new_normalized_name = candidate_row.normalized_name
   ORDER BY history.ingredient_id
   LIMIT 1;
  IF conflicting_historical_ingredient_id IS NOT NULL THEN
    UPDATE public.ingredient_identity_candidates
       SET status = 'conflicting',
           conflict_ingredient_id = conflicting_historical_ingredient_id
     WHERE id = candidate_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'candidate', candidate_row.id, 'candidate_conflicting',
      p_reviewer_id, 'Canonical name appears in ingredient identity history.'
    );
    RETURN jsonb_build_object(
      'status', 'conflicting',
      'candidate_id', candidate_row.id,
      'conflict_ingredient_id', conflicting_historical_ingredient_id,
      'idempotent', false
    );
  END IF;

  SELECT alias.ingredient_id
    INTO conflicting_alias_ingredient_id
    FROM public.ingredient_aliases AS alias
   WHERE alias.normalized_alias = candidate_row.normalized_name
   ORDER BY alias.ingredient_id
   LIMIT 1;
  IF conflicting_alias_ingredient_id IS NOT NULL THEN
    UPDATE public.ingredient_identity_candidates
       SET status = 'conflicting',
           conflict_ingredient_id = conflicting_alias_ingredient_id
     WHERE id = candidate_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'candidate', candidate_row.id, 'candidate_conflicting',
      p_reviewer_id, 'Canonical name already appears as an alias of another ingredient.'
    );
    RETURN jsonb_build_object(
      'status', 'conflicting',
      'candidate_id', candidate_row.id,
      'conflict_ingredient_id', conflicting_alias_ingredient_id,
      'idempotent', false
    );
  END IF;

  SELECT array_agg(DISTINCT reference.ingredient_id ORDER BY reference.ingredient_id)
    INTO evidence_target_ids
    FROM public.ingredient_identity_candidate_name_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
    WHERE evidence.candidate_id = candidate_row.id
      AND evidence.evidence_role = 'supports'
      AND reference.ingredient_id IS NOT NULL
      AND reference.review_status <> 'rejected'
      AND reference.verification_status NOT IN ('conflicting', 'incomplete')
      AND reference.ingredient_match_status NOT IN ('ambiguous', 'conflicting');
  IF cardinality(evidence_target_ids) > 1 THEN
    UPDATE public.ingredient_identity_candidates
       SET status = 'unresolved'
     WHERE id = candidate_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'candidate', candidate_row.id, 'candidate_unresolved',
      p_reviewer_id, 'Supporting source evidence links to multiple canonical ingredients.'
    );
    RETURN jsonb_build_object(
      'status', 'unresolved',
      'candidate_id', candidate_row.id,
      'conflict_ingredient_ids', to_jsonb(evidence_target_ids),
      'idempotent', false
    );
  ELSIF cardinality(evidence_target_ids) = 1 THEN
    conflicting_evidence_ingredient_id := evidence_target_ids[1];
    UPDATE public.ingredient_identity_candidates
       SET status = 'conflicting',
           conflict_ingredient_id = conflicting_evidence_ingredient_id
     WHERE id = candidate_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'candidate', candidate_row.id, 'candidate_conflicting',
      p_reviewer_id, 'Supporting source evidence is already linked to a canonical ingredient.'
    );
    RETURN jsonb_build_object(
      'status', 'conflicting',
      'candidate_id', candidate_row.id,
      'conflict_ingredient_id', conflicting_evidence_ingredient_id,
      'idempotent', false
    );
  END IF;

  FOR identifier_row IN
    SELECT identifier.id, identifier.identifier_type, identifier.identifier_value
    FROM public.ingredient_identity_candidate_identifiers AS identifier
    WHERE identifier.candidate_id = candidate_row.id
      AND identifier.status = 'pending_review'
    ORDER BY identifier.identifier_type, identifier.identifier_value
    FOR UPDATE
  LOOP
    IF EXISTS (
      SELECT 1
      FROM public.ingredient_identity_candidate_identifier_evidence AS evidence
      JOIN public.ingredient_reference_records AS reference
        ON reference.id = evidence.reference_record_id
      WHERE evidence.candidate_identifier_id = identifier_row.id
        AND reference.review_status <> 'rejected'
        AND (
          evidence.evidence_role = 'contradicts'
          OR (
            evidence.evidence_role = 'supports'
            AND (
              reference.verification_status IN ('conflicting', 'incomplete')
              OR reference.ingredient_match_status IN ('ambiguous', 'conflicting')
            )
          )
        )
    ) THEN
      UPDATE public.ingredient_identity_candidate_identifiers
         SET status = 'ambiguous'
       WHERE id = identifier_row.id;
      INSERT INTO public.ingredient_identity_review_history (
        candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
      )
      VALUES (
        candidate_row.id, 'identifier', identifier_row.id, 'identifier_ambiguous',
        p_reviewer_id, 'Identifier evidence is contradictory or unresolved.'
      );
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.ingredient_identity_candidate_identifier_evidence AS evidence
      JOIN public.ingredient_reference_records AS reference
        ON reference.id = evidence.reference_record_id
      WHERE evidence.candidate_identifier_id = identifier_row.id
        AND evidence.evidence_role = 'supports'
        AND reference.review_status <> 'rejected'
    ) THEN
      RAISE EXCEPTION 'Every proposed identifier requires supporting source evidence'
        USING ERRCODE = '22023';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'ingredient-identifier:' || identifier_row.identifier_type || ':' ||
        identifier_row.identifier_value,
        0
      )
    );

    SELECT count(DISTINCT candidate_target.ingredient_id)
      INTO target_count
      FROM (
        SELECT ingredient.id AS ingredient_id
        FROM public.ingredients AS ingredient
        WHERE (identifier_row.identifier_type = 'cas'
               AND ingredient.cas_number = identifier_row.identifier_value)
           OR (identifier_row.identifier_type = 'ec'
               AND ingredient.ec_number = identifier_row.identifier_value)
        UNION
        SELECT identifier.ingredient_id
        FROM public.ingredient_identifiers AS identifier
        WHERE identifier.identifier_type = identifier_row.identifier_type
          AND identifier.identifier_value = identifier_row.identifier_value
      ) AS candidate_target;

    IF target_count > 0 THEN
      UPDATE public.ingredient_identity_candidate_identifiers
         SET status = 'ambiguous'
       WHERE id = identifier_row.id;
      INSERT INTO public.ingredient_identity_review_history (
        candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
      )
      VALUES (
        candidate_row.id, 'identifier', identifier_row.id, 'identifier_ambiguous',
        p_reviewer_id, 'Identifier is already associated with a canonical ingredient; explicit review is required.'
      );
    END IF;
  END LOOP;

  SELECT count(*), min(identifier.identifier_value)
    INTO cas_count, cas_value
    FROM public.ingredient_identity_candidate_identifiers AS identifier
   WHERE identifier.candidate_id = candidate_row.id
     AND identifier.identifier_type = 'cas'
     AND identifier.status = 'pending_review';

  SELECT count(*), min(identifier.identifier_value)
    INTO ec_count, ec_value
    FROM public.ingredient_identity_candidate_identifiers AS identifier
   WHERE identifier.candidate_id = candidate_row.id
     AND identifier.identifier_type = 'ec'
     AND identifier.status = 'pending_review';

  INSERT INTO public.ingredients (
    inci_name,
    normalized_name,
    cas_number,
    ec_number,
    identity_status
  )
  VALUES (
    btrim(candidate_row.proposed_inci_name),
    candidate_row.normalized_name,
    CASE WHEN cas_count = 1 THEN cas_value ELSE NULL END,
    CASE WHEN ec_count = 1 THEN ec_value ELSE NULL END,
    'active'
  )
  RETURNING id INTO ingredient_id_value;

  FOR identifier_row IN
    SELECT identifier.id, identifier.identifier_type, identifier.identifier_value
    FROM public.ingredient_identity_candidate_identifiers AS identifier
    WHERE identifier.candidate_id = candidate_row.id
      AND identifier.status = 'pending_review'
    ORDER BY identifier.identifier_type, identifier.identifier_value
    FOR UPDATE
  LOOP
    INSERT INTO public.ingredient_identifiers (
      ingredient_id, identifier_type, identifier_value, association_status, reviewed_by
    )
    VALUES (
      ingredient_id_value, identifier_row.identifier_type, identifier_row.identifier_value,
      'verified', p_reviewer_id
    )
    ON CONFLICT (ingredient_id, identifier_type, identifier_value) DO NOTHING
    RETURNING id INTO identifier_id_value;

    IF identifier_id_value IS NULL THEN
      SELECT identifier.id
        INTO identifier_id_value
        FROM public.ingredient_identifiers AS identifier
       WHERE identifier.ingredient_id = ingredient_id_value
         AND identifier.identifier_type = identifier_row.identifier_type
         AND identifier.identifier_value = identifier_row.identifier_value;
    END IF;

    INSERT INTO public.ingredient_identifier_evidence (
      ingredient_identifier_id, reference_record_id
    )
    SELECT identifier_id_value, evidence.reference_record_id
    FROM public.ingredient_identity_candidate_identifier_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
    WHERE evidence.candidate_identifier_id = identifier_row.id
      AND evidence.evidence_role = 'supports'
      AND reference.review_status <> 'rejected'
    ON CONFLICT DO NOTHING;

    UPDATE public.ingredient_identity_candidate_identifiers
       SET status = 'approved',
           ingredient_identifier_id = identifier_id_value
     WHERE id = identifier_row.id;

    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by
    )
    VALUES (
      candidate_row.id, 'identifier', identifier_row.id, 'identifier_approved', p_reviewer_id
    );
  END LOOP;

  UPDATE public.ingredient_reference_records AS reference
     SET ingredient_id = ingredient_id_value,
         ingredient_match_status = 'exact_name',
         verification_status = 'reference-matched',
         review_status = 'reviewed',
         reviewed_by = p_reviewer_id,
         reviewed_at = now()
    FROM public.ingredient_identity_candidate_name_evidence AS evidence
   WHERE evidence.candidate_id = candidate_row.id
     AND evidence.evidence_role = 'supports'
     AND reference.id = evidence.reference_record_id
     AND reference.ingredient_id IS NULL
     AND reference.review_status <> 'rejected';

  UPDATE public.ingredient_identity_candidates
     SET status = 'approved',
         approved_ingredient_id = ingredient_id_value,
         conflict_ingredient_id = NULL
   WHERE id = candidate_row.id;

  INSERT INTO public.ingredient_identity_review_history (
    candidate_id, subject_type, subject_id, event_type, reviewed_by
  )
  VALUES (
    candidate_row.id, 'candidate', candidate_row.id, 'candidate_approved', p_reviewer_id
  );

  FOR alias_row IN
    SELECT alias.id, alias.normalized_alias
    FROM public.ingredient_identity_candidate_aliases AS alias
    WHERE alias.candidate_id = candidate_row.id
      AND alias.status = 'pending_review'
    ORDER BY alias.normalized_alias
    FOR UPDATE
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('ingredient-alias:' || alias_row.normalized_alias, 0)
    );

    IF alias_row.normalized_alias = candidate_row.normalized_name THEN
      UPDATE public.ingredient_identity_candidate_aliases
         SET status = 'conflicting'
       WHERE id = alias_row.id;
      INSERT INTO public.ingredient_identity_review_history (
        candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
      )
      VALUES (
        candidate_row.id, 'alias', alias_row.id, 'alias_conflicting',
        p_reviewer_id, 'Proposed alias duplicates the candidate canonical name.'
      );
    ELSIF EXISTS (
      SELECT 1
      FROM public.ingredients AS ingredient
      WHERE ingredient.normalized_name = alias_row.normalized_alias
        AND ingredient.id <> ingredient_id_value
    ) OR EXISTS (
      SELECT 1
      FROM public.ingredient_aliases AS alias
      WHERE alias.normalized_alias = alias_row.normalized_alias
        AND alias.ingredient_id <> ingredient_id_value
    ) OR EXISTS (
      SELECT 1
      FROM public.ingredient_name_history AS history
      WHERE history.ingredient_id <> ingredient_id_value
        AND (
          history.previous_normalized_name = alias_row.normalized_alias
          OR history.new_normalized_name = alias_row.normalized_alias
        )
    ) THEN
      UPDATE public.ingredient_identity_candidate_aliases
         SET status = 'ambiguous'
       WHERE id = alias_row.id;
      INSERT INTO public.ingredient_identity_review_history (
        candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
      )
      VALUES (
        candidate_row.id, 'alias', alias_row.id, 'alias_ambiguous',
        p_reviewer_id, 'The proposed alias is already associated with another canonical identity.'
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'status', 'approved',
    'candidate_id', candidate_row.id,
    'ingredient_id', ingredient_id_value,
    'idempotent', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_ingredient_identity_candidate_identifier(
  p_candidate_identifier_id uuid,
  p_reviewer_id uuid,
  p_allow_ambiguous boolean DEFAULT false,
  p_review_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  candidate_identifier_row public.ingredient_identity_candidate_identifiers%ROWTYPE;
  candidate_row public.ingredient_identity_candidates%ROWTYPE;
  candidate_id_value uuid;
  ingredient_id_value uuid;
  identifier_id_value uuid;
  target_count integer;
BEGIN
  IF p_candidate_identifier_id IS NULL OR p_reviewer_id IS NULL
     OR p_allow_ambiguous IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_reviewer_id) THEN
    RAISE EXCEPTION 'A valid identifier candidate and reviewer are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT identifier.candidate_id
    INTO candidate_id_value
    FROM public.ingredient_identity_candidate_identifiers AS identifier
   WHERE identifier.id = p_candidate_identifier_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingredient identifier candidate was not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT *
    INTO candidate_row
    FROM public.ingredient_identity_candidates
   WHERE id = candidate_id_value
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingredient identity candidate was not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT *
    INTO candidate_identifier_row
    FROM public.ingredient_identity_candidate_identifiers
   WHERE id = p_candidate_identifier_id
     AND candidate_id = candidate_row.id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingredient identifier candidate was not found' USING ERRCODE = 'P0002';
  END IF;

  IF candidate_identifier_row.status = 'approved' THEN
    RETURN jsonb_build_object(
      'status', 'approved',
      'candidate_identifier_id', candidate_identifier_row.id,
      'ingredient_identifier_id', candidate_identifier_row.ingredient_identifier_id,
      'idempotent', true
    );
  END IF;

  IF candidate_row.status <> 'approved'
     OR candidate_identifier_row.status NOT IN ('pending_review', 'ambiguous') THEN
    RAISE EXCEPTION 'Only reviewable identifiers on an approved candidate can be approved'
      USING ERRCODE = '22023';
  END IF;
  PERFORM 1
    FROM public.ingredient_identity_candidate_identifier_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
   WHERE evidence.candidate_identifier_id = candidate_identifier_row.id
   ORDER BY reference.id
   FOR SHARE OF reference;

  IF EXISTS (
    SELECT 1
    FROM public.ingredient_identity_candidate_identifier_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
    WHERE evidence.candidate_identifier_id = candidate_identifier_row.id
      AND reference.review_status <> 'rejected'
      AND (
        evidence.evidence_role = 'contradicts'
        OR (
          evidence.evidence_role = 'supports'
          AND (
            reference.verification_status IN ('conflicting', 'incomplete')
            OR reference.ingredient_match_status IN ('ambiguous', 'conflicting')
          )
        )
      )
  ) THEN
    UPDATE public.ingredient_identity_candidate_identifiers
       SET status = 'ambiguous'
     WHERE id = candidate_identifier_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'identifier', candidate_identifier_row.id, 'identifier_ambiguous',
      p_reviewer_id, 'Identifier evidence is contradictory or unresolved.'
    );
    RETURN jsonb_build_object(
      'status', 'ambiguous',
      'candidate_identifier_id', candidate_identifier_row.id,
      'ingredient_identifier_id', NULL,
      'idempotent', false
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.ingredient_identity_candidate_identifier_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
    WHERE evidence.candidate_identifier_id = candidate_identifier_row.id
      AND evidence.evidence_role = 'supports'
      AND reference.review_status <> 'rejected'
  ) THEN
    RAISE EXCEPTION 'The proposed identifier requires supporting source evidence'
      USING ERRCODE = '22023';
  END IF;
  IF p_allow_ambiguous AND NULLIF(btrim(p_review_notes), '') IS NULL THEN
    RAISE EXCEPTION 'An explanation is required to approve an ambiguous identifier association'
      USING ERRCODE = '22023';
  END IF;

  ingredient_id_value := candidate_row.approved_ingredient_id;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'ingredient-identifier:' || candidate_identifier_row.identifier_type || ':' ||
      candidate_identifier_row.identifier_value,
      0
    )
  );

  SELECT count(DISTINCT target.ingredient_id)
    INTO target_count
    FROM (
      SELECT ingredient.id AS ingredient_id
      FROM public.ingredients AS ingredient
      WHERE ((candidate_identifier_row.identifier_type = 'cas'
              AND ingredient.cas_number = candidate_identifier_row.identifier_value)
          OR (candidate_identifier_row.identifier_type = 'ec'
              AND ingredient.ec_number = candidate_identifier_row.identifier_value))
        AND ingredient.id <> ingredient_id_value
      UNION
      SELECT identifier.ingredient_id
      FROM public.ingredient_identifiers AS identifier
      WHERE identifier.identifier_type = candidate_identifier_row.identifier_type
        AND identifier.identifier_value = candidate_identifier_row.identifier_value
        AND identifier.ingredient_id <> ingredient_id_value
    ) AS target;

  IF target_count > 0 AND NOT p_allow_ambiguous THEN
    UPDATE public.ingredient_identity_candidate_identifiers
       SET status = 'ambiguous'
     WHERE id = candidate_identifier_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'identifier', candidate_identifier_row.id, 'identifier_ambiguous',
      p_reviewer_id, 'Identifier already maps to another canonical ingredient.'
    );
    RETURN jsonb_build_object(
      'status', 'ambiguous',
      'candidate_identifier_id', candidate_identifier_row.id,
      'ingredient_identifier_id', NULL,
      'idempotent', false
    );
  END IF;

  INSERT INTO public.ingredient_identifiers (
    ingredient_id, identifier_type, identifier_value, association_status, reviewed_by
  )
  VALUES (
    ingredient_id_value,
    candidate_identifier_row.identifier_type,
    candidate_identifier_row.identifier_value,
    CASE WHEN target_count > 0 THEN 'ambiguous' ELSE 'verified' END,
    p_reviewer_id
  )
  ON CONFLICT (ingredient_id, identifier_type, identifier_value) DO NOTHING
  RETURNING id INTO identifier_id_value;

  IF identifier_id_value IS NULL THEN
    SELECT identifier.id
      INTO identifier_id_value
      FROM public.ingredient_identifiers AS identifier
     WHERE identifier.ingredient_id = ingredient_id_value
       AND identifier.identifier_type = candidate_identifier_row.identifier_type
       AND identifier.identifier_value = candidate_identifier_row.identifier_value;
  END IF;

  IF target_count > 0 THEN
    UPDATE public.ingredient_identifiers
       SET association_status = 'ambiguous',
           reviewed_by = p_reviewer_id,
           reviewed_at = now()
     WHERE id = identifier_id_value;
  END IF;

  INSERT INTO public.ingredient_identifier_evidence (
    ingredient_identifier_id, reference_record_id
  )
  SELECT identifier_id_value, evidence.reference_record_id
  FROM public.ingredient_identity_candidate_identifier_evidence AS evidence
  JOIN public.ingredient_reference_records AS reference
    ON reference.id = evidence.reference_record_id
  WHERE evidence.candidate_identifier_id = candidate_identifier_row.id
    AND evidence.evidence_role = 'supports'
    AND reference.review_status <> 'rejected'
  ON CONFLICT DO NOTHING;

  UPDATE public.ingredient_identity_candidate_identifiers
     SET status = 'approved',
         ingredient_identifier_id = identifier_id_value
   WHERE id = candidate_identifier_row.id;

  INSERT INTO public.ingredient_identity_review_history (
    candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
  )
  VALUES (
    candidate_row.id, 'identifier', candidate_identifier_row.id,
    CASE WHEN target_count > 0 THEN 'identifier_ambiguous' ELSE 'identifier_approved' END,
    p_reviewer_id, p_review_notes
  );

  RETURN jsonb_build_object(
    'status', 'approved',
    'association_status', CASE WHEN target_count > 0 THEN 'ambiguous' ELSE 'verified' END,
    'candidate_identifier_id', candidate_identifier_row.id,
    'ingredient_identifier_id', identifier_id_value,
    'idempotent', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_ingredient_identity_candidate_alias(
  p_candidate_alias_id uuid,
  p_reviewer_id uuid,
  p_allow_ambiguous boolean DEFAULT false,
  p_review_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  candidate_alias_row public.ingredient_identity_candidate_aliases%ROWTYPE;
  candidate_row public.ingredient_identity_candidates%ROWTYPE;
  candidate_id_value uuid;
  ingredient_id_value uuid;
  alias_id_value uuid;
  canonical_name_conflict boolean;
  alias_target_count integer;
BEGIN
  IF p_candidate_alias_id IS NULL OR p_reviewer_id IS NULL
     OR p_allow_ambiguous IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_reviewer_id) THEN
    RAISE EXCEPTION 'A valid alias candidate and reviewer are required' USING ERRCODE = '22023';
  END IF;

  SELECT alias.candidate_id
    INTO candidate_id_value
    FROM public.ingredient_identity_candidate_aliases AS alias
   WHERE alias.id = p_candidate_alias_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingredient alias candidate was not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT *
    INTO candidate_row
    FROM public.ingredient_identity_candidates
   WHERE id = candidate_id_value
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingredient identity candidate was not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT *
    INTO candidate_alias_row
    FROM public.ingredient_identity_candidate_aliases
   WHERE id = p_candidate_alias_id
     AND candidate_id = candidate_row.id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingredient alias candidate was not found' USING ERRCODE = 'P0002';
  END IF;

  IF candidate_alias_row.status = 'approved' THEN
    RETURN jsonb_build_object(
      'status', 'approved',
      'candidate_alias_id', candidate_alias_row.id,
      'ingredient_alias_id', candidate_alias_row.ingredient_alias_id,
      'idempotent', true
    );
  END IF;

  IF candidate_row.status <> 'approved'
     OR candidate_alias_row.status NOT IN ('pending_review', 'ambiguous') THEN
    RAISE EXCEPTION 'Only reviewable aliases on an approved candidate can be approved'
      USING ERRCODE = '22023';
  END IF;
  PERFORM 1
    FROM public.ingredient_identity_candidate_alias_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
   WHERE evidence.candidate_alias_id = candidate_alias_row.id
   ORDER BY reference.id
   FOR SHARE OF reference;

  IF EXISTS (
    SELECT 1
    FROM public.ingredient_identity_candidate_alias_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
    WHERE evidence.candidate_alias_id = candidate_alias_row.id
      AND reference.review_status <> 'rejected'
      AND (
        evidence.evidence_role = 'contradicts'
        OR (
          evidence.evidence_role = 'supports'
          AND (
            reference.verification_status IN ('conflicting', 'incomplete')
            OR reference.ingredient_match_status IN ('ambiguous', 'conflicting')
          )
        )
      )
  ) THEN
    UPDATE public.ingredient_identity_candidate_aliases
       SET status = 'ambiguous'
     WHERE id = candidate_alias_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'alias', candidate_alias_row.id, 'alias_ambiguous',
      p_reviewer_id, 'Alias evidence is contradictory or unresolved.'
    );
    RETURN jsonb_build_object(
      'status', 'ambiguous',
      'candidate_alias_id', candidate_alias_row.id,
      'ingredient_alias_id', NULL,
      'idempotent', false
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.ingredient_identity_candidate_alias_evidence AS evidence
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = evidence.reference_record_id
    WHERE evidence.candidate_alias_id = candidate_alias_row.id
      AND evidence.evidence_role = 'supports'
      AND reference.review_status <> 'rejected'
  ) THEN
    RAISE EXCEPTION 'The proposed alias requires supporting source evidence'
      USING ERRCODE = '22023';
  END IF;
  IF p_allow_ambiguous AND NULLIF(btrim(p_review_notes), '') IS NULL THEN
    RAISE EXCEPTION 'An explanation is required to approve an ambiguous alias association'
      USING ERRCODE = '22023';
  END IF;

  ingredient_id_value := candidate_row.approved_ingredient_id;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ingredient-alias:' || candidate_alias_row.normalized_alias, 0)
  );

  IF candidate_alias_row.normalized_alias = candidate_row.normalized_name THEN
    UPDATE public.ingredient_identity_candidate_aliases
       SET status = 'conflicting'
     WHERE id = candidate_alias_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'alias', candidate_alias_row.id, 'alias_conflicting',
      p_reviewer_id, 'Alias duplicates the canonical INCI name.'
    );
    RETURN jsonb_build_object(
      'status', 'conflicting',
      'candidate_alias_id', candidate_alias_row.id,
      'ingredient_alias_id', NULL,
      'idempotent', false
    );
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.ingredients AS ingredient
    WHERE ingredient.normalized_name = candidate_alias_row.normalized_alias
      AND ingredient.id <> ingredient_id_value
  ) OR EXISTS (
    SELECT 1
    FROM public.ingredient_name_history AS history
    WHERE history.ingredient_id <> ingredient_id_value
      AND (
        history.previous_normalized_name = candidate_alias_row.normalized_alias
        OR history.new_normalized_name = candidate_alias_row.normalized_alias
      )
  )
  INTO canonical_name_conflict;

  SELECT count(DISTINCT alias.ingredient_id)
    INTO alias_target_count
    FROM public.ingredient_aliases AS alias
   WHERE alias.normalized_alias = candidate_alias_row.normalized_alias
     AND alias.ingredient_id <> ingredient_id_value;

  IF canonical_name_conflict THEN
    UPDATE public.ingredient_identity_candidate_aliases
       SET status = 'conflicting'
     WHERE id = candidate_alias_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'alias', candidate_alias_row.id, 'alias_conflicting',
      p_reviewer_id, 'Proposed alias matches another canonical ingredient name or history.'
    );
    RETURN jsonb_build_object(
      'status', 'conflicting',
      'candidate_alias_id', candidate_alias_row.id,
      'ingredient_alias_id', NULL,
      'idempotent', false
    );
  END IF;

  IF alias_target_count > 0 AND NOT p_allow_ambiguous THEN
    UPDATE public.ingredient_identity_candidate_aliases
       SET status = 'ambiguous'
     WHERE id = candidate_alias_row.id;
    INSERT INTO public.ingredient_identity_review_history (
      candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
    )
    VALUES (
      candidate_row.id, 'alias', candidate_alias_row.id,
      'alias_ambiguous',
      p_reviewer_id, 'Alias conflicts with an existing canonical name or alias.'
    );
    RETURN jsonb_build_object(
      'status', 'ambiguous',
      'candidate_alias_id', candidate_alias_row.id,
      'ingredient_alias_id', NULL,
      'idempotent', false
    );
  END IF;

  PERFORM pg_catalog.set_config(
    'care.allow_ambiguous_ingredient_alias',
    CASE WHEN p_allow_ambiguous THEN 'on' ELSE 'off' END,
    true
  );

  INSERT INTO public.ingredient_aliases (
    ingredient_id, alias_name, normalized_alias, language_code, alias_type
  )
  VALUES (
    ingredient_id_value,
    btrim(candidate_alias_row.alias_name),
    candidate_alias_row.normalized_alias,
    candidate_alias_row.language_code,
    candidate_alias_row.alias_type
  )
  ON CONFLICT (ingredient_id, normalized_alias) DO NOTHING
  RETURNING id INTO alias_id_value;

  IF alias_id_value IS NULL THEN
    SELECT alias.id
      INTO alias_id_value
      FROM public.ingredient_aliases AS alias
     WHERE alias.ingredient_id = ingredient_id_value
       AND alias.normalized_alias = candidate_alias_row.normalized_alias;
  END IF;

  INSERT INTO public.ingredient_alias_evidence (
    ingredient_alias_id, reference_record_id, reviewed_by
  )
  SELECT alias_id_value, evidence.reference_record_id, p_reviewer_id
  FROM public.ingredient_identity_candidate_alias_evidence AS evidence
  JOIN public.ingredient_reference_records AS reference
    ON reference.id = evidence.reference_record_id
  WHERE evidence.candidate_alias_id = candidate_alias_row.id
    AND evidence.evidence_role = 'supports'
    AND reference.review_status <> 'rejected'
  ON CONFLICT DO NOTHING;

  PERFORM pg_catalog.set_config('care.allow_ambiguous_ingredient_alias', 'off', true);

  UPDATE public.ingredient_identity_candidate_aliases
     SET status = 'approved',
         ingredient_alias_id = alias_id_value
   WHERE id = candidate_alias_row.id;

  INSERT INTO public.ingredient_identity_review_history (
    candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
  )
  VALUES (
    candidate_row.id, 'alias', candidate_alias_row.id, 'alias_approved',
    p_reviewer_id, p_review_notes
  );

  RETURN jsonb_build_object(
    'status', 'approved',
    'ingredient_alias_id', alias_id_value,
    'candidate_alias_id', candidate_alias_row.id,
    'ambiguous_association', canonical_name_conflict OR alias_target_count > 0,
    'idempotent', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.review_ingredient_identity_subject(
  p_candidate_id uuid,
  p_subject_type text,
  p_subject_id uuid,
  p_decision text,
  p_reviewer_id uuid,
  p_review_notes text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  candidate_row public.ingredient_identity_candidates%ROWTYPE;
  subject_status text;
  event_type_value text;
  result_status text;
BEGIN
  IF p_candidate_id IS NULL
     OR p_subject_type IS NULL
     OR p_subject_type NOT IN ('candidate', 'identifier', 'alias')
     OR p_subject_id IS NULL
     OR p_decision IS NULL
     OR p_reviewer_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_reviewer_id)
     OR NULLIF(btrim(p_review_notes), '') IS NULL THEN
    RAISE EXCEPTION 'A valid review subject, reviewer, decision, and notes are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO candidate_row
    FROM public.ingredient_identity_candidates
   WHERE id = p_candidate_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ingredient identity candidate was not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_subject_type = 'candidate' THEN
    IF p_subject_id <> candidate_row.id THEN
      RAISE EXCEPTION 'Candidate review subject must match its candidate'
        USING ERRCODE = '22023';
    END IF;

    IF p_decision IN ('rejected', 'unresolved')
       AND candidate_row.status = 'pending_review' THEN
      UPDATE public.ingredient_identity_candidates
         SET status = p_decision,
             conflict_ingredient_id = NULL
       WHERE id = candidate_row.id;
      event_type_value := 'candidate_' || p_decision;
      result_status := p_decision;
    ELSIF p_decision = 'reopen'
       AND candidate_row.status IN ('unresolved', 'conflicting') THEN
      UPDATE public.ingredient_identity_candidates
         SET status = 'pending_review',
             conflict_ingredient_id = NULL
       WHERE id = candidate_row.id;
      event_type_value := 'candidate_reopened';
      result_status := 'pending_review';
    ELSE
      RAISE EXCEPTION 'Candidate is not in a state that permits this review decision'
        USING ERRCODE = '22023';
    END IF;
  ELSIF p_subject_type = 'identifier' THEN
    IF p_decision <> 'rejected'
       OR candidate_row.status NOT IN ('pending_review', 'approved') THEN
      RAISE EXCEPTION 'Only proposed identifiers can be rejected'
        USING ERRCODE = '22023';
    END IF;

    SELECT identifier.status
      INTO subject_status
      FROM public.ingredient_identity_candidate_identifiers AS identifier
     WHERE identifier.id = p_subject_id
       AND identifier.candidate_id = candidate_row.id
     FOR UPDATE;
    IF NOT FOUND OR subject_status NOT IN ('pending_review', 'ambiguous') THEN
      RAISE EXCEPTION 'Identifier is not in a reviewable state'
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.ingredient_identity_candidate_identifiers
       SET status = 'rejected'
     WHERE id = p_subject_id;
    event_type_value := 'identifier_rejected';
  ELSE
    IF p_decision <> 'rejected'
       OR candidate_row.status NOT IN ('pending_review', 'approved') THEN
      RAISE EXCEPTION 'Only proposed aliases can be rejected'
        USING ERRCODE = '22023';
    END IF;

    SELECT alias.status
      INTO subject_status
      FROM public.ingredient_identity_candidate_aliases AS alias
     WHERE alias.id = p_subject_id
       AND alias.candidate_id = candidate_row.id
     FOR UPDATE;
    IF NOT FOUND OR subject_status NOT IN ('pending_review', 'ambiguous') THEN
      RAISE EXCEPTION 'Alias is not in a reviewable state'
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.ingredient_identity_candidate_aliases
       SET status = 'rejected'
     WHERE id = p_subject_id;
    event_type_value := 'alias_rejected';
  END IF;

  INSERT INTO public.ingredient_identity_review_history (
    candidate_id, subject_type, subject_id, event_type, reviewed_by, review_notes
  )
  VALUES (
    candidate_row.id, p_subject_type, p_subject_id, event_type_value,
    p_reviewer_id, btrim(p_review_notes)
  );

  RETURN jsonb_build_object(
    'status', result_status,
    'candidate_id', candidate_row.id,
    'subject_type', p_subject_type,
    'subject_id', p_subject_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_ingredient_name_change(
  p_request_id uuid,
  p_ingredient_id uuid,
  p_reviewer_id uuid,
  p_change_type text,
  p_new_name text,
  p_replacement_ingredient_id uuid,
  p_reference_record_ids uuid[],
  p_review_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  ingredient_row public.ingredients%ROWTYPE;
  history_row public.ingredient_name_history%ROWTYPE;
  new_name_value text;
  new_normalized_name_value text;
  existing_reference_ids uuid[];
  requested_reference_ids uuid[];
  replacement_status text;
  history_id_value uuid;
BEGIN
  IF p_request_id IS NULL OR p_ingredient_id IS NULL OR p_reviewer_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_reviewer_id)
     OR p_change_type IS NULL
     OR p_change_type NOT IN ('renamed', 'retired', 'superseded')
     OR p_reference_record_ids IS NULL
     OR cardinality(p_reference_record_ids) = 0 THEN
    RAISE EXCEPTION 'Valid name-change details, reviewer, and source evidence are required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ingredient-name-change-request:' || p_request_id::text, 0)
  );

  SELECT *
    INTO history_row
    FROM public.ingredient_name_history
   WHERE request_id = p_request_id;
  IF FOUND THEN
    SELECT array_agg(evidence.reference_record_id ORDER BY evidence.reference_record_id)
      INTO existing_reference_ids
      FROM public.ingredient_name_history_evidence AS evidence
     WHERE evidence.name_history_id = history_row.id;
    SELECT array_agg(DISTINCT evidence.reference_record_id ORDER BY evidence.reference_record_id)
      INTO requested_reference_ids
      FROM unnest(p_reference_record_ids) AS evidence(reference_record_id);
    IF history_row.ingredient_id <> p_ingredient_id
       OR history_row.reviewed_by <> p_reviewer_id
       OR history_row.change_type <> p_change_type
       OR history_row.new_name IS DISTINCT FROM NULLIF(btrim(p_new_name), '')
       OR history_row.replacement_ingredient_id IS DISTINCT FROM p_replacement_ingredient_id
       OR history_row.review_notes IS DISTINCT FROM p_review_notes
       OR existing_reference_ids IS DISTINCT FROM requested_reference_ids THEN
      RAISE EXCEPTION 'Name-change request ID was already used for a different decision'
        USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object(
      'status', history_row.change_type,
      'history_id', history_row.id,
      'ingredient_id', history_row.ingredient_id,
      'idempotent', true
    );
  END IF;

  SELECT *
    INTO ingredient_row
    FROM public.ingredients
   WHERE id = p_ingredient_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canonical ingredient was not found' USING ERRCODE = 'P0002';
  END IF;
  IF ingredient_row.identity_status <> 'active' THEN
    RAISE EXCEPTION 'Only active canonical ingredients can be renamed, retired, or superseded'
      USING ERRCODE = '22023';
  END IF;
  PERFORM 1
    FROM unnest(p_reference_record_ids) AS source_evidence(reference_record_id)
    JOIN public.ingredient_reference_records AS reference
      ON reference.id = source_evidence.reference_record_id
   ORDER BY reference.id
   FOR SHARE OF reference;

  IF EXISTS (
    SELECT 1
    FROM unnest(p_reference_record_ids) AS source_evidence(reference_record_id)
    LEFT JOIN public.ingredient_reference_records AS reference
      ON reference.id = source_evidence.reference_record_id
    WHERE reference.id IS NULL
       OR reference.review_status = 'rejected'
       OR reference.verification_status NOT IN ('source-reported', 'reference-matched')
       OR reference.ingredient_match_status NOT IN (
         'exact_name', 'alias_matched', 'identifier_matched'
       )
  ) THEN
    RAISE EXCEPTION 'Name-change evidence must be non-rejected and have resolved verification and matching'
      USING ERRCODE = '22023';
  END IF;

  IF p_change_type = 'renamed' THEN
    new_name_value := NULLIF(btrim(p_new_name), '');
    IF new_name_value IS NULL OR p_replacement_ingredient_id IS NOT NULL THEN
      RAISE EXCEPTION 'A rename requires a new name and cannot specify a replacement ingredient'
        USING ERRCODE = '22023';
    END IF;
    new_normalized_name_value := lower(new_name_value);
    IF new_normalized_name_value = ingredient_row.normalized_name THEN
      RAISE EXCEPTION 'The proposed name is already the current canonical name'
        USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM unnest(p_reference_record_ids) AS source_evidence(reference_record_id)
      JOIN public.ingredient_reference_records AS reference
        ON reference.id = source_evidence.reference_record_id
      WHERE lower(btrim(reference.source_ingredient_name)) = new_normalized_name_value
         OR EXISTS (
           SELECT 1
           FROM public.ingredient_reference_names AS reference_name
           WHERE reference_name.reference_record_id = reference.id
             AND reference_name.normalized_name = new_normalized_name_value
         )
    ) THEN
      RAISE EXCEPTION 'Rename evidence must contain the proposed name exactly'
        USING ERRCODE = '22023';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('ingredient-name:' || new_normalized_name_value, 0)
    );
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('ingredient-alias:' || new_normalized_name_value, 0)
    );
    IF EXISTS (
      SELECT 1
      FROM public.ingredients AS ingredient
      WHERE ingredient.normalized_name = new_normalized_name_value
        AND ingredient.id <> ingredient_row.id
    ) OR EXISTS (
      SELECT 1
      FROM public.ingredient_aliases AS alias
      WHERE alias.normalized_alias = new_normalized_name_value
        AND alias.ingredient_id <> ingredient_row.id
    ) OR EXISTS (
      SELECT 1
      FROM public.ingredient_name_history AS history
      WHERE history.ingredient_id <> ingredient_row.id
        AND (
          history.previous_normalized_name = new_normalized_name_value
          OR history.new_normalized_name = new_normalized_name_value
        )
    ) THEN
      RAISE EXCEPTION 'The proposed canonical name conflicts with an existing ingredient or alias'
        USING ERRCODE = '23505';
    END IF;
  ELSIF p_change_type = 'retired' THEN
    IF p_new_name IS NOT NULL OR p_replacement_ingredient_id IS NOT NULL THEN
      RAISE EXCEPTION 'Retirement cannot specify a new or replacement ingredient'
        USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM unnest(p_reference_record_ids) AS source_evidence(reference_record_id)
      JOIN public.ingredient_reference_records AS reference
        ON reference.id = source_evidence.reference_record_id
      WHERE reference.ingredient_id = ingredient_row.id
         OR lower(btrim(reference.source_ingredient_name)) = ingredient_row.normalized_name
         OR EXISTS (
           SELECT 1
           FROM public.ingredient_reference_names AS reference_name
           WHERE reference_name.reference_record_id = reference.id
             AND reference_name.normalized_name = ingredient_row.normalized_name
         )
    ) THEN
      RAISE EXCEPTION 'Retirement evidence must identify the ingredient being retired'
        USING ERRCODE = '22023';
    END IF;
  ELSE
    IF p_new_name IS NOT NULL OR p_replacement_ingredient_id IS NULL
       OR p_replacement_ingredient_id = p_ingredient_id THEN
      RAISE EXCEPTION 'Supersession requires a different active replacement ingredient'
        USING ERRCODE = '22023';
    END IF;
    SELECT replacement.identity_status
      INTO replacement_status
      FROM public.ingredients AS replacement
     WHERE replacement.id = p_replacement_ingredient_id
     FOR UPDATE;
    IF NOT FOUND OR replacement_status <> 'active' THEN
      RAISE EXCEPTION 'Supersession requires a different active replacement ingredient'
        USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM unnest(p_reference_record_ids) AS source_evidence(reference_record_id)
      JOIN public.ingredient_reference_records AS reference
        ON reference.id = source_evidence.reference_record_id
      WHERE reference.ingredient_id = p_replacement_ingredient_id
    ) THEN
      RAISE EXCEPTION 'Supersession evidence must identify the replacement ingredient'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.ingredient_name_history (
    request_id, ingredient_id, change_type, previous_name, previous_normalized_name,
    new_name, new_normalized_name, replacement_ingredient_id, reviewed_by, review_notes
  )
  VALUES (
    p_request_id,
    ingredient_row.id,
    p_change_type,
    ingredient_row.inci_name,
    ingredient_row.normalized_name,
    new_name_value,
    new_normalized_name_value,
    p_replacement_ingredient_id,
    p_reviewer_id,
    p_review_notes
  )
  RETURNING id INTO history_id_value;

  INSERT INTO public.ingredient_name_history_evidence (name_history_id, reference_record_id)
  SELECT history_id_value, source_evidence.reference_record_id
  FROM unnest(p_reference_record_ids) AS source_evidence(reference_record_id)
  ON CONFLICT DO NOTHING;

  IF p_change_type = 'renamed' THEN
    UPDATE public.ingredients
       SET inci_name = new_name_value,
           normalized_name = new_normalized_name_value
     WHERE id = ingredient_row.id;
  ELSE
    UPDATE public.ingredients
       SET identity_status = 'retired'
     WHERE id = ingredient_row.id;
  END IF;

  RETURN jsonb_build_object(
    'status', p_change_type,
    'history_id', history_id_value,
    'ingredient_id', ingredient_row.id,
    'replacement_ingredient_id', p_replacement_ingredient_id,
    'idempotent', false
  );
END;
$$;

ALTER TABLE public.ingredient_identifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_identity_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_identity_candidate_name_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_identity_candidate_identifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_identity_candidate_identifier_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_identity_candidate_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_identity_candidate_alias_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_identifier_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_alias_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_identity_review_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_name_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_name_history_evidence ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.ingredient_identifiers,
  public.ingredient_identity_candidates,
  public.ingredient_identity_candidate_name_evidence,
  public.ingredient_identity_candidate_identifiers,
  public.ingredient_identity_candidate_identifier_evidence,
  public.ingredient_identity_candidate_aliases,
  public.ingredient_identity_candidate_alias_evidence,
  public.ingredient_identifier_evidence,
  public.ingredient_alias_evidence,
  public.ingredient_identity_review_history,
  public.ingredient_name_history,
  public.ingredient_name_history_evidence
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE
  public.ingredient_identifiers,
  public.ingredient_identity_candidates,
  public.ingredient_identity_candidate_name_evidence,
  public.ingredient_identity_candidate_identifiers,
  public.ingredient_identity_candidate_identifier_evidence,
  public.ingredient_identity_candidate_aliases,
  public.ingredient_identity_candidate_alias_evidence,
  public.ingredient_identifier_evidence,
  public.ingredient_alias_evidence,
  public.ingredient_identity_review_history,
  public.ingredient_name_history,
  public.ingredient_name_history_evidence
FROM service_role;

GRANT SELECT, INSERT ON TABLE
  public.ingredient_identity_candidates,
  public.ingredient_identity_candidate_identifiers,
  public.ingredient_identity_candidate_aliases
TO service_role;

GRANT SELECT, INSERT ON TABLE
  public.ingredient_identifiers,
  public.ingredient_identity_candidate_name_evidence,
  public.ingredient_identity_candidate_identifier_evidence,
  public.ingredient_identity_candidate_alias_evidence,
  public.ingredient_identifier_evidence,
  public.ingredient_alias_evidence,
  public.ingredient_identity_review_history,
  public.ingredient_name_history,
  public.ingredient_name_history_evidence
TO service_role;

REVOKE ALL ON FUNCTION public.approve_ingredient_identity_candidate(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_ingredient_identity_candidate(uuid, uuid)
  TO service_role;

REVOKE ALL ON FUNCTION public.submit_ingredient_identity_candidate(jsonb, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_ingredient_identity_candidate(jsonb, uuid)
  TO service_role;

REVOKE ALL ON FUNCTION public.approve_ingredient_identity_candidate_identifier(uuid, uuid, boolean, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_ingredient_identity_candidate_identifier(uuid, uuid, boolean, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.approve_ingredient_identity_candidate_alias(uuid, uuid, boolean, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_ingredient_identity_candidate_alias(uuid, uuid, boolean, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.review_ingredient_identity_subject(uuid, text, uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.review_ingredient_identity_subject(uuid, text, uuid, text, uuid, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.record_ingredient_name_change(uuid, uuid, uuid, text, text, uuid, uuid[], text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ingredient_name_change(uuid, uuid, uuid, text, text, uuid, uuid[], text)
  TO service_role;

COMMIT;
