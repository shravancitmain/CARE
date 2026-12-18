-- CARE Phase 4 database approval review.
-- Read-only. Run in the Supabase SQL Editor or an authorized PostgreSQL session.
-- Do not execute the migration file until every result is reviewed and explicitly approved.

-- Migration history
SELECT *
FROM supabase_migrations.schema_migrations
ORDER BY version;

-- Dataset table definitions and columns
SELECT
  c.table_name,
  c.ordinal_position,
  c.column_name,
  c.data_type,
  c.is_nullable,
  c.column_default
FROM information_schema.columns AS c
WHERE c.table_schema = 'public'
  AND c.table_name IN (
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
ORDER BY c.table_name, c.ordinal_position;

-- Constraints
SELECT
  tc.table_name,
  tc.constraint_name,
  tc.constraint_type,
  pg_get_constraintdef(pc.oid, true) AS constraint_definition
FROM information_schema.table_constraints AS tc
JOIN pg_constraint AS pc
  ON pc.conname = tc.constraint_name
 AND pc.connamespace = 'public'::regnamespace
WHERE tc.table_schema = 'public'
  AND tc.table_name IN (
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
ORDER BY tc.table_name, tc.constraint_name;

-- Indexes
SELECT
  schemaname,
  tablename,
  indexname,
  indexdef
FROM pg_indexes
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
ORDER BY tablename, indexname;

-- RLS policies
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

-- Table privileges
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

-- Import RPC signatures and privileges
SELECT
  p.proname,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  pg_get_function_result(p.oid) AS result_type,
  pg_get_userbyid(p.proowner) AS owner,
  p.prosecdef AS security_definer,
  p.proacl AS acl
FROM pg_proc AS p
JOIN pg_namespace AS n
  ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'create_ingredient_dataset_import_job',
    'claim_ingredient_dataset_import_job',
    'set_ingredient_dataset_import_job_status',
    'persist_ingredient_dataset_import_batch',
    'finish_ingredient_dataset_import_job',
    'mark_ingredient_dataset_import_file_verified',
    'recover_failed_dataset_import_job',
    'recover_failed_ingredient_dataset_import_job',
    'reconcile_ingredient_dataset_identifiers'
  )
ORDER BY p.proname, pg_get_function_identity_arguments(p.oid);

-- Existing import state
SELECT
  id,
  dataset_code,
  dataset_version,
  status,
  total_records,
  processed_records,
  imported_records,
  duplicate_records,
  conflict_records,
  failed_records,
  retry_count,
  checkpoint,
  created_at,
  completed_at
FROM public.ingredient_dataset_import_jobs
ORDER BY created_at DESC;

-- Actual relation storage and index storage
SELECT
  c.oid,
  c.relname AS relation_name,
  pg_size_pretty(pg_relation_size(c.oid)) AS table_storage,
  pg_size_pretty(pg_indexes_size(c.oid)) AS index_storage,
  pg_size_pretty(pg_total_relation_size(c.oid)) AS total_relation_storage
FROM pg_class AS c
JOIN pg_namespace AS n
  ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p')
  AND c.relname IN (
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
ORDER BY pg_total_relation_size(c.oid) DESC;

-- Current database size
SELECT
  current_database() AS database_name,
  pg_size_pretty(pg_database_size(current_database())) AS database_storage_bytes;
