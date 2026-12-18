import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CIR_COLLECTION_VERSION_PREFIX,
  inspectCirPageCollection,
  type CirPageFileRow,
} from '../services/cirPageCollection.js';
import { CIR_SOURCE_NAME } from '../services/datasetImportParser.js';
import {
  listDatasetImportOptions,
  processCirFiles,
  type DatasetImportFile,
  type DatasetImportJob,
} from '../services/datasetImportService.js';

const expectedPages = 7;
const endpointTemplate =
  'https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/annotations/heading/{heading}/JSON?heading_type=Compound&page={page}&source=Cosmetic%20Ingredient%20Review%20(CIR)';
const sourceFilterStatus = 'experimentally_observed_not_documented_contract';

interface FixtureOptions {
  wrongResponsePage?: number;
  wrongTotalPages?: number;
  nonCirPage?: number;
  missingSourceNamePage?: number;
  missingAnidPage?: number;
  invalidAnidPage?: number;
  duplicateAnidPage?: number;
}

async function writeCollection(
  root: string,
  options: FixtureOptions = {},
): Promise<{ files: CirPageFileRow[]; manifestHash: string }> {
  const collectionDirectory = path.join(root, 'pubchem-cir-fresh');
  const categories: Record<string, unknown> = {};
  const files: CirPageFileRow[] = [];

  for (const heading of ['Cosmetics', 'Uses'] as const) {
    const categoryKey = heading.toLowerCase();
    const categoryDirectory = path.join(collectionDirectory, categoryKey);
    await mkdir(categoryDirectory, { recursive: true });
    const pages: Array<Record<string, unknown>> = [];
    for (let page = 1; page <= expectedPages; page += 1) {
      const anid = options.duplicateAnidPage === page ? 1001 : 1000 + page;
      const annotation = {
        ...(options.missingAnidPage === page
          ? {}
          : { ANID: options.invalidAnidPage === page ? 'invalid' : anid }),
        ...(options.missingSourceNamePage === page
          ? {}
          : {
            SourceName:
              options.nonCirPage === page ? 'Unexpected source' : CIR_SOURCE_NAME,
          }),
        SourceID: 1,
        Name: `Synthetic ${heading} ${page}`,
        Data: { Section: heading, OriginalField: `value-${page}` },
      };
      const response = {
        Annotations: {
          Page: options.wrongResponsePage === page ? page - 1 : page,
          TotalPages: options.wrongTotalPages === page ? expectedPages + 1 : expectedPages,
          TOCHeading: heading,
          Annotation: [annotation],
        },
      };
      const body = Buffer.from(JSON.stringify(response));
      const fileName = `${categoryKey}/page-${page}.json`;
      const absolutePath = path.join(collectionDirectory, fileName);
      await writeFile(absolutePath, body);
      const sha256 = createHash('sha256').update(body).digest('hex');
      const requestUrl =
        `https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/annotations/heading/${heading}/JSON?heading_type=Compound&page=${page}&source=Cosmetic%20Ingredient%20Review%20(CIR)`;
      pages.push({
        page,
        totalPages: expectedPages,
        requestUrl,
        httpStatus: 200,
        contentType: 'application/json; charset=utf-8',
        retrievedAtUtc: '2026-12-17T14:10:21.966Z',
        responseBytes: body.length,
        annotationCount: 1,
        sourceNameCounts: { [CIR_SOURCE_NAME]: 1 },
        validationStatus: 'passed',
        sha256,
        file: `${categoryKey}\\page-${page}.json`,
      });
      files.push({
        id: `${categoryKey}-${page}`,
        job_id: 'synthetic-job',
        file_name: fileName,
        relative_path: path.join('pubchem-cir-fresh', fileName),
        byte_length: body.length,
        source_url: requestUrl,
        sha256,
      });
    }

    categories[categoryKey] = {
      heading,
      status: 'retrieval_complete',
      reportedTotalPages: expectedPages,
      pages,
      validationSummary: {
        heading,
        status: 'retrieval_complete',
        retrievalComplete: true,
        expectedPages,
        pagesRetrieved: expectedPages,
        totalAnnotations: expectedPages,
        uniqueANIDCount: options.duplicateAnidPage === undefined ? expectedPages : expectedPages - 1,
        duplicateANIDCount: options.duplicateAnidPage === undefined ? 0 : 1,
        nonCIRAnnotationCount: options.nonCirPage === undefined ? 0 : 1,
        allANIDsValid: true,
        metadataConsistent: true,
        hashVerificationPassed: true,
      },
    };
  }

  const manifest = {
    schemaVersion: 1,
    sourceName: CIR_SOURCE_NAME,
    sourceFilterStatus,
    endpointTemplate,
    expectedPages,
    status: 'retrieval_complete',
    categories,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
  await writeFile(path.join(collectionDirectory, 'manifest.json'), manifestBytes);
  return {
    files,
    manifestHash: createHash('sha256').update(manifestBytes).digest('hex'),
  };
}

test('validates seven-page Cosmetics and Uses collections and retains page metadata and provenance', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
  try {
    const fixture = await writeCollection(root);
    const inspection = await inspectCirPageCollection(
      root,
      'pubchem-cir-fresh',
      {
        includeRecords: true,
        expectedManifestSha256: fixture.manifestHash,
        sourceFiles: fixture.files,
      },
    );

    assert.equal(inspection.files.length, 14);
    assert.equal(inspection.totalAnnotations, 14);
    assert.equal(inspection.uniqueANIDCount, 7);
    assert.equal(inspection.records?.length, 14);
    const firstRecord = inspection.records?.[0];
    assert.equal(firstRecord?.provenance.heading, 'Cosmetics');
    assert.equal(firstRecord?.provenance.pageNumber, 1);
    assert.equal(firstRecord?.provenance.requestParameters.source, CIR_SOURCE_NAME);
    assert.equal(firstRecord?.provenance.pageMetadata.TOCHeading, 'Cosmetics');
    assert.equal(firstRecord?.annotation.Data && (firstRecord.annotation.Data as { OriginalField: string }).OriginalField, 'value-1');
    assert.equal(
      `${CIR_COLLECTION_VERSION_PREFIX}${inspection.manifestSha256}`,
      `${CIR_COLLECTION_VERSION_PREFIX}${fixture.manifestHash}`,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('catalog recognizes a complete page collection and pins its manifest version', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
  try {
    const fixture = await writeCollection(root);
    const datasets = await listDatasetImportOptions(root);
    const cir = datasets.find((dataset) => dataset.code === 'pubchem_cir');

    assert.equal(cir?.ready, true);
    assert.equal(cir?.format, 'page_collection');
    assert.equal(cir?.files.length, expectedPages * 2);
    assert.equal(
      cir?.datasetVersion,
      `${CIR_COLLECTION_VERSION_PREFIX}${fixture.manifestHash}`,
    );
    assert.match(cir?.note ?? '', /not a documented API guarantee/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('catalog discovers structured UNII and all fresh CIR pages together', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-structured-dataset-catalog-'));
  try {
    const uniiDirectory = path.join(root, 'fda-unii');
    await mkdir(uniiDirectory);
    await writeFile(
      path.join(uniiDirectory, 'other-unii-0001-of-0001.json'),
      '{"meta":{},"results":[]}',
    );
    await writeCollection(root);

    const datasets = await listDatasetImportOptions(root);
    const unii = datasets.find((dataset) => dataset.code === 'fda_unii');
    const cir = datasets.find((dataset) => dataset.code === 'pubchem_cir');

    assert.equal(unii?.ready, true);
    assert.equal(
      unii?.files[0].relativePath,
      path.join('fda-unii', 'other-unii-0001-of-0001.json'),
    );
    assert.equal(cir?.ready, true);
    assert.equal(cir?.format, 'page_collection');
    assert.equal(cir?.files.length, 14);
    assert.equal(cir?.files.filter((file) => file.relativePath.includes(`${path.sep}cosmetics${path.sep}`)).length, 7);
    assert.equal(cir?.files.filter((file) => file.relativePath.includes(`${path.sep}uses${path.sep}`)).length, 7);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('catalog prefers a valid fresh CIR collection and reports ignored legacy files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-fresh-and-legacy-'));
  const legacyFiles = [
    'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Cosmetics-Compound.json',
    'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Uses-Compound.json',
  ];
  try {
    await writeCollection(root);
    for (const fileName of legacyFiles) {
      await writeFile(
        path.join(root, fileName),
        '{"Annotations":{"Annotation":[]}}',
      );
    }

    const datasets = await listDatasetImportOptions(root);
    const cir = datasets.find((dataset) => dataset.code === 'pubchem_cir');

    assert.equal(cir?.ready, true);
    assert.equal(cir?.format, 'page_collection');
    assert.equal(cir?.files.length, 14);
    assert.match(cir?.note ?? '', /Legacy CIR inputs also found/);
    assert.match(cir?.note ?? '', /ignored/);
    assert.equal(cir?.files.some((file) => legacyFiles.includes(file.fileName)), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('catalog rejects page files without a manifest instead of falling back to legacy files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
  try {
    const categoryDirectory = path.join(root, 'pubchem-cir-fresh', 'cosmetics');
    await mkdir(categoryDirectory, { recursive: true });
    await writeFile(path.join(categoryDirectory, 'page-1.json'), '{}');
    await writeFile(
      path.join(root, 'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Cosmetics-Compound.json'),
      '{"Annotations":{"Annotation":[]}}',
    );
    await writeFile(
      path.join(root, 'PubChemAnnotations_Cosmetic-Ingredient-Review-CIR_Uses-Compound.json'),
      '{"Annotations":{"Annotation":[]}}',
    );
    const datasets = await listDatasetImportOptions(root);
    const cir = datasets.find((dataset) => dataset.code === 'pubchem_cir');

    assert.equal(cir?.ready, false);
    assert.match(cir?.note ?? '', /present without a manifest/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects manifest paths that traverse outside the CIR collection', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-manifest-traversal-'));
  try {
    await writeCollection(root);
    const manifestPath = path.join(root, 'pubchem-cir-fresh', 'manifest.json');
    const manifest = JSON.parse((await readFile(manifestPath)).toString('utf8')) as {
      categories: {
        cosmetics: { pages: Array<Record<string, unknown>> };
      };
    };
    manifest.categories.cosmetics.pages[0].file = '../outside/page-1.json';
    await writeFile(manifestPath, JSON.stringify(manifest));

    await assert.rejects(
      inspectCirPageCollection(root, 'pubchem-cir-fresh'),
      /manifest file path is invalid/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects CIR page directories that resolve through a symlink outside the import root', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-page-escape-'));
  const outsideRoot = await mkdtemp(path.join(tmpdir(), 'care-cir-outside-'));
  try {
    await writeCollection(root);
    const collectionPath = path.join(root, 'pubchem-cir-fresh');
    const sourceCategoryPath = path.join(collectionPath, 'cosmetics');
    const outsideCategoryPath = path.join(outsideRoot, 'cosmetics');
    await rm(sourceCategoryPath, { recursive: true, force: true });
    await writeCollection(outsideRoot);
    await rm(outsideCategoryPath, { recursive: true, force: true });
    await symlink(
      path.join(outsideRoot, 'pubchem-cir-fresh', 'cosmetics'),
      sourceCategoryPath,
      'junction',
    );

    await assert.rejects(
      inspectCirPageCollection(root, 'pubchem-cir-fresh'),
      /outside the configured dataset directory/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outsideRoot, { recursive: true, force: true });
  }
});

test('catalog rejects multiple fresh CIR manifests as an ambiguous source setup', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-multiple-manifests-'));
  try {
    await writeCollection(root);
    await writeFile(
      path.join(root, 'manifest.json'),
      await readFile(path.join(root, 'pubchem-cir-fresh', 'manifest.json')),
    );

    const datasets = await listDatasetImportOptions(root);
    const cir = datasets.find((dataset) => dataset.code === 'pubchem_cir');

    assert.equal(cir?.ready, false);
    assert.match(cir?.note ?? '', /Multiple CIR page collection manifests/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('failed page batches resume from the checkpoint and persist separate heading provenance', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
  try {
    const fixture = await writeCollection(root);
    const files: DatasetImportFile[] = fixture.files.map((file) => ({
      ...file,
      id: file.id ?? '',
      job_id: file.job_id ?? '',
      sha256: file.sha256 ?? null,
    }));
    const job: DatasetImportJob = {
      id: 'synthetic-job',
      dataset_code: 'pubchem_cir',
      dataset_version: `${CIR_COLLECTION_VERSION_PREFIX}${fixture.manifestHash}`,
      worker_id: 'synthetic-worker',
      status: 'processing',
      checkpoint: {},
      failed_records: 0,
    };
    const fileById = new Map(files.map((file) => [file.id, file]));
    const savedBatches: Array<Array<Record<string, unknown>>> = [];
    const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
    let failSecondBatch = true;
    let batchCalls = 0;
    const adminClient = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        assert.equal(name, 'persist_ingredient_dataset_import_batch');
        batchCalls += 1;
        if (failSecondBatch && batchCalls === 2) {
          throw new Error('synthetic batch interruption');
        }
        savedBatches.push(args.p_records as Array<Record<string, unknown>>);
        job.checkpoint = args.p_checkpoint as Record<string, unknown>;
        return { data: {}, error: null };
      },
      from: (table: string) => {
        let selected = '';
        let sourceFileId = '';
        const query = {
          select(columns: string) {
            selected = columns;
            return this;
          },
          update(values: Record<string, unknown>) {
            updates.push({ table, values });
            return this;
          },
          eq(column: string, value: string) {
            if (column === 'id') sourceFileId = value;
            return this;
          },
          maybeSingle: async () => ({
            data:
              table === 'ingredient_dataset_import_files' &&
              selected === 'sha256'
                ? { sha256: fileById.get(sourceFileId)?.sha256 }
                : null,
            error: null,
          }),
          then(
            resolve: (value: { data: null; error: null }) => unknown,
            reject: (reason: unknown) => unknown,
          ) {
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          },
        };
        return query;
      },
    } as unknown as SupabaseClient;

    await assert.rejects(
      processCirFiles(adminClient, root, job, files),
      /Dataset import operation failed/,
    );
    assert.equal(job.checkpoint.record_number, 1);
    failSecondBatch = false;
    await processCirFiles(adminClient, root, job, files);

    const persistedRecords = savedBatches.flat();
    assert.equal(persistedRecords.length, expectedPages);
    assert.equal(new Set(persistedRecords.map((record) => record.anid)).size, expectedPages);
    const paired = persistedRecords.find((record) => record.anid === '1001');
    assert.ok(paired);
    const sourceFileRows = paired.source_file_rows as Array<Record<string, unknown>>;
    assert.deepEqual(
      sourceFileRows.map((row) => row.section_heading),
      ['Cosmetics', 'Uses'],
    );
    assert.deepEqual(
      sourceFileRows.map((row) => row.page_number),
      [1, 1],
    );
    const evidence = paired.original_records as Array<{
      annotation: Record<string, unknown>;
      provenance: Record<string, unknown>;
    }>;
    assert.equal(evidence.length, 2);
    assert.equal(evidence[0].annotation.SourceName, CIR_SOURCE_NAME);
    assert.equal(evidence[0].provenance.heading, 'Cosmetics');
    assert.equal(evidence[0].provenance.page_number, 1);
    assert.equal(evidence[0].provenance.response_sha256, files[0].sha256);
    assert.equal(job.checkpoint.record_number, expectedPages);
    assert.equal(
      updates.filter((update) => update.table === 'ingredient_dataset_import_files').length,
      expectedPages * 2,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects missing pages and mismatched manifest hashes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
  try {
    const fixture = await writeCollection(root);
    await rm(path.join(root, 'pubchem-cir-fresh', 'uses', 'page-7.json'));
    await assert.rejects(
      inspectCirPageCollection(root, 'pubchem-cir-fresh'),
      /missing, duplicated, or unexpected/,
    );
    await assert.rejects(
      inspectCirPageCollection(root, 'pubchem-cir-fresh', {
        expectedManifestSha256: '0'.repeat(64),
      }),
      /manifest checksum/,
    );
    await assert.rejects(
      inspectCirPageCollection(root, 'pubchem-cir-fresh', {
        expectedManifestSha256: '',
      }),
      /manifest checksum/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  const duplicateRoot = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
  try {
    await writeCollection(duplicateRoot);
    await writeFile(
      path.join(duplicateRoot, 'pubchem-cir-fresh', 'cosmetics', 'page-8.json'),
      '{}',
    );
    await assert.rejects(
      inspectCirPageCollection(duplicateRoot, 'pubchem-cir-fresh'),
      /missing, duplicated, or unexpected/,
    );
  } finally {
    await rm(duplicateRoot, { recursive: true, force: true });
  }
});

test('rejects incorrect page metadata, non-CIR annotations, duplicate ANIDs, and changed hashes', async () => {
  for (const [options, expectedError] of [
    [{ wrongResponsePage: 3 }, /response metadata is inconsistent/],
    [{ wrongTotalPages: 4 }, /response metadata is inconsistent/],
    [{ nonCirPage: 2 }, /not attributed to CIR/],
    [{ missingSourceNamePage: 2 }, /not attributed to CIR/],
    [{ missingAnidPage: 3 }, /invalid ANID/],
    [{ invalidAnidPage: 3 }, /invalid ANID/],
    [{ duplicateAnidPage: 2 }, /duplicate ANID/],
  ] as const) {
    const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
    try {
      await writeCollection(root, options);
      await assert.rejects(
        inspectCirPageCollection(root, 'pubchem-cir-fresh'),
        expectedError,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
  try {
    await writeCollection(root);
    const pagePath = path.join(root, 'pubchem-cir-fresh', 'cosmetics', 'page-1.json');
    const response = JSON.parse((await readFile(pagePath)).toString('utf8')) as {
      Annotations: { Annotation: Array<Record<string, unknown>> };
    };
    response.Annotations.Annotation[0].Data = {
      Section: 'Cosmetics',
      OriginalField: 'changed',
    };
    await writeFile(pagePath, JSON.stringify(response));
    await assert.rejects(
      inspectCirPageCollection(root, 'pubchem-cir-fresh'),
      /SHA-256 does not match/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('enforces the per-page input limit from manifest metadata', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-'));
  try {
    await writeCollection(root);
    const manifestPath = path.join(root, 'pubchem-cir-fresh', 'manifest.json');
    const manifest = JSON.parse((await readFile(manifestPath)).toString('utf8')) as {
      categories: {
        cosmetics: { pages: Array<Record<string, unknown>> };
      };
    };
    manifest.categories.cosmetics.pages[0].responseBytes = 16 * 1024 * 1024 + 1;
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(
      inspectCirPageCollection(root, 'pubchem-cir-fresh'),
      /response size or annotation count is invalid/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('enforces the aggregate CIR collection size limit', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'care-cir-collection-size-limit-'));
  try {
    await writeCollection(root);
    const manifestPath = path.join(root, 'pubchem-cir-fresh', 'manifest.json');
    const manifest = JSON.parse((await readFile(manifestPath)).toString('utf8')) as {
      categories: {
        cosmetics: { pages: Array<Record<string, unknown>> };
      };
    };
    for (const page of manifest.categories.cosmetics.pages.slice(0, 5)) {
      page.responseBytes = 16 * 1024 * 1024;
    }
    await writeFile(manifestPath, JSON.stringify(manifest));

    await assert.rejects(
      inspectCirPageCollection(root, 'pubchem-cir-fresh'),
      /aggregate size limit/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
