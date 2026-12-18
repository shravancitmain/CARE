-- CARE ingredient identity workflow functional test.
-- Run only against a disposable database with all migrations applied.
-- Set the reviewer UUID in care.test_reviewer_id below before running.
-- The UUID cast in reviewer_id validates the supplied value.
-- The test creates temporary catalogue/reference fixtures and rolls them all back.

BEGIN;

-- Replace the empty string with an existing contributor profile UUID.
SET LOCAL care.test_reviewer_id = '7c39b6bf-5e87-438b-8eeb-4d1f4aab6808';

DO $test$
DECLARE
  reviewer_id uuid := NULLIF(current_setting('care.test_reviewer_id', true), '')::uuid;
  test_source_id uuid;
  import_result jsonb;
  import_payload jsonb;
  records_payload jsonb;
  result_payload jsonb;
  v_import_id uuid;
  reference_ids uuid[];
  suffix text := left(replace(gen_random_uuid()::text, '-', ''), 12);
  shared_alias text := 'CareTest Alpha Alias ' || suffix;
  beta_name text := 'CareTest Extract Beta ' || suffix;
  gamma_name text := 'CareTest Extract Gamma ' || suffix;
  unresolved_name text := 'CareTest Unresolved ' || suffix;
  insufficient_name text := 'CareTest Insufficient Evidence ' || suffix;
  invalid_submission_name text := 'CareTest Invalid Evidence ' || suffix;
  proposed_rename text := 'CareTest Extract Alpha Renamed ' || suffix;
  mismatched_rename text := 'CareTest Name Not In Evidence ' || suffix;
  candidate_alpha_id uuid;
  candidate_beta_id uuid;
  candidate_gamma_id uuid;
  candidate_unresolved_id uuid;
  candidate_insufficient_id uuid;
  ingredient_alpha_id uuid;
  ingredient_beta_id uuid;
  ingredient_gamma_id uuid;
  candidate_alias_id uuid;
  candidate_identifier_id uuid;
  candidate_identifier_ids uuid[];
  identifier_mapping_id uuid;
  rename_request_id uuid;
  failed_rename_request_id uuid;
  rename_history_id uuid;
  expected_error_caught boolean;
  versions_before_count bigint;
  versions_after_count bigint;
  versions_before_hash text;
  versions_after_hash text;
  product_ingredients_before_count bigint;
  product_ingredients_after_count bigint;
  product_ingredients_before_hash text;
  product_ingredients_after_hash text;
