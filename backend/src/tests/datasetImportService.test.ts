import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  assertFullOpenFdaSnapshot,
  createDatasetImportJob,
  datasetImportBatchPayloadHash,
  getCirFileHeading,
  listDatasetImportOptions,
  parseCirSourceFile,
  persistDatasetImportBatch,
  readOpenFdaDatasetMetadata,
  resolveCirSourceProvenance,
} from '../services/datasetImportService.js';
import { CIR_SOURCE_NAME, mergeCirAnnotationFiles } from '../services/datasetImportParser.js';

test('dataset catalog only exposes expected files and supports the supplied nested export layout', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-catalog-'));
  try {
    const fileName = 'other-unii-0001-of-0001.json';
    await mkdir(path.join(directory, fileName));
    await writeFile(path.join(directory, fileName, fileName), '{"meta":{},"results":[]}');
    await writeFile(path.join(directory, 'unexpected.json'), '{}');

    const datasets = await listDatasetImportOptions(directory);
    assert.equal(datasets.find((dataset) => dataset.code === 'fda_srs'), undefined);
    const unii = datasets.find((dataset) => dataset.code === 'fda_unii');
    assert.equal(unii?.ready, true);
    assert.equal(unii?.files[0].relativePath, path.join(fileName, fileName));
    assert.equal(datasets.length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('dataset catalog rejects duplicate FDA UNII source locations', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-duplicate-unii-catalog-'));
  const fileName = 'other-unii-0001-of-0001.json';
  try {
    await writeFile(path.join(directory, fileName), '{"meta":{},"results":[]}');
    await mkdir(path.join(directory, 'fda-unii'));
    await writeFile(
      path.join(directory, 'fda-unii', fileName),
      '{"meta":{},"results":[]}',
    );

    const datasets = await listDatasetImportOptions(directory);
    const unii = datasets.find((dataset) => dataset.code === 'fda_unii');

    assert.equal(unii?.ready, false);
    assert.match(unii?.note ?? '', /Multiple copies/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('dataset catalog rejects FDA UNII source paths that escape through a directory symlink', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-unii-path-escape-'));
  const outsideDirectory = await mkdtemp(path.join(tmpdir(), 'care-unii-outside-'));
  try {
    await writeFile(
      path.join(outsideDirectory, 'other-unii-0001-of-0001.json'),
      '{"meta":{},"results":[]}',
    );
    await symlink(outsideDirectory, path.join(directory, 'fda-unii'), 'junction');

    const datasets = await listDatasetImportOptions(directory);
    const unii = datasets.find((dataset) => dataset.code === 'fda_unii');

    assert.equal(unii?.ready, false);
    assert.match(unii?.note ?? '', /outside the configured import directory/);
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(outsideDirectory, { recursive: true, force: true });
  }
});

test('dataset catalog reports a missing FDA UNII source with the supported locations', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-missing-unii-catalog-'));
  try {
    const datasets = await listDatasetImportOptions(directory);
    const unii = datasets.find((dataset) => dataset.code === 'fda_unii');

    assert.equal(unii?.ready, false);
    assert.match(unii?.note ?? '', /at the import root or under fda-unii/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('dataset catalog accepts gzip-compressed source files without exposing unrelated files', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-gzip-catalog-'));
  try {
    const fileName = 'other-unii-0001-of-0001.json.gz';
    await writeFile(
      path.join(directory, fileName),
      gzipSync('{"meta":{},"results":[{"unii":"ABC1234567","substance_name":"Example"}]}'),
    );

    const datasets = await listDatasetImportOptions(directory);
    const unii = datasets.find((dataset) => dataset.code === 'fda_unii');
    assert.equal(unii?.ready, true);
    assert.equal(unii?.files[0].fileName, fileName);
    assert.equal(unii?.files[0].relativePath, fileName);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('CIR catalog requires the complete Cosmetics and Uses snapshot pair', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-cir-snapshot-'));
  const cosmeticsFile =
    'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Cosmetics-Compound.json';
  const usesFile = 'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Uses-Compound.json';
  try {
    await writeFile(path.join(directory, cosmeticsFile), '{"Annotations":{"Annotation":[]}}');
    let datasets = await listDatasetImportOptions(directory);
    assert.equal(datasets.find((dataset) => dataset.code === 'pubchem_cir')?.ready, false);

    await writeFile(path.join(directory, usesFile), '{"Annotations":{"Annotation":[]}}');
    datasets = await listDatasetImportOptions(directory);
    const cir = datasets.find((dataset) => dataset.code === 'pubchem_cir');
    assert.equal(cir?.ready, true);
    assert.equal(cir?.format, 'legacy');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('CIR catalog advertises the exact paired gzip filenames accepted by its parser', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-cir-gzip-snapshot-'));
  const cosmeticsFile =
    'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Cosmetics-Compound.json.gz';
  const usesFile =
    'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Uses-Compound.json.gz';
  try {
    await writeFile(path.join(directory, cosmeticsFile), gzipSync('{"Annotations":{"Annotation":[]}}'));
    await writeFile(path.join(directory, usesFile), gzipSync('{"Annotations":{"Annotation":[]}}'));
    const datasets = await listDatasetImportOptions(directory);
    const cir = datasets.find((dataset) => dataset.code === 'pubchem_cir');

    assert.equal(cir?.ready, true);
    assert.deepEqual(cir?.files.map((file) => file.fileName).sort(), [cosmeticsFile, usesFile].sort());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  assert.equal(getCirFileHeading(cosmeticsFile), 'Cosmetics');
  assert.equal(getCirFileHeading(usesFile), 'Uses');
  assert.equal(getCirFileHeading('unexpected.json.gz'), null);
});

test('CIR parser accepts gzip only for exact paired source files and preserves JSON content', () => {
  const cosmeticsFile =
    'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Cosmetics-Compound.json.gz';
  const usesFile =
    'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Uses-Compound.json.gz';
  const cosmetics = { Annotations: { Annotation: [{ ANID: 77, Name: 'Cosmetic' }] } };
  const uses = { Annotations: { Annotation: [{ ANID: 77, Name: 'Use' }] } };

  assert.deepEqual(parseCirSourceFile(cosmeticsFile, gzipSync(JSON.stringify(cosmetics))), cosmetics);
  assert.deepEqual(parseCirSourceFile(usesFile, gzipSync(JSON.stringify(uses))), uses);
  assert.throws(
    () => parseCirSourceFile('unexpected.json.gz', gzipSync('{}')),
    /unexpected source file/,
  );
  assert.throws(
    () => parseCirSourceFile(cosmeticsFile, Buffer.from('not gzip data')),
  );
  assert.throws(
    () =>
      parseCirSourceFile(
        cosmeticsFile,
        gzipSync(Buffer.alloc(16 * 1024 * 1024 + 1, 0x20)),
      ),
  );
});

test('openFDA snapshot metadata is read from plain and gzip exports', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-openfda-metadata-'));
  const content =
    '{"meta":{"last_updated":"2026-12-01","results":{"total":2}},"results":[{},{}]}';
  const jsonPath = path.join(directory, 'export.json');
  const gzipPath = path.join(directory, 'export.json.gz');
  try {
    await writeFile(jsonPath, content);
    await writeFile(gzipPath, gzipSync(content));
    assert.deepEqual(await readOpenFdaDatasetMetadata(jsonPath), {
      version: '2026-12-01',
      totalRecords: 2,
    });
    assert.deepEqual(await readOpenFdaDatasetMetadata(gzipPath), {
      version: '2026-12-01',
      totalRecords: 2,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('FDA imports reject missing or mismatched full-snapshot counts', () => {
  assert.doesNotThrow(() => assertFullOpenFdaSnapshot(2, 2));
  assert.throws(() => assertFullOpenFdaSnapshot(2, 1), /not a verifiable full snapshot/);
  assert.throws(() => assertFullOpenFdaSnapshot(null, 2), /not a verifiable full snapshot/);
});

test('CIR parent provenance selects an actual source row and retains duplicate and paired rows', () => {
  const record = mergeCirAnnotationFiles(
    {
      Annotations: {
        Annotation: [
          { ANID: 77, SourceName: CIR_SOURCE_NAME, SourceID: 1, Name: 'Example', Data: { Section: 'Cosmetics' } },
          { ANID: 77, SourceName: CIR_SOURCE_NAME, SourceID: 1, Name: 'Example', Data: { Section: 'Cosmetics' } },
        ],
      },
    },
    {
      Annotations: {
        Annotation: [{ ANID: 77, SourceName: CIR_SOURCE_NAME, SourceID: 1, Name: 'Example', Data: { Section: 'Uses' } }],
      },
    },
  ).records[0];
  const provenance = resolveCirSourceProvenance(
    record,
    [
      { fileId: 'cosmetics-file', jobId: 'job-1', heading: 'Cosmetics' },
      { fileId: 'uses-file', jobId: 'job-1', heading: 'Uses' },
    ],
    'job-1',
  );

  assert.equal(provenance.source_file_id, 'cosmetics-file');
  assert.equal(provenance.source_row_number, 1);
  assert.deepEqual(provenance.source_file_rows, [
    { source_file_id: 'cosmetics-file', source_row_number: 1, section_heading: 'Cosmetics' },
    { source_file_id: 'cosmetics-file', source_row_number: 2, section_heading: 'Cosmetics' },
    { source_file_id: 'uses-file', source_row_number: 1, section_heading: 'Uses' },
  ]);
});

test('CIR-only Uses annotations use the Uses file as parent provenance', () => {
  const record = mergeCirAnnotationFiles(
    { Annotations: { Annotation: [] } },
    { Annotations: { Annotation: [{ ANID: 91, SourceName: CIR_SOURCE_NAME, SourceID: 2, Name: 'Uses only', Data: {} }] } },
  ).records[0];
  const provenance = resolveCirSourceProvenance(
    record,
    [{ fileId: 'uses-file', jobId: 'job-2', heading: 'Uses' }],
    'job-2',
  );

  assert.equal(provenance.source_file_id, 'uses-file');
  assert.equal(provenance.source_row_number, 1);
});

test('CIR provenance rejects source files from another import job', () => {
  const record = mergeCirAnnotationFiles(
    {
      Annotations: {
        Annotation: [{ ANID: 92, SourceName: CIR_SOURCE_NAME, SourceID: 2, Name: 'Example', Data: {} }],
      },
    },
    { Annotations: { Annotation: [] } },
  ).records[0];

  assert.throws(
    () =>
      resolveCirSourceProvenance(
        record,
        [{ fileId: 'foreign-file', jobId: 'another-job', heading: 'Cosmetics' }],
        'job-3',
      ),
    /does not belong to the import job/,
  );
});

test('FDA SRS job creation is rejected by the prototype service allowlist', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-srs-reject-'));
  try {
    const adminClient = {
      rpc: async () => {
        throw new Error('RPC must not be called');
      },
    } as unknown as SupabaseClient;
    await assert.rejects(
      () => createDatasetImportJob(
        adminClient,
        'f107f5af-e322-4e2d-97b8-2b186e56ba9c',
        directory,
        'fda_srs',
      ),
      /Unsupported dataset code/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('job creation sends only allowlisted source file metadata to the backend RPC', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-job-'));
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  try {
    const fileName = 'other-unii-0001-of-0001.json';
    await writeFile(path.join(directory, fileName), '{"meta":{},"results":[]}');
    const adminClient = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return { data: 'c48054e6-3017-4e16-9c44-030132083202', error: null };
      },
    } as unknown as SupabaseClient;

    const jobId = await createDatasetImportJob(
      adminClient,
      'f107f5af-e322-4e2d-97b8-2b186e56ba9c',
      directory,
      'fda_unii',
    );
    assert.equal(jobId, 'c48054e6-3017-4e16-9c44-030132083202');
    assert.equal(calls[0].name, 'create_ingredient_dataset_import_job');
    assert.equal(calls[0].args.p_dataset_code, 'fda_unii');
    assert.equal(calls[0].args.p_created_by, 'f107f5af-e322-4e2d-97b8-2b186e56ba9c');
    assert.deepEqual(calls[0].args.p_files, [
      {
        file_name: fileName,
        relative_path: fileName,
        byte_length: Buffer.byteLength('{"meta":{},"results":[]}'),
        source_url: 'https://open.fda.gov/apis/other/unii/',
      },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('paired CIR batch persistence keeps its source-row provenance on the shared RPC', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const adminClient = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { data: {}, error: null };
    },
  } as unknown as SupabaseClient;
  const record = {
    anid: '77',
    source_id: '1',
    annotation_name: 'Example',
    cosmetics_section: { ANID: 77 },
    uses_section: { ANID: 77 },
    source_file_id: 'cosmetics-file',
    source_row_number: 1,
    source_file_rows: [
      { source_file_id: 'cosmetics-file', source_row_number: 1, section_heading: 'Cosmetics' },
      { source_file_id: 'uses-file', source_row_number: 3, section_heading: 'Uses' },
    ],
  };

  await persistDatasetImportBatch(
    adminClient,
    'job-1',
    'cosmetics-file',
    'pubchem_cir',
    [record],
    [],
    { file_index: 1, record_number: 1 },
    'care-worker-test',
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'persist_ingredient_dataset_import_batch');
  assert.equal(calls[0].args.p_dataset_code, 'pubchem_cir');
  assert.deepEqual(calls[0].args.p_records, [record]);
});

test('transient batch failures retry with the same idempotency key', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const adminClient = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (calls.length === 1) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }),
        });
      }
      return { data: {}, error: null };
    },
  } as unknown as SupabaseClient;

  await persistDatasetImportBatch(
    adminClient,
    'c48054e6-3017-4e16-9c44-030132083202',
    'f107f5af-e322-4e2d-97b8-2b186e56ba9c',
    'fda_unii',
    [{ unii: 'ABC1234567', substance_name: 'Example' }],
    [],
    { file_index: 0, record_number: 1 },
    'care-worker-test',
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, 'persist_ingredient_dataset_import_batch');
  assert.equal(calls[0].args.p_batch_id, calls[1].args.p_batch_id);
  assert.equal(calls[0].args.p_payload_sha256, calls[1].args.p_payload_sha256);
});

test('batch payload hashes are deterministic and change when batch content changes', () => {
  const initialHash = datasetImportBatchPayloadHash(
    'job-1',
    'file-1',
    'fda_unii',
    [{ unii: 'ABC1234567', substance_name: 'Example' }],
    [],
    { file_index: 0, record_number: 1 },
  );
  const retryHash = datasetImportBatchPayloadHash(
    'job-1',
    'file-1',
    'fda_unii',
    [{ unii: 'ABC1234567', substance_name: 'Example' }],
    [],
    { file_index: 0, record_number: 1 },
  );
  const reorderedHash = datasetImportBatchPayloadHash(
    'job-1',
    'file-1',
    'fda_unii',
    [{ substance_name: 'Example', unii: 'ABC1234567' }],
    [],
    { record_number: 1, file_index: 0 },
  );
  const changedHash = datasetImportBatchPayloadHash(
    'job-1',
    'file-1',
    'fda_unii',
    [{ unii: 'ABC1234567', substance_name: 'Different payload' }],
    [],
    { file_index: 0, record_number: 1 },
  );

  assert.equal(initialHash.length, 64);
  assert.equal(initialHash, retryHash);
  assert.equal(initialHash, reorderedHash);
  assert.notEqual(initialHash, changedHash);
});
