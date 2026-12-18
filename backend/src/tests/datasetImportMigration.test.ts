import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const migrationUrl = new URL(
  '../../../supabase/migrations/202612150005_dataset_import_jobs.sql',
  import.meta.url,
);
const migration = await readFile(migrationUrl, 'utf8');
const recoveryMigrationUrl = new URL(
  '../../../supabase/migrations/202612160001_recover_failed_dataset_import_jobs.sql',
  import.meta.url,
);
const recoveryMigration = await readFile(recoveryMigrationUrl, 'utf8');
const snapshotMigrationUrl = new URL(
  '../../../supabase/migrations/202612160002_verify_dataset_import_snapshots.sql',
  import.meta.url,
);
const snapshotMigration = await readFile(snapshotMigrationUrl, 'utf8');
const prototypeMigrationUrl = new URL(
  '../../../supabase/migrations/202612170001_restrict_dataset_imports_to_prototype.sql',
  import.meta.url,
);
const prototypeMigration = await readFile(prototypeMigrationUrl, 'utf8');
const srsBoundaryMigrationUrl = new URL(
  '../../../supabase/migrations/202612170002_enforce_prototype_srs_boundary.sql',
  import.meta.url,
);
const srsBoundaryMigration = await readFile(srsBoundaryMigrationUrl, 'utf8');
const safeRecoveryMigrationUrl = new URL(
  '../../../supabase/migrations/202612180001_prepare_safe_failed_job_recovery.sql',
  import.meta.url,
);
const safeRecoveryMigration = await readFile(safeRecoveryMigrationUrl, 'utf8');
const correctedRecoveryMigrationUrl = new URL(
  '../../../supabase/migrations/202612180002_prepare_safe_failed_job_recovery_corrected.sql',
  import.meta.url,
);
const correctedRecoveryMigration = await readFile(correctedRecoveryMigrationUrl, 'utf8');

test('prototype migration explicitly revokes every reconciliation execution grant', () => {
  assert.match(
    srsBoundaryMigration,
    /CREATE OR REPLACE FUNCTION public\.reconcile_ingredient_dataset_identifiers\(\)/,
  );
  assert.match(
    srsBoundaryMigration,
    /ALTER FUNCTION public\.reconcile_ingredient_dataset_identifiers\(\)\s+OWNER TO postgres;/,
  );
  assert.match(
    srsBoundaryMigration,
    /CREATE OR REPLACE FUNCTION public\.reconcile_ingredient_dataset_identifiers[\s\S]*FDA SRS identifier reconciliation is unavailable/,
  );
  assert.match(
    srsBoundaryMigration,
    /REVOKE ALL ON FUNCTION public\.reconcile_ingredient_dataset_identifiers\(\)\s+FROM PUBLIC, anon, authenticated, service_role;/,
  );
  assert.doesNotMatch(
    srsBoundaryMigration,
    /GRANT EXECUTE ON FUNCTION public\.reconcile_ingredient_dataset_identifiers/,
  );
  const reconciliationRevokes =
    /REVOKE ALL ON FUNCTION public\.reconcile_ingredient_dataset_identifiers\(\)\s+FROM ([^;]+);/i
      .exec(srsBoundaryMigration)?.[1];
  assert.ok(reconciliationRevokes);
  for (const role of ['PUBLIC', 'anon', 'authenticated', 'service_role']) {
    assert.match(reconciliationRevokes, new RegExp(`\\b${role}\\b`, 'i'));
  }
});

