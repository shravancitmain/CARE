import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import test from 'node:test';
import {
  DatasetImportRecoveryError,
  persistDatasetImportBatch,
  processJsonFile,
  resumeRowFromCheckpoint,
  verifyDatasetImportSourceChecksum,
  type DatasetImportFile,
  type DatasetImportJob,
} from '../services/datasetImportService.js';

test('resume checkpoint selects only rows strictly after the saved file position', () => {
  const checkpoint = { file_index: 0, record_number: 43810 };
  assert.equal(resumeRowFromCheckpoint(checkpoint, 0), 43810);
  assert.equal(resumeRowFromCheckpoint(checkpoint, 1), 0);
});

test('source checksum verification accepts the pinned file and rejects changed or unpinned files', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-srs-recovery-checksum-'));
  const relativePath = 'other-substance-0001-of-0001.json';
  const contents = '{"meta":{},"results":[]}';
  const expectedSha256 = createHash('sha256').update(contents).digest('hex');
  try {
    await writeFile(path.join(directory, relativePath), contents);
    assert.equal(
      await verifyDatasetImportSourceChecksum(
        directory,
        relativePath,
        Buffer.byteLength(contents),
        expectedSha256,
      ),
      expectedSha256,
    );
    await assert.rejects(
      verifyDatasetImportSourceChecksum(
        directory,
        relativePath,
        Buffer.byteLength(contents),
        '0'.repeat(64),
      ),
      (error: unknown) =>
        error instanceof DatasetImportRecoveryError &&
        error.code === 'DATASET_SOURCE_CHECKSUM_MISMATCH',
    );
    await assert.rejects(
      verifyDatasetImportSourceChecksum(
        directory,
        relativePath,
        Buffer.byteLength(contents),
        null,
      ),
      (error: unknown) =>
        error instanceof DatasetImportRecoveryError &&
        error.code === 'DATASET_SOURCE_CHECKSUM_MISSING',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('worker resumes after checkpoint without persisting committed source rows again', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-srs-resume-'));
  const fileName = 'other-substance-0001-of-0001.json';
  const content = JSON.stringify({
    meta: { last_updated: '2026-12-01', results: { total: 3 } },
    results: [
      { uuid: '10000000-0000-4000-8000-000000000001' },
      { uuid: '10000000-0000-4000-8000-000000000002' },
      { uuid: '10000000-0000-4000-8000-000000000003' },
    ],
  });
  const sourceHash = createHash('sha256').update(content).digest('hex');
  const file: DatasetImportFile = {
    id: 'f107f5af-e322-4e2d-97b8-2b186e56ba9c',
    job_id: 'c48054e6-3017-4e16-9c44-030132083202',
    file_name: fileName,
    relative_path: fileName,
    byte_length: Buffer.byteLength(content),
    source_url: 'https://open.fda.gov/apis/other/substance/',
    sha256: sourceHash,
  };
  const checkpoint = { file_index: 0, record_number: 2 };
  const job: DatasetImportJob = {
    id: file.job_id,
    dataset_code: 'fda_srs',
    dataset_version: null,
    worker_id: 'recovery-worker-test',
    status: 'processing',
    checkpoint,
    failed_records: 309,
  };
  const batchCalls: Array<{ args: Record<string, unknown> }> = [];
  const adminClient = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'mark_ingredient_dataset_import_file_verified') {
        return { data: false, error: null };
      }
      assert.equal(name, 'persist_ingredient_dataset_import_batch');
      batchCalls.push({ args });
      return { data: {}, error: null };
    },
    from: (table: string) => {
      let selected = '';
      const query = {
        select(columns: string) {
          selected = columns;
          return this;
        },
        update() {
          return this;
        },
        eq() {
          return this;
        },
        is() {
          return this;
        },
        maybeSingle: async () => ({
          data:
            table === 'ingredient_dataset_import_files' && selected === 'sha256'
              ? { sha256: sourceHash }
              : { status: 'processing' },
          error: null,
        }),
        then(resolve: (value: { data: null; error: null }) => unknown) {
          return Promise.resolve({ data: null, error: null }).then(resolve);
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;

  try {
    await writeFile(path.join(directory, fileName), content);
    await processJsonFile(adminClient, directory, job, file, 0);

    assert.equal(batchCalls.length, 1);
    const records = batchCalls[0].args.p_records as Array<Record<string, unknown>>;
    const failures = batchCalls[0].args.p_failures as unknown[];
    const nextCheckpoint = batchCalls[0].args.p_checkpoint as Record<string, unknown>;
    assert.deepEqual(records.map((record) => record.source_row_number), [3]);
    assert.deepEqual(failures, []);
    assert.equal(nextCheckpoint.record_number, 3);
    assert.deepEqual(job.checkpoint, checkpoint);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('worker persists only the bytes from its checksum-verified snapshot', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-srs-snapshot-'));
  const fileName = 'other-substance-0001-of-0001.json';
  const originalContent = JSON.stringify({
    meta: { last_updated: '2026-12-01', results: { total: 1 } },
    results: [{ uuid: '10000000-0000-4000-8000-000000000001' }],
  });
  const changedContent = originalContent.replace(
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000009',
  );
  const sourceHash = createHash('sha256').update(originalContent).digest('hex');
  const file: DatasetImportFile = {
    id: '89c1d852-3008-4ed1-8c63-99d1ae3db37b',
    job_id: '0ebbb6b7-736d-4c0a-a003-6a9f76ce4768',
    file_name: fileName,
    relative_path: fileName,
    byte_length: Buffer.byteLength(originalContent),
    source_url: 'https://open.fda.gov/apis/other/substance/',
    sha256: sourceHash,
  };
  const job: DatasetImportJob = {
    id: file.job_id,
    dataset_code: 'fda_srs',
    dataset_version: null,
    worker_id: 'snapshot-worker-test',
    status: 'processing',
    checkpoint: {},
    failed_records: 0,
  };
  const persistedRecords: Array<Record<string, unknown>> = [];
  const adminClient = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'mark_ingredient_dataset_import_file_verified') {
        await writeFile(path.join(directory, fileName), changedContent);
        return { data: true, error: null };
      }
      assert.equal(name, 'persist_ingredient_dataset_import_batch');
      persistedRecords.push(...(args.p_records as Array<Record<string, unknown>>));
      return { data: {}, error: null };
    },
    from: (table: string) => {
      let selected = '';
      const query = {
        select(columns: string) {
          selected = columns;
          return this;
        },
        update() {
          return this;
        },
        eq() {
          return this;
        },
        is() {
          return this;
        },
        maybeSingle: async () => ({
          data:
            table === 'ingredient_dataset_import_files' && selected === 'sha256'
              ? { sha256: sourceHash }
              : { status: 'processing' },
          error: null,
        }),
        then(resolve: (value: { data: null; error: null }) => unknown) {
          return Promise.resolve({ data: null, error: null }).then(resolve);
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;

  try {
    await writeFile(path.join(directory, fileName), originalContent);
    await processJsonFile(adminClient, directory, job, file, 0);

    assert.equal(persistedRecords.length, 1);
    assert.equal(persistedRecords[0].source_uuid, '10000000-0000-4000-8000-000000000001');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('SQLSTATE 57014 is not automatically retried as a generic server error', async () => {
  let calls = 0;
  const adminClient = {
    rpc: async () => {
      calls += 1;
      return {
        data: null,
        error: Object.assign(new Error('query canceled'), {
          code: '57014',
          status: 500,
        }),
      };
    },
  } as unknown as SupabaseClient;

  await assert.rejects(
    persistDatasetImportBatch(
      adminClient,
      'c48054e6-3017-4e16-9c44-030132083202',
      'f107f5af-e322-4e2d-97b8-2b186e56ba9c',
      'fda_srs',
      [{ source_uuid: '10000000-0000-4000-8000-000000000001' }],
      [],
      { file_index: 0, record_number: 1 },
      'recovery-worker-test',
    ),
    (error: unknown) =>
      error instanceof Error && error.name === 'DatasetImportOperationError',
  );
  assert.equal(calls, 1);
});
