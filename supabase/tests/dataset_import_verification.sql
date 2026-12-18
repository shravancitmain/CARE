-- Independent persisted-record verification queries.
-- Run only after a dataset import job has completed and has been verified by the worker.

-- FDA UNII observations
SELECT
  count(*) AS total_observations,
  count(DISTINCT unii) AS unique_uniis,
  count(*) - count(DISTINCT unii) AS duplicate_identifier_rows
FROM public.ingredient_fda_unii_name_observations;

SELECT
  unii,
  count(*) AS observation_count
FROM public.ingredient_fda_unii_name_observations
WHERE unii IS NULL
   OR unii !~ '^[A-Z0-9]{10}$'
GROUP BY unii
ORDER BY unii;

-- CIR Cosmetics annotations
SELECT
  count(*) FILTER (WHERE cosmetics_section IS NOT NULL) AS total_cosmetics_annotations,
  count(DISTINCT anid) FILTER (WHERE cosmetics_section IS NOT NULL) AS unique_cosmetics_anids,
  count(*) FILTER (WHERE cosmetics_section IS NOT NULL)
    - count(DISTINCT anid) FILTER (WHERE cosmetics_section IS NOT NULL) AS duplicate_cosmetics_identifier_rows,
  count(*) FILTER (
    WHERE cosmetics_section IS NOT NULL
      AND cosmetics_section ->> 'SourceName' IS DISTINCT FROM 'Cosmetic Ingredient Review (CIR)'
  ) AS unexpected_cosmetics_source_rows
FROM public.ingredient_pubchem_cir_annotations;

-- CIR Uses annotations
SELECT
  count(*) FILTER (WHERE uses_section IS NOT NULL) AS total_uses_annotations,
  count(DISTINCT anid) FILTER (WHERE uses_section IS NOT NULL) AS unique_uses_anids,
  count(*) FILTER (WHERE uses_section IS NOT NULL)
    - count(DISTINCT anid) FILTER (WHERE uses_section IS NOT NULL) AS duplicate_uses_identifier_rows,
  count(*) FILTER (
    WHERE uses_section IS NOT NULL
      AND uses_section ->> 'SourceName' IS DISTINCT FROM 'Cosmetic Ingredient Review (CIR)'
  ) AS unexpected_uses_source_rows
FROM public.ingredient_pubchem_cir_annotations;

-- Import failures and completed job status
SELECT
  job.dataset_code,
  job.status,
  job.total_records,
  job.processed_records,
  job.imported_records,
  job.duplicate_records,
  job.failed_records,
  job.completed_at,
  count(failure.id) AS persisted_failure_rows
FROM public.ingredient_dataset_import_jobs AS job
LEFT JOIN public.ingredient_dataset_import_failures AS failure
  ON failure.job_id = job.id
GROUP BY
  job.id, job.dataset_code, job.status, job.total_records, job.processed_records,
  job.imported_records, job.duplicate_records, job.failed_records, job.completed_at
ORDER BY job.created_at DESC;

-- Database storage consumed by import data and all relation indexes
SELECT
  relname AS relation_name,
  pg_size_pretty(pg_total_relation_size(relid)) AS total_storage
FROM pg_catalog.pg_statio_user_tables
WHERE relname IN (
  'ingredient_dataset_import_jobs',
  'ingredient_dataset_import_files',
  'ingredient_dataset_import_batches',
  'ingredient_dataset_import_failures',
  'ingredient_fda_unii_name_observations',
  'ingredient_fda_unii_name_observation_files',
  'ingredient_pubchem_cir_annotations',
  'ingredient_pubchem_cir_annotation_identifiers',
  'ingredient_pubchem_cir_annotation_files'
)
ORDER BY pg_total_relation_size(relid) DESC;

SELECT pg_size_pretty(pg_database_size(current_database())) AS database_storage;

-- Existing constraints, indexes, RLS policies and grants
SELECT
  table_name,
  constraint_name,
  constraint_type
FROM information_schema.table_constraints
WHERE table_schema = 'public'
  AND table_name LIKE 'ingredient_%dataset_import%'
   OR (table_schema = 'public'
       AND table_name IN (
         'ingredient_fda_unii_name_observations',
         'ingredient_fda_unii_name_observation_files',
         'ingredient_pubchem_cir_annotations',
         'ingredient_pubchem_cir_annotation_identifiers',
         'ingredient_pubchem_cir_annotation_files'
       ))
ORDER BY table_name, constraint_name;

SELECT
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND (
    tablename LIKE 'ingredient_%dataset_import%'
    OR tablename IN (
      'ingredient_fda_unii_name_observations',
      'ingredient_fda_unii_name_observation_files',
      'ingredient_pubchem_cir_annotations',
      'ingredient_pubchem_cir_annotation_identifiers',
      'ingredient_pubchem_cir_annotation_files'
    )
  )
ORDER BY tablename, indexname;

SELECT
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'ingredient_dataset_import_jobs',
    'ingredient_dataset_import_files',
    'ingredient_dataset_import_batches',
    'ingredient_dataset_import_failures',
    'ingredient_fda_unii_name_observations',
    'ingredient_fda_unii_name_observation_files',
    'ingredient_pubchem_cir_annotations',
    'ingredient_pubchem_cir_annotation_identifiers',
    'ingredient_pubchem_cir_annotation_files'
  )
ORDER BY tablename, policyname;

SELECT
  grantee,
  table_name,
  privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'ingredient_dataset_import_jobs',
    'ingredient_dataset_import_files',
    'ingredient_dataset_import_batches',
    'ingredient_dataset_import_failures',
    'ingredient_fda_unii_name_observations',
    'ingredient_fda_unii_name_observation_files',
    'ingredient_pubchem_cir_annotations',
    'ingredient_pubchem_cir_annotation_identifiers',
    'ingredient_pubchem_cir_annotation_files'
  )
ORDER BY table_name, grantee, privilege_type;