test('batch wrapper rejects all SRS persistence payload paths before delegation', () => {
  assert.match(
    srsBoundaryMigration,
    /CREATE OR REPLACE FUNCTION public\.persist_ingredient_dataset_import_batch\(\s*p_job_id uuid,\s*p_file_id uuid,\s*p_dataset_code text,\s*p_records jsonb,\s*p_failures jsonb,\s*p_checkpoint jsonb,\s*p_payload_sha256 text,\s*p_worker_id text,\s*p_batch_id uuid[\s\S]*?RETURNS jsonb/,
  );
  assert.match(
    srsBoundaryMigration,
    /p_dataset_code NOT IN \('fda_unii', 'pubchem_cir'\)[\s\S]*FDA SRS batch persistence is unavailable/,
  );
  assert.match(srsBoundaryMigration, /'source_uuid'[\s\S]*'validation_warnings'/);
  assert.match(srsBoundaryMigration, /'SRS_UUID_MISSING'/);
  assert.match(
    srsBoundaryMigration,
    /RAISE EXCEPTION 'FDA SRS batch payloads are unavailable in this prototype'[\s\S]*RETURN public\.persist_ingredient_dataset_import_batch_prototype_original/,
  );
  assert.match(
    srsBoundaryMigration,
    /REVOKE ALL ON FUNCTION public\.persist_ingredient_dataset_import_batch_prototype_original/,
  );
  assert.match(
    srsBoundaryMigration,
    /GRANT EXECUTE ON FUNCTION public\.persist_ingredient_dataset_import_batch[\s\S]*TO service_role/,
  );
  assert.match(
    srsBoundaryMigration,
    /REVOKE ALL ON FUNCTION public\.persist_ingredient_dataset_import_batch\([\s\S]*FROM PUBLIC, anon, authenticated, service_role;/,
  );
  assert.ok(
    srsBoundaryMigration.indexOf('FDA SRS batch persistence is unavailable')
      < srsBoundaryMigration.indexOf('RETURN public.persist_ingredient_dataset_import_batch_prototype_original'),
    'SRS dataset rejection must run before delegating to the existing persistence implementation.',
  );
});

test('SRS boundary migration preserves UNII and CIR batch functionality', () => {
  assert.match(
    srsBoundaryMigration,
    /p_dataset_code NOT IN \('fda_unii', 'pubchem_cir'\)/,
  );
  assert.match(
    srsBoundaryMigration,
    /RETURN public\.persist_ingredient_dataset_import_batch_prototype_original/,
  );
  assert.match(
    migration,
    /ELSIF p_dataset_code = 'fda_unii' THEN[\s\S]*ELSIF p_dataset_code = 'pubchem_cir' THEN/,
  );
  assert.match(
    srsBoundaryMigration,
    /ALTER FUNCTION public\.persist_ingredient_dataset_import_batch\([\s\S]*OWNER TO postgres;/,
  );
  assert.match(
    srsBoundaryMigration,
    /GRANT SELECT ON TABLE[\s\S]*ingredient_fda_srs_observations[\s\S]*TO service_role/,
  );
  assert.match(
    srsBoundaryMigration,
    /REVOKE ALL ON TABLE[\s\S]*ingredient_fda_srs_observations[\s\S]*FROM PUBLIC, anon, authenticated, service_role;/,
  );
  assert.doesNotMatch(
    srsBoundaryMigration,
    /DROP TABLE|TRUNCATE|DELETE FROM/i,
  );
  assert.match(srsBoundaryMigration, /^\s*BEGIN;\s*[\s\S]*COMMIT;\s*$/);
});

test('batch wrapper delegates all arguments and retains the original safety contract', () => {
  assert.match(
    srsBoundaryMigration,
    /RETURN public\.persist_ingredient_dataset_import_batch_prototype_original\(\s*p_job_id,\s*p_file_id,\s*p_dataset_code,\s*p_records,\s*p_failures,\s*p_checkpoint,\s*p_payload_sha256,\s*p_worker_id,\s*p_batch_id\s*\)/,
  );
  assert.match(migration, /p_payload_sha256 !~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(
    migration,
    /status = 'processing'\s+AND worker_id = p_worker_id\s+FOR UPDATE/,
  );
  assert.match(migration, /batch_row\.payload_sha256 IS DISTINCT FROM p_payload_sha256/);
  assert.match(migration, /SET checkpoint = p_checkpoint/);
  assert.match(migration, /source_file\.job_id IS DISTINCT FROM p_job_id/);
  assert.match(
    migration,
    /source_row\.value ->> 'source_file_id' = record_item ->> 'source_file_id'/,
  );
});

test('batch RPC rejects a reused batch key when the supplied payload hash differs', () => {
  assert.match(
    migration,
    /IF batch_row\.payload_sha256 IS DISTINCT FROM p_payload_sha256 THEN\s+RAISE EXCEPTION 'Batch identifier was reused with a different payload'/,
  );
});

test('CIR associations and parent provenance are constrained to the current job', () => {
  assert.match(migration, /source_file\.job_id IS DISTINCT FROM p_job_id/);
  assert.match(migration, /source_file\.job_id = p_job_id/);
  assert.match(migration, /source_row\.value ->> 'source_file_id' = record_item ->> 'source_file_id'/);
});

test('only explicitly completed snapshots are eligible for reconciliation', () => {
  const reconciliation = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.reconcile_ingredient_dataset_identifiers'),
    migration.indexOf('ALTER FUNCTION public.create_ingredient_dataset_import_job'),
  );
  assert.equal((reconciliation.match(/status = 'completed'/g) ?? []).length, 3);
  assert.doesNotMatch(reconciliation, /status IN \('completed', 'completed_with_errors'\)/);
});

test('SRS reconciliation accepts only fully accounted verified snapshots with allowed failures', () => {
  const reconciliationStart = snapshotMigration.indexOf(
    'CREATE OR REPLACE FUNCTION public.reconcile_ingredient_dataset_identifiers',
  );
  const reconciliationEnd = snapshotMigration.indexOf(
    'ALTER FUNCTION public.mark_ingredient_dataset_import_file_verified',
  );
  const reconciliation = snapshotMigration.slice(reconciliationStart, reconciliationEnd);

  assert.match(reconciliation, /job\.status IN \('completed', 'completed_with_errors'\)/);
  assert.match(reconciliation, /job\.processed_records = job\.total_records/);
  assert.match(
    reconciliation,
    /job\.imported_records \+ job\.duplicate_records \+ job\.failed_records\s+=\s+job\.processed_records/,
  );
  assert.match(reconciliation, /job\.checkpoint ->> 'file_index' = '0'/);
  assert.match(reconciliation, /source_file\.record_count = job\.total_records/);
  assert.match(reconciliation, /source_file\.content_sha256_verified_at IS NOT NULL/);
  assert.match(reconciliation, /failure\.error_code <> 'SRS_UUID_MISSING'/);
  assert.match(reconciliation, /failure\.source_row_number > job\.total_records/);
  assert.match(reconciliation, /observation_file\.source_row_number > job\.total_records/);
  assert.match(reconciliation, /observation_file\.source_row_number = failure\.source_row_number/);
  assert.match(reconciliation, /dataset_code = 'fda_unii' AND status = 'completed'/);
  assert.match(reconciliation, /dataset_code = 'pubchem_cir' AND status = 'completed'/);
});

test('source snapshot verification is worker-fenced and will not certify an existing partial prefix', () => {
  const start = snapshotMigration.indexOf(
    'CREATE FUNCTION public.mark_ingredient_dataset_import_file_verified',
  );
  const end = snapshotMigration.indexOf('CREATE OR REPLACE FUNCTION public.reconcile_ingredient_dataset_identifiers');
  const body = snapshotMigration.slice(start, end);

  assert.match(body, /status = 'processing'\s+AND worker_id = p_worker_id\s+FOR UPDATE/);
  assert.match(body, /file_row\.sha256 IS DISTINCT FROM p_sha256/);
  assert.match(body, /file_row\.content_sha256_verified_at IS NOT NULL/);
  assert.match(body, /saved_file_index = p_file_index AND saved_record_number > 0/);
  assert.match(
    snapshotMigration,
    /ALTER FUNCTION public\.mark_ingredient_dataset_import_file_verified\(uuid, uuid, integer, text, text\)\s+OWNER TO postgres;/,
  );
  assert.match(
    snapshotMigration,
    /GRANT EXECUTE ON FUNCTION public\.mark_ingredient_dataset_import_file_verified\(uuid, uuid, integer, text, text\)\s+TO service_role;/,
  );
});

test('SECURITY DEFINER RPC ownership and execution grants are explicit', () => {
  const routines = [
    'create_ingredient_dataset_import_job',
    'claim_ingredient_dataset_import_job',
    'set_ingredient_dataset_import_job_status',
    'persist_ingredient_dataset_import_batch',
    'finish_ingredient_dataset_import_job',
    'reconcile_ingredient_dataset_identifiers',
  ];
  for (const routine of routines) {
    assert.match(migration, new RegExp(`ALTER FUNCTION public\\.${routine}\\([\\s\\S]*?OWNER TO postgres;`));
    assert.match(migration, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${routine}\\([\\s\\S]*?TO service_role;`));
  }
});

test('prototype migration restricts create, claim, controls, and recovery away from FDA SRS', () => {
  assert.match(
    prototypeMigration,
    /p_dataset_code IS NULL OR p_dataset_code NOT IN \('fda_unii', 'pubchem_cir'\)/,
  );
  assert.match(
    prototypeMigration,
    /WHERE dataset_code IN \('fda_unii', 'pubchem_cir'\)[\s\S]*FOR UPDATE SKIP LOCKED/,
  );
  assert.match(
    prototypeMigration,
    /IF job_row\.dataset_code = 'fda_srs' THEN[\s\S]*FDA SRS job controls/,
  );
  assert.match(
    prototypeMigration,
    /CREATE OR REPLACE FUNCTION public\.recover_failed_dataset_import_job[\s\S]*FDA SRS recovery is unavailable/,
  );
  assert.match(
    prototypeMigration,
    /ALTER FUNCTION public\.claim_ingredient_dataset_import_job\(text\)\s+OWNER TO postgres;/,
  );
  assert.match(
    prototypeMigration,
    /GRANT EXECUTE ON FUNCTION public\.claim_ingredient_dataset_import_job\(text\)\s+TO service_role;/,
  );
});

test('failed SRS recovery locks and authorizes one job and verifies its pinned checksum', () => {
  const start = recoveryMigration.indexOf(
    'CREATE FUNCTION public.recover_failed_dataset_import_job',
  );
  const end = recoveryMigration.indexOf('COMMENT ON FUNCTION', start);
  const body = recoveryMigration.slice(start, end);
  assert.match(body, /WHERE id = p_job_id\s+FOR UPDATE/);
  assert.match(body, /job_row\.created_by IS DISTINCT FROM p_actor_id/);
  assert.match(body, /job_row\.dataset_code <> 'fda_srs'/);
  assert.match(body, /file_row\.sha256 IS DISTINCT FROM p_expected_sha256/);
  assert.match(body, /IF job_row\.status = 'queued' THEN\s+RETURN job_row;/);
});

test('failed SRS recovery preserves checkpoint, counters, batches, observations, and failures', () => {
  const start = recoveryMigration.indexOf(
    'CREATE FUNCTION public.recover_failed_dataset_import_job',
  );
  const end = recoveryMigration.indexOf('COMMENT ON FUNCTION', start);
  const body = recoveryMigration.slice(start, end);
  assert.match(body, /SET status = 'queued'[\s\S]*worker_id = NULL[\s\S]*lease_expires_at = NULL[\s\S]*completed_at = NULL/);
  assert.doesNotMatch(
    body,
    /checkpoint\s*=|processed_records\s*=|imported_records\s*=|failed_records\s*=|ingredient_dataset_import_batches|ingredient_dataset_import_failures|ingredient_fda_srs_observations/,
  );
});

test('recovery and worker claim retain row locking and worker fencing', () => {
  const claimStart = migration.indexOf(
    'CREATE OR REPLACE FUNCTION public.claim_ingredient_dataset_import_job',
  );
  const persistStart = migration.indexOf(
    'CREATE OR REPLACE FUNCTION public.persist_ingredient_dataset_import_batch',
  );
  const claimBody = migration.slice(claimStart, persistStart);
  const persistBody = migration.slice(
    persistStart,
    migration.indexOf('CREATE OR REPLACE FUNCTION public.finish_ingredient_dataset_import_job'),
  );
  assert.match(claimBody, /FOR UPDATE SKIP LOCKED/);
  assert.match(claimBody, /WHERE status = 'queued'[\s\S]*OR \(status = 'processing' AND lease_expires_at < now\(\)\)/);
  assert.match(persistBody, /status = 'processing'[\s\S]*worker_id = p_worker_id[\s\S]*FOR UPDATE/);
});

test('corrected recovery migration validates UUIDs, source uniqueness, ledger hashes, and checkpoints', () => {
  assert.match(correctedRecoveryMigration, /source_item ->> 'file_id' !~/);
  assert.match(correctedRecoveryMigration, /count\(DISTINCT source_item ->> 'file_id'\)/);
  assert.match(
    correctedRecoveryMigration,
    /FROM jsonb_array_elements\(p_verified_sources\) AS source_values\(source_item\)/,
  );
  assert.match(
    correctedRecoveryMigration,
    /FROM jsonb_array_elements\(p_verified_sources\) AS source_values\(source_value\)/,
  );
  assert.match(correctedRecoveryMigration, /batch\.payload_sha256 !~/);
  assert.match(correctedRecoveryMigration, /batch\.payload_sha256 IS NULL/);
  assert.match(correctedRecoveryMigration, /char_length\(batch\.payload_sha256\) <> 64/);
  assert.match(correctedRecoveryMigration, /count\(DISTINCT source_item ->> 'manifest_sha256'\)/);
  assert.match(correctedRecoveryMigration, /Every source file must be independently verified for recovery/);
  assert.match(correctedRecoveryMigration, /source_item ->> 'manifest_sha256' !~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(correctedRecoveryMigration, /p_verified_sources IS NULL/);
  assert.match(correctedRecoveryMigration, /jsonb_typeof\(p_verified_sources\) IS DISTINCT FROM 'array'/);
  assert.match(correctedRecoveryMigration, /IF jsonb_array_length\(p_verified_sources\) < 1 THEN/);
  assert.match(
    correctedRecoveryMigration,
    /NOT \(record_number_text ~ '\^\[0-9\]\+\$'\)/,
  );
  assert.match(correctedRecoveryMigration, /COALESCE\(job_row\.checkpoint ->> 'file_index', ''\)/);
  assert.match(correctedRecoveryMigration, /COALESCE\(job_row\.checkpoint ->> 'record_number', ''\)/);
  assert.match(correctedRecoveryMigration, /char_length\(record_number_text\) > 19/);
  assert.match(correctedRecoveryMigration, /9223372036854775807/);
  assert.match(correctedRecoveryMigration, /job_row\.total_records IS NULL OR job_row\.total_records < 0/);
  assert.match(correctedRecoveryMigration, /file_index_text <> '0'/);
  assert.match(correctedRecoveryMigration, /file_index_text <> '1'/);
  assert.doesNotMatch(correctedRecoveryMigration, /ALTER FUNCTION public\.recover_failed_dataset_import_job/);
  assert.match(correctedRecoveryMigration, /job_row\.status <> 'failed'/);
  assert.match(correctedRecoveryMigration, /job_row\.dataset_code NOT IN \('fda_unii', 'pubchem_cir'\)/);
  assert.doesNotMatch(correctedRecoveryMigration, /fda_srs|TRUNCATE|DROP TABLE|DELETE FROM/i);
  assert.match(correctedRecoveryMigration, /REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC, anon, authenticated;/);
  assert.match(correctedRecoveryMigration, /GRANT EXECUTE ON FUNCTION[\s\S]*TO service_role;/);
});

test('safe UNII and CIR recovery migration preserves ownership and blocks unsupported datasets', () => {
  assert.match(
    safeRecoveryMigration,
    /CREATE OR REPLACE FUNCTION public\.recover_failed_ingredient_dataset_import_job/,
  );
  assert.match(
    safeRecoveryMigration,
    /job_row\.dataset_code NOT IN \('fda_unii', 'pubchem_cir'\)/,
  );
  assert.match(safeRecoveryMigration, /FDA UNII recovery requires exactly one verified source file/);
  assert.match(safeRecoveryMigration, /CIR recovery requires exactly fourteen verified page files/);
  assert.match(safeRecoveryMigration, /Every source file must be independently verified for recovery/);
  assert.match(safeRecoveryMigration, /The import batch ledger is inconsistent/);
  assert.match(safeRecoveryMigration, /CIR manifest checksum does not match the failed job/);
  assert.match(safeRecoveryMigration, /SET status = 'queued'/);
  assert.doesNotMatch(safeRecoveryMigration, /fda_srs|reconcile_ingredient_dataset_identifiers|DROP TABLE|TRUNCATE|DELETE FROM/i);
  assert.match(
    safeRecoveryMigration,
    /REVOKE ALL ON FUNCTION public\.recover_failed_ingredient_dataset_import_job\(uuid, uuid, jsonb\)[\s\S]*FROM PUBLIC, anon, authenticated;/,
  );
  assert.match(
    safeRecoveryMigration,
    /GRANT EXECUTE ON FUNCTION public\.recover_failed_ingredient_dataset_import_job\(uuid, uuid, jsonb\)[\s\S]*TO service_role;/,
  );
});

test('recovery RPC is restricted to the service role', () => {
  assert.match(
    recoveryMigration,
    /ALTER FUNCTION public\.recover_failed_dataset_import_job\(uuid, uuid, text\)\s+OWNER TO postgres;/,
  );
  assert.match(
    recoveryMigration,
    /REVOKE ALL ON FUNCTION public\.recover_failed_dataset_import_job\(uuid, uuid, text\)\s+FROM PUBLIC, anon, authenticated, service_role;/,
  );
  assert.match(
    recoveryMigration,
    /GRANT EXECUTE ON FUNCTION public\.recover_failed_dataset_import_job\(uuid, uuid, text\)\s+TO service_role;/,
  );
});