BEGIN
  IF reviewer_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = reviewer_id) THEN
    RAISE EXCEPTION
      'Set care.test_reviewer_id to an existing contributor profile UUID before running this test';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.ingredients
    WHERE normalized_name IN (
      lower('CareTest Extract Alpha'),
      lower(beta_name),
      lower(gamma_name),
      lower(unresolved_name),
      lower(insufficient_name),
      lower(proposed_rename)
    )
  ) OR EXISTS (
    SELECT 1
    FROM public.ingredient_aliases
    WHERE normalized_alias = lower(btrim(shared_alias))
  ) OR EXISTS (
    SELECT 1
    FROM public.ingredient_identity_candidates
    WHERE normalized_name IN (
      lower('CareTest Extract Alpha'),
      lower(beta_name),
      lower(gamma_name),
      lower(unresolved_name),
      lower(insufficient_name),
      lower(proposed_rename)
    )
  ) OR EXISTS (
    SELECT 1
    FROM public.ingredient_name_history
    WHERE previous_normalized_name IN (
      lower('CareTest Extract Alpha'), lower(proposed_rename)
    )
       OR new_normalized_name IN (
         lower('CareTest Extract Alpha'), lower(proposed_rename)
       )
  ) THEN
    RAISE EXCEPTION
      'A generated test identity already exists; run in a clean disposable database';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.ingredients
    WHERE cas_number = '7654321-00-6'
       OR ec_number = '987-654-9'
  ) OR EXISTS (
    SELECT 1
    FROM public.ingredient_identifiers
    WHERE (identifier_type = 'cas' AND identifier_value = '7654321-00-6')
       OR (identifier_type = 'ec' AND identifier_value = '987-654-9')
  ) THEN
    RAISE EXCEPTION
      'A test identifier is already in use; use a clean disposable database';
  END IF;

  -- These test values have valid checksum digits. The migration itself enforces
  -- identifier format, not the CAS/EC checksum algorithms.
  INSERT INTO public.data_sources (code, name, source_type, base_url)
  VALUES (
    'care_identity_test_' || suffix,
    'CARE identity workflow test fixture',
    'other',
    'https://example.invalid/'
  )
  RETURNING id INTO test_source_id;

  SELECT count(*),
         coalesce(
           md5(string_agg(md5(to_jsonb(row_data)::text), '' ORDER BY row_data.id)),
           md5('')
         )
  INTO versions_before_count, versions_before_hash
  FROM public.product_versions AS row_data;

  SELECT count(*),
         coalesce(
           md5(string_agg(md5(to_jsonb(row_data)::text), '' ORDER BY row_data.id)),
           md5('')
         )
  INTO product_ingredients_before_count, product_ingredients_before_hash
  FROM public.product_ingredients AS row_data;

  SELECT jsonb_agg(
    jsonb_build_object(
      'source_row_number', source_row_number,
      'source_identifier_type', 'test_fixture',
      'source_identifier', 'CARE-TEST-001',
      'source_ingredient_name',
        CASE source_row_number
          WHEN 1 THEN 'CareTest Extract Alpha'
          WHEN 2 THEN 'CareTest Extract Alpha'
          WHEN 3 THEN 'CareTest Extract Alpha'
          WHEN 4 THEN shared_alias
          WHEN 5 THEN beta_name
          WHEN 6 THEN shared_alias
          WHEN 7 THEN gamma_name
          WHEN 8 THEN gamma_name
          WHEN 9 THEN gamma_name
          WHEN 10 THEN unresolved_name
          WHEN 11 THEN insufficient_name
          WHEN 12 THEN proposed_rename
          WHEN 16 THEN 'CareTest Extract Alpha'
          ELSE 'CARE-TEST-EVIDENCE-' || source_row_number
        END,
      'ingredient_match_status', 'unknown',
      'source_url',
        'https://example.invalid/CARE-TEST-001/' || source_row_number,
      'retrieved_at', clock_timestamp(),
      'original_record', jsonb_build_object(
        'test_fixture', true,
        'source_identifier', 'CARE-TEST-001',
        'row', source_row_number
      ),
      'record_fingerprint',
        md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text)
    )
    ORDER BY source_row_number
  )
  INTO records_payload
  FROM generate_series(1, 16) AS rows(source_row_number);

  import_payload := jsonb_build_object(
    'data_source_id', test_source_id,
    'created_by', reviewer_id,
    'input_format', 'manual',
    'total_rows', 16,
    'duplicate_rows', 0,
    'rejected_rows', 0,
    'error_report', '[]'::jsonb
  );

  import_result := public.persist_ingredient_reference_import(
    import_payload,
    records_payload
  );
  IF import_result ->> 'status' IS DISTINCT FROM 'completed'
     OR (import_result ->> 'imported_rows')::integer IS DISTINCT FROM 16 THEN
    RAISE EXCEPTION 'Synthetic reference import failed: %', import_result;
  END IF;

  v_import_id := (import_result ->> 'import_id')::uuid;

  SELECT array_agg(id ORDER BY source_row_number)
  INTO reference_ids
  FROM public.ingredient_reference_records AS reference
  WHERE reference.import_id = v_import_id;

  IF cardinality(reference_ids) IS DISTINCT FROM 16
     OR (SELECT count(*)
         FROM public.ingredient_reference_records AS reference
         WHERE reference.import_id = v_import_id
           AND reference.source_identifier = 'CARE-TEST-001') <> 16 THEN
    RAISE EXCEPTION
      'Expected 16 isolated evidence records carrying source identifier CARE-TEST-001';
  END IF;

  -- 1-3. Submit the specified candidate, verify pending status, approve it,
  -- and verify repeat approval is idempotent.
  result_payload := public.submit_ingredient_identity_candidate(
    jsonb_build_object(
      'proposed_inci_name', 'CareTest Extract Alpha',
      'name_evidence', jsonb_build_array(
        jsonb_build_object(
          'reference_record_id', reference_ids[1],
          'evidence_role', 'supports'
        )
      ),
      'identifiers', jsonb_build_array(
        jsonb_build_object(
          'identifier_type', 'cas',
          'identifier_value', '7654321-00-6',
          'evidence', jsonb_build_array(
            jsonb_build_object(
              'reference_record_id', reference_ids[2],
              'evidence_role', 'supports'
            )
          )
        ),
        jsonb_build_object(
          'identifier_type', 'ec',
          'identifier_value', '987-654-9',
          'evidence', jsonb_build_array(
            jsonb_build_object(
              'reference_record_id', reference_ids[3],
              'evidence_role', 'supports'
            )
          )
        )
      ),
      'aliases', jsonb_build_array(
        jsonb_build_object(
          'alias_name', shared_alias,
          'alias_type', 'synonym',
          'evidence', jsonb_build_array(
            jsonb_build_object(
              'reference_record_id', reference_ids[4],
              'evidence_role', 'supports'
            )
          )
        )
      )
    ),
    reviewer_id
  );

  IF result_payload ->> 'status' IS DISTINCT FROM 'pending_review' THEN
    RAISE EXCEPTION 'Submission should return pending_review: %', result_payload;
  END IF;
  candidate_alpha_id := (result_payload ->> 'candidate_id')::uuid;

  IF (SELECT status FROM public.ingredient_identity_candidates
      WHERE id = candidate_alpha_id) IS DISTINCT FROM 'pending_review' THEN
    RAISE EXCEPTION 'Submitted candidate is not pending_review';
  END IF;

  result_payload := public.approve_ingredient_identity_candidate(
    candidate_alpha_id,
    reviewer_id
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
     OR result_payload ->> 'idempotent' IS DISTINCT FROM 'false'
     OR result_payload ->> 'candidate_id' IS DISTINCT FROM candidate_alpha_id::text
     OR NULLIF(result_payload ->> 'ingredient_id', '') IS NULL THEN
    RAISE EXCEPTION 'Canonical approval returned an unexpected result: %', result_payload;
  END IF;
  ingredient_alpha_id := (result_payload ->> 'ingredient_id')::uuid;
  IF (SELECT status FROM public.ingredient_identity_candidates
      WHERE id = candidate_alpha_id) IS DISTINCT FROM 'approved'
     OR (SELECT approved_ingredient_id
         FROM public.ingredient_identity_candidates
         WHERE id = candidate_alpha_id) IS DISTINCT FROM ingredient_alpha_id THEN
    RAISE EXCEPTION 'Canonical candidate status or approved ingredient link is incorrect';
  END IF;

  result_payload := public.approve_ingredient_identity_candidate(
    candidate_alpha_id,
    reviewer_id
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
     OR result_payload ->> 'idempotent' IS DISTINCT FROM 'true'
     OR result_payload ->> 'ingredient_id' IS DISTINCT FROM ingredient_alpha_id::text
     OR (SELECT count(*) FROM public.ingredients
         WHERE normalized_name = lower('CareTest Extract Alpha')) <> 1 THEN
    RAISE EXCEPTION 'Repeat approval was not idempotent: %', result_payload;
  END IF;

  IF (SELECT cas_number FROM public.ingredients WHERE id = ingredient_alpha_id)
       IS DISTINCT FROM '7654321-00-6'
     OR (SELECT ec_number FROM public.ingredients WHERE id = ingredient_alpha_id)
       IS DISTINCT FROM '987-654-9'
     OR (SELECT count(*) FROM public.ingredient_identifiers
         WHERE ingredient_id = ingredient_alpha_id
           AND ((identifier_type = 'cas' AND identifier_value = '7654321-00-6')
             OR (identifier_type = 'ec' AND identifier_value = '987-654-9')
           )
           AND association_status = 'verified') <> 2
     OR NOT EXISTS (
       SELECT 1
       FROM public.ingredient_identifiers AS identifier
       JOIN public.ingredient_identifier_evidence AS evidence
         ON evidence.ingredient_identifier_id = identifier.id
       WHERE identifier.ingredient_id = ingredient_alpha_id
         AND identifier.identifier_type = 'cas'
         AND identifier.identifier_value = '7654321-00-6'
         AND identifier.association_status = 'verified'
         AND evidence.reference_record_id = reference_ids[2]
     )
     OR NOT EXISTS (
       SELECT 1
       FROM public.ingredient_identifiers AS identifier
       JOIN public.ingredient_identifier_evidence AS evidence
         ON evidence.ingredient_identifier_id = identifier.id
       WHERE identifier.ingredient_id = ingredient_alpha_id
         AND identifier.identifier_type = 'ec'
         AND identifier.identifier_value = '987-654-9'
         AND identifier.association_status = 'verified'
         AND evidence.reference_record_id = reference_ids[3]
     ) THEN
    RAISE EXCEPTION 'Single CAS/EC values were not stored on the canonical ingredient';
  END IF;

  -- 4. Alias approval is independent of canonical ingredient approval.
  SELECT id INTO candidate_alias_id
  FROM public.ingredient_identity_candidate_aliases
  WHERE candidate_id = candidate_alpha_id;

  IF (SELECT status FROM public.ingredient_identity_candidate_aliases
      WHERE id = candidate_alias_id) IS DISTINCT FROM 'pending_review' THEN
    RAISE EXCEPTION 'Candidate alias should remain pending after canonical approval';
  END IF;

  result_payload := public.approve_ingredient_identity_candidate_alias(
    candidate_alias_id,
    reviewer_id
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
     OR result_payload ->> 'ambiguous_association' IS DISTINCT FROM 'false'
     OR result_payload ->> 'candidate_alias_id' IS DISTINCT FROM candidate_alias_id::text
     OR NULLIF(result_payload ->> 'ingredient_alias_id', '') IS NULL
     OR result_payload ->> 'idempotent' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Non-ambiguous alias approval failed: %', result_payload;
  END IF;

  IF (SELECT count(*) FROM public.ingredient_alias_evidence
      WHERE reference_record_id = reference_ids[4]
        AND ingredient_alias_id = (result_payload ->> 'ingredient_alias_id')::uuid) <> 1 THEN
    RAISE EXCEPTION 'Approved alias evidence was not persisted';
  END IF;
  IF (SELECT status FROM public.ingredient_identity_candidate_aliases
      WHERE id = candidate_alias_id) IS DISTINCT FROM 'approved'
     OR (SELECT ingredient_alias_id
         FROM public.ingredient_identity_candidate_aliases
         WHERE id = candidate_alias_id) IS DISTINCT FROM
        (result_payload ->> 'ingredient_alias_id')::uuid THEN
    RAISE EXCEPTION 'Approved alias candidate was not linked to its canonical alias';
  END IF;

  result_payload := public.approve_ingredient_identity_candidate_alias(
    candidate_alias_id,
    reviewer_id
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
     OR result_payload ->> 'candidate_alias_id' IS DISTINCT FROM candidate_alias_id::text
     OR result_payload ->> 'ingredient_alias_id' IS DISTINCT FROM
        (SELECT id::text FROM public.ingredient_aliases
         WHERE ingredient_id = ingredient_alpha_id
           AND normalized_alias = lower(btrim(shared_alias)))
     OR result_payload ->> 'idempotent' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Repeat alias approval was not idempotent: %', result_payload;
  END IF;

  -- 5. A second canonical candidate proposes the same normalized alias.
  -- The alias row has no ambiguity column; ambiguity is represented by multiple
  -- ingredient_aliases rows and the RPC result.
  result_payload := public.submit_ingredient_identity_candidate(
    jsonb_build_object(
      'proposed_inci_name', beta_name,
      'name_evidence', jsonb_build_array(
        jsonb_build_object(
          'reference_record_id', reference_ids[5],
          'evidence_role', 'supports'
        )
      ),
      'aliases', jsonb_build_array(
        jsonb_build_object(
          'alias_name', shared_alias,
          'alias_type', 'synonym',
          'evidence', jsonb_build_array(
            jsonb_build_object(
              'reference_record_id', reference_ids[6],
              'evidence_role', 'supports'
            )
          )
        )
      )
    ),
    reviewer_id
  );
  candidate_beta_id := (result_payload ->> 'candidate_id')::uuid;
  result_payload := public.approve_ingredient_identity_candidate(
    candidate_beta_id,
    reviewer_id
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
     OR result_payload ->> 'candidate_id' IS DISTINCT FROM candidate_beta_id::text
     OR NULLIF(result_payload ->> 'ingredient_id', '') IS NULL THEN
    RAISE EXCEPTION 'Second canonical approval failed: %', result_payload;
  END IF;
  ingredient_beta_id := (result_payload ->> 'ingredient_id')::uuid;

  SELECT id INTO candidate_alias_id
  FROM public.ingredient_identity_candidate_aliases
  WHERE candidate_id = candidate_beta_id;

  IF (SELECT status FROM public.ingredient_identity_candidate_aliases
      WHERE id = candidate_alias_id) IS DISTINCT FROM 'ambiguous' THEN
    RAISE EXCEPTION 'Conflicting alias proposal should be marked ambiguous';
  END IF;

  result_payload := public.approve_ingredient_identity_candidate_alias(
    candidate_alias_id,
    reviewer_id,
    true,
    'Test-only explicit ambiguous alias association'
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
     OR result_payload ->> 'ambiguous_association' IS DISTINCT FROM 'true'
     OR result_payload ->> 'candidate_alias_id' IS DISTINCT FROM candidate_alias_id::text
     OR NULLIF(result_payload ->> 'ingredient_alias_id', '') IS NULL
     OR result_payload ->> 'idempotent' IS DISTINCT FROM 'false'
     OR (SELECT status FROM public.ingredient_identity_candidate_aliases
         WHERE id = candidate_alias_id) IS DISTINCT FROM 'approved'
     OR (SELECT ingredient_alias_id
         FROM public.ingredient_identity_candidate_aliases
         WHERE id = candidate_alias_id) IS DISTINCT FROM
        (result_payload ->> 'ingredient_alias_id')::uuid
     OR NOT EXISTS (
       SELECT 1
       FROM public.ingredient_aliases
       WHERE id = (result_payload ->> 'ingredient_alias_id')::uuid
         AND ingredient_id = ingredient_beta_id
     )
     OR (SELECT count(*) FROM public.ingredient_aliases
         WHERE normalized_alias =
           lower(btrim(shared_alias))) <> 2 THEN
    RAISE EXCEPTION 'Explicit ambiguous alias approval failed: %', result_payload;
  END IF;

  -- 6. A third candidate reuses Alpha's identifiers. Its identifier proposals
  -- must first become ambiguous, then require explicit, evidenced approval.
  result_payload := public.submit_ingredient_identity_candidate(
    jsonb_build_object(
      'proposed_inci_name', gamma_name,
      'name_evidence', jsonb_build_array(
        jsonb_build_object(
          'reference_record_id', reference_ids[7],
          'evidence_role', 'supports'
        )
      ),
      'identifiers', jsonb_build_array(
        jsonb_build_object(
          'identifier_type', 'cas',
          'identifier_value', '7654321-00-6',
          'evidence', jsonb_build_array(
            jsonb_build_object(
              'reference_record_id', reference_ids[8],
              'evidence_role', 'supports'
            )
          )
        ),
        jsonb_build_object(
          'identifier_type', 'ec',
          'identifier_value', '987-654-9',
          'evidence', jsonb_build_array(
            jsonb_build_object(
              'reference_record_id', reference_ids[9],
              'evidence_role', 'supports'
            )
          )
        )
      )
    ),
    reviewer_id
  );
  candidate_gamma_id := (result_payload ->> 'candidate_id')::uuid;
  result_payload := public.approve_ingredient_identity_candidate(
    candidate_gamma_id,
    reviewer_id
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
     OR result_payload ->> 'candidate_id' IS DISTINCT FROM candidate_gamma_id::text
     OR NULLIF(result_payload ->> 'ingredient_id', '') IS NULL THEN
    RAISE EXCEPTION 'Third canonical approval failed: %', result_payload;
  END IF;
  ingredient_gamma_id := (result_payload ->> 'ingredient_id')::uuid;

  SELECT array_agg(id ORDER BY identifier_type)
  INTO candidate_identifier_ids
  FROM public.ingredient_identity_candidate_identifiers
  WHERE candidate_id = candidate_gamma_id;

  IF cardinality(candidate_identifier_ids) IS DISTINCT FROM 2
     OR EXISTS (
       SELECT 1
       FROM public.ingredient_identity_candidate_identifiers
       WHERE candidate_id = candidate_gamma_id
         AND status <> 'ambiguous'
     ) THEN
    RAISE EXCEPTION 'Conflicting identifier candidates were not marked ambiguous';
  END IF;

  FOREACH candidate_identifier_id IN ARRAY candidate_identifier_ids
  LOOP
    result_payload := public.approve_ingredient_identity_candidate_identifier(
      candidate_identifier_id,
      reviewer_id,
      true,
      'Test-only explicit ambiguous identifier association'
    );
    IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
       OR result_payload ->> 'association_status' IS DISTINCT FROM 'ambiguous'
       OR result_payload ->> 'candidate_identifier_id' IS DISTINCT FROM candidate_identifier_id::text
       OR NULLIF(result_payload ->> 'ingredient_identifier_id', '') IS NULL
       OR result_payload ->> 'idempotent' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'Explicit ambiguous identifier approval failed: %', result_payload;
    END IF;

    identifier_mapping_id :=
      (result_payload ->> 'ingredient_identifier_id')::uuid;
    IF (SELECT association_status FROM public.ingredient_identifiers
        WHERE id = identifier_mapping_id) IS DISTINCT FROM 'ambiguous' THEN
      RAISE EXCEPTION 'New conflicting identifier mapping is not ambiguous';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.ingredient_identifiers
      WHERE id = identifier_mapping_id
        AND ingredient_id = ingredient_gamma_id
    ) THEN
      RAISE EXCEPTION 'Ambiguous identifier mapping is not linked to the proposed ingredient';
    END IF;
    IF (SELECT status
        FROM public.ingredient_identity_candidate_identifiers
        WHERE id = candidate_identifier_id) IS DISTINCT FROM 'approved'
       OR (SELECT ingredient_identifier_id
           FROM public.ingredient_identity_candidate_identifiers
           WHERE id = candidate_identifier_id) IS DISTINCT FROM identifier_mapping_id THEN
      RAISE EXCEPTION 'Approved identifier candidate was not linked to its mapping';
    END IF;

    result_payload := public.approve_ingredient_identity_candidate_identifier(
      candidate_identifier_id,
      reviewer_id,
      true,
      'Test-only explicit ambiguous identifier association'
    );
    IF result_payload ->> 'status' IS DISTINCT FROM 'approved'
       OR result_payload ->> 'candidate_identifier_id' IS DISTINCT FROM candidate_identifier_id::text
       OR result_payload ->> 'ingredient_identifier_id' IS DISTINCT FROM identifier_mapping_id::text
       OR result_payload ->> 'idempotent' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Repeat identifier approval was not idempotent: %', result_payload;
    END IF;
  END LOOP;
  IF (SELECT cas_number FROM public.ingredients
      WHERE id = ingredient_gamma_id) IS NOT NULL
     OR (SELECT ec_number FROM public.ingredients
         WHERE id = ingredient_gamma_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Ambiguous identifiers were copied to legacy canonical fields';
  END IF;

  -- 7. A conflicting canonical name returns a conflict rather than inserting
  -- a duplicate canonical ingredient.
  result_payload := public.submit_ingredient_identity_candidate(
    jsonb_build_object(
      'proposed_inci_name', 'CareTest Extract Alpha',
      'name_evidence', jsonb_build_array(
        jsonb_build_object(
          'reference_record_id', reference_ids[16],
          'evidence_role', 'supports'
        )
      )
    ),
    reviewer_id
  );
  result_payload := public.approve_ingredient_identity_candidate(
    (result_payload ->> 'candidate_id')::uuid,
    reviewer_id
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'conflicting'
     OR (SELECT count(*) FROM public.ingredients
         WHERE normalized_name = lower('CareTest Extract Alpha')) <> 1 THEN
    RAISE EXCEPTION 'Duplicate canonical identity was not rejected';
  END IF;

  -- 8. Conflicting evidence returns unresolved; rejected evidence cannot be
  -- approved and can be explicitly rejected with the review RPC.
  UPDATE public.ingredient_reference_records
  SET verification_status = 'conflicting'
  WHERE id = reference_ids[10];

  result_payload := public.submit_ingredient_identity_candidate(
    jsonb_build_object(
      'proposed_inci_name', unresolved_name,
      'name_evidence', jsonb_build_array(
        jsonb_build_object(
          'reference_record_id', reference_ids[10],
          'evidence_role', 'supports'
        )
      )
    ),
    reviewer_id
  );
  candidate_unresolved_id := (result_payload ->> 'candidate_id')::uuid;
  result_payload := public.approve_ingredient_identity_candidate(
    candidate_unresolved_id,
    reviewer_id
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'unresolved'
     OR (SELECT status FROM public.ingredient_identity_candidates
         WHERE id = candidate_unresolved_id) IS DISTINCT FROM 'unresolved' THEN
    RAISE EXCEPTION 'Conflicting evidence did not keep the candidate unresolved';
  END IF;

  UPDATE public.ingredient_reference_records
  SET review_status = 'rejected'
  WHERE id = reference_ids[11];

  result_payload := public.submit_ingredient_identity_candidate(
    jsonb_build_object(
      'proposed_inci_name', insufficient_name,
      'name_evidence', jsonb_build_array(
        jsonb_build_object(
          'reference_record_id', reference_ids[11],
          'evidence_role', 'supports'
        )
      )
    ),
    reviewer_id
  );
  candidate_insufficient_id := (result_payload ->> 'candidate_id')::uuid;

  expected_error_caught := false;
  BEGIN
    PERFORM public.approve_ingredient_identity_candidate(
      candidate_insufficient_id,
      reviewer_id
    );
    RAISE EXCEPTION 'Expected approval with rejected evidence to fail'
      USING ERRCODE = 'P0001';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    expected_error_caught := true;
  END;

  IF NOT expected_error_caught
     OR (SELECT status FROM public.ingredient_identity_candidates
         WHERE id = candidate_insufficient_id) IS DISTINCT FROM 'pending_review'
     OR EXISTS (
       SELECT 1 FROM public.ingredients
       WHERE normalized_name = lower(insufficient_name)
     ) THEN
    RAISE EXCEPTION 'Rejected evidence did not fail atomically';
  END IF;

  result_payload := public.review_ingredient_identity_subject(
    candidate_insufficient_id,
    'candidate',
    candidate_insufficient_id,
    'rejected',
    reviewer_id,
    'Test-only rejection for insufficient evidence'
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION 'Explicit candidate rejection failed: %', result_payload;
  END IF;

  -- 11. An evidence FK failure during submission must roll back the candidate
  -- and its submission-history trigger row.
  expected_error_caught := false;
  BEGIN
    PERFORM public.submit_ingredient_identity_candidate(
      jsonb_build_object(
        'proposed_inci_name', invalid_submission_name,
        'name_evidence', jsonb_build_array(
          jsonb_build_object(
            'reference_record_id', gen_random_uuid(),
            'evidence_role', 'supports'
          )
        )
      ),
      reviewer_id
    );
    RAISE EXCEPTION 'Expected missing evidence FK to fail'
      USING ERRCODE = 'P0001';
  EXCEPTION WHEN SQLSTATE '23503' THEN
    expected_error_caught := true;
  END;

  IF NOT expected_error_caught
     OR EXISTS (
       SELECT 1 FROM public.ingredient_identity_candidates
       WHERE normalized_name = lower(invalid_submission_name)
     )
     OR EXISTS (
       SELECT 1 FROM public.ingredient_identity_review_history AS history
       JOIN public.ingredient_identity_candidates AS candidate
         ON candidate.id = history.candidate_id
       WHERE candidate.normalized_name = lower(invalid_submission_name)
     ) THEN
    RAISE EXCEPTION 'Failed submission left candidate or history rows behind';
  END IF;

  -- 9. Rename with exact, resolved evidence; verify old/new history and that
  -- history rows are append-only.
  UPDATE public.ingredient_reference_records
  SET source_ingredient_name = proposed_rename,
      verification_status = 'source-reported',
      ingredient_match_status = 'exact_name',
      review_status = 'reviewed',
      reviewed_by = reviewer_id,
      reviewed_at = now()
  WHERE id = reference_ids[12];

  rename_request_id := gen_random_uuid();
  result_payload := public.record_ingredient_name_change(
    rename_request_id,
    ingredient_alpha_id,
    reviewer_id,
    'renamed',
    proposed_rename,
    NULL,
    ARRAY[reference_ids[12]],
    'Test-only rename'
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'renamed'
     OR result_payload ->> 'idempotent' IS DISTINCT FROM 'false'
     OR NULLIF(result_payload ->> 'history_id', '') IS NULL THEN
    RAISE EXCEPTION 'Rename failed: %', result_payload;
  END IF;
  rename_history_id := (result_payload ->> 'history_id')::uuid;

  IF NOT EXISTS (
    SELECT 1
    FROM public.ingredient_name_history
    WHERE id = rename_history_id
      AND previous_name = 'CareTest Extract Alpha'
      AND new_name = proposed_rename
  ) OR NOT EXISTS (
    SELECT 1 FROM public.ingredient_name_history_evidence
    WHERE name_history_id = rename_history_id
      AND reference_record_id = reference_ids[12]
  ) OR (SELECT inci_name FROM public.ingredients
        WHERE id = ingredient_alpha_id) IS DISTINCT FROM proposed_rename THEN
    RAISE EXCEPTION 'Rename history, evidence link, or canonical name is incorrect';
  END IF;

  result_payload := public.record_ingredient_name_change(
    rename_request_id,
    ingredient_alpha_id,
    reviewer_id,
    'renamed',
    proposed_rename,
    NULL,
    ARRAY[reference_ids[12]],
    'Test-only rename'
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'renamed'
     OR result_payload ->> 'idempotent' IS DISTINCT FROM 'true'
     OR result_payload ->> 'history_id' IS DISTINCT FROM rename_history_id::text
     OR (SELECT count(*) FROM public.ingredient_name_history
         WHERE request_id = rename_request_id) <> 1 THEN
    RAISE EXCEPTION 'Identical rename request was not idempotent';
  END IF;

  expected_error_caught := false;
  BEGIN
    UPDATE public.ingredient_name_history
    SET review_notes = review_notes
    WHERE id = rename_history_id;
  EXCEPTION WHEN SQLSTATE '55000' THEN
    expected_error_caught := true;
  END;
  IF NOT expected_error_caught
     OR NOT EXISTS (
       SELECT 1 FROM public.ingredient_name_history
       WHERE id = rename_history_id
         AND new_name = proposed_rename
     ) THEN
    RAISE EXCEPTION 'Name history was not append-only';
  END IF;

  -- 11. A rename request with evidence that does not contain the new name
  -- raises 22023 and creates no history or ingredient change.
  UPDATE public.ingredient_reference_records
  SET verification_status = 'source-reported',
      ingredient_match_status = 'exact_name',
      review_status = 'reviewed',
      reviewed_by = reviewer_id,
      reviewed_at = now()
  WHERE id = reference_ids[15];

  failed_rename_request_id := gen_random_uuid();
  expected_error_caught := false;
  BEGIN
    PERFORM public.record_ingredient_name_change(
      failed_rename_request_id,
      ingredient_alpha_id,
      reviewer_id,
      'renamed',
      mismatched_rename,
      NULL,
      ARRAY[reference_ids[15]],
      'Test-only expected failure'
    );
    RAISE EXCEPTION 'Expected rename evidence validation to fail'
      USING ERRCODE = 'P0001';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    expected_error_caught := true;
  END;

  IF NOT expected_error_caught
     OR EXISTS (
       SELECT 1 FROM public.ingredient_name_history
       WHERE request_id = failed_rename_request_id
     )
     OR (SELECT inci_name FROM public.ingredients
         WHERE id = ingredient_alpha_id) IS DISTINCT FROM proposed_rename THEN
    RAISE EXCEPTION 'Failed rename was not rolled back atomically';
  END IF;

  -- 10. Retirement and supersession each preserve source-linked history.
  UPDATE public.ingredient_reference_records
  SET ingredient_id = ingredient_alpha_id,
      source_ingredient_name = proposed_rename,
      verification_status = 'source-reported',
      ingredient_match_status = 'exact_name',
      review_status = 'reviewed',
      reviewed_by = reviewer_id,
      reviewed_at = now()
  WHERE id = reference_ids[13];

  result_payload := public.record_ingredient_name_change(
    gen_random_uuid(),
    ingredient_alpha_id,
    reviewer_id,
    'retired',
    NULL,
    NULL,
    ARRAY[reference_ids[13]],
    'Test-only retirement'
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'retired'
     OR (SELECT identity_status FROM public.ingredients
         WHERE id = ingredient_alpha_id) IS DISTINCT FROM 'retired'
     OR NOT EXISTS (
       SELECT 1 FROM public.ingredient_name_history
       WHERE ingredient_id = ingredient_alpha_id
         AND change_type = 'retired'
     ) THEN
    RAISE EXCEPTION 'Retirement or retirement history failed: %', result_payload;
  END IF;

  UPDATE public.ingredient_reference_records
  SET ingredient_id = ingredient_beta_id,
      source_ingredient_name = beta_name,
      verification_status = 'source-reported',
      ingredient_match_status = 'exact_name',
      review_status = 'reviewed',
      reviewed_by = reviewer_id,
      reviewed_at = now()
  WHERE id = reference_ids[14];

  result_payload := public.record_ingredient_name_change(
    gen_random_uuid(),
    ingredient_gamma_id,
    reviewer_id,
    'superseded',
    NULL,
    ingredient_beta_id,
    ARRAY[reference_ids[14]],
    'Test-only supersession'
  );
  IF result_payload ->> 'status' IS DISTINCT FROM 'superseded'
     OR (SELECT identity_status FROM public.ingredients
         WHERE id = ingredient_gamma_id) IS DISTINCT FROM 'retired'
     OR NOT EXISTS (
       SELECT 1 FROM public.ingredient_name_history
       WHERE ingredient_id = ingredient_gamma_id
         AND change_type = 'superseded'
         AND replacement_ingredient_id = ingredient_beta_id
     ) THEN
    RAISE EXCEPTION 'Supersession or history failed: %', result_payload;
  END IF;

  -- 12. Compare full-row checksums and row counts, not only counts.
  SELECT count(*),
         coalesce(
           md5(string_agg(md5(to_jsonb(row_data)::text), '' ORDER BY row_data.id)),
           md5('')
         )
  INTO versions_after_count, versions_after_hash
  FROM public.product_versions AS row_data;

  SELECT count(*),
         coalesce(
           md5(string_agg(md5(to_jsonb(row_data)::text), '' ORDER BY row_data.id)),
           md5('')
         )
  INTO product_ingredients_after_count, product_ingredients_after_hash
  FROM public.product_ingredients AS row_data;

  IF versions_before_count <> versions_after_count
     OR versions_before_hash <> versions_after_hash
     OR product_ingredients_before_count <> product_ingredients_after_count
     OR product_ingredients_before_hash <> product_ingredients_after_hash THEN
    RAISE EXCEPTION
      'Identity workflow changed product_versions or product_ingredients';
  END IF;

  RAISE NOTICE
    'PASS: ingredient identity workflow assertions completed; all writes will roll back';
END;
$test$;

ROLLBACK;
