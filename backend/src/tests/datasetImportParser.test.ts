import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  CIR_SOURCE_NAME,
  mergeCirAnnotationFiles,
  mergeCirAnnotationRecords,
  streamJsonArrayFile,
} from '../services/datasetImportParser.js';

test('streams result records, quarantines a malformed object, and hashes the source file', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-parser-'));
  const filePath = path.join(directory, 'records.json');
  const content = Buffer.from(
    '{"meta":{"note":"results is not the root array"},"results":[{"name":"Glycerin"},{broken},{"name":"Niacinamide"}]}',
  );
  await writeFile(filePath, content);
  const records: Record<string, unknown>[] = [];
  const errors: Array<{ rowNumber: number; code: string }> = [];
  try {
    const summary = await streamJsonArrayFile(filePath, {
      arrayKey: 'results',
      onRecord: (record) => { records.push(record); },
      onRecordError: (error) => { errors.push(error); },
    });
    assert.deepEqual(records, [{ name: 'Glycerin' }, { name: 'Niacinamide' }]);
    assert.deepEqual(errors, [{ rowNumber: 2, code: 'MALFORMED_RECORD' }]);
    assert.equal(summary.recordCount, 3);
    assert.equal(summary.sha256.length, 64);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('streams a gzip-compressed JSON result array', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-parser-'));
  const filePath = path.join(directory, 'records.json.gz');
  await writeFile(filePath, gzipSync('{"results":[{"unii":"ABC1234567"}]}'));
  const records: Record<string, unknown>[] = [];
  try {
    const summary = await streamJsonArrayFile(filePath, {
      arrayKey: 'results',
      onRecord: (record) => { records.push(record); },
      onRecordError: () => assert.fail('No record error expected'),
    });
    assert.deepEqual(records, [{ unii: 'ABC1234567' }]);
    assert.equal(summary.recordCount, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('accepts a UTF-8 BOM and propagates persistence callback failures', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-parser-'));
  const filePath = path.join(directory, 'records.json');
  await writeFile(filePath, '\uFEFF{"results":[{"unii":"ABC1234567"}]}');
  try {
    await assert.rejects(
      streamJsonArrayFile(filePath, {
        arrayKey: 'results',
        onRecord: () => {
          throw new Error('batch persistence failed');
        },
        onRecordError: () => assert.fail('Persistence errors must not be quarantined as bad input.'),
      }),
      /batch persistence failed/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects incomplete top-level JSON after streaming the results array', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-parser-'));
  const filePath = path.join(directory, 'records.json');
  await writeFile(filePath, '{"results":[{"unii":"ABC1234567"}]');
  try {
    await assert.rejects(
      streamJsonArrayFile(filePath, {
        arrayKey: 'results',
        onRecord: () => undefined,
        onRecordError: () => assert.fail('No record error expected'),
      }),
      /rootClosed=false/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects an unclosed array in the remainder of the source document', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-parser-'));
  const filePath = path.join(directory, 'records.json');
  await writeFile(filePath, '{"results":[],"other":[1}');
  try {
    await assert.rejects(
      streamJsonArrayFile(filePath, {
        arrayKey: 'results',
        onRecord: () => undefined,
        onRecordError: () => assert.fail('No record error expected'),
      }),
      /squareDepth=1/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('bounds individual records and continues at the next balanced object', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'care-dataset-parser-'));
  const filePath = path.join(directory, 'records.json');
  await writeFile(filePath, '{"results":[{"long":"012345678901234567890"},{"x":1}]}');
  const records: Record<string, unknown>[] = [];
  const errors: Array<{ rowNumber: number; code: string }> = [];
  try {
    await streamJsonArrayFile(filePath, {
      arrayKey: 'results',
      maxRecordBytes: 16,
      onRecord: (record) => { records.push(record); },
      onRecordError: (error) => { errors.push(error); },
    });
    assert.deepEqual(records, [{ x: 1 }]);
    assert.deepEqual(errors, [{ rowNumber: 1, code: 'RECORD_TOO_LARGE' }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('merges CIR views by exact ANID and preserves their distinct sections and links', () => {
  const base = {
    SourceName: CIR_SOURCE_NAME,
    SourceID: 1,
    Name: 'Example ingredient',
    LinkedRecords: { CID: [936, 4678], RefChemID: ['r-1', 'r-2'] },
    Data: { Information: [{ String: { String: 'Source-attributed text' } }] },
  };
  const result = mergeCirAnnotationFiles(
    { Annotations: { Annotation: [{ ...base, ANID: 77, Data: { ...base.Data, TOCHeading: 'Cosmetics' } }] } },
    { Annotations: { Annotation: [{ ...base, ANID: 77, Data: { ...base.Data, TOCHeading: 'Uses' } }] } },
  );

  assert.equal(result.records.length, 1);
  assert.deepEqual(result.records[0].linkedCids, [936, 4678]);
  assert.deepEqual(result.records[0].refChemIds, ['r-1', 'r-2']);
  assert.equal(result.records[0].sections.cosmetics?.Data && (result.records[0].sections.cosmetics?.Data as { TOCHeading: string }).TOCHeading, 'Cosmetics');
  assert.equal(result.records[0].sections.uses?.Data && (result.records[0].sections.uses?.Data as { TOCHeading: string }).TOCHeading, 'Uses');
  assert.equal(result.records[0].conflict, false);
  assert.deepEqual(result.records[0].sourceRows, [
    { heading: 'Cosmetics', rowNumber: 1 },
    { heading: 'Uses', rowNumber: 1 },
  ]);
});

test('counts one CIR conflict per ANID and retains conflicting source rows', () => {
  const cosmetics = {
    Annotations: {
      Annotation: [
        { ANID: 77, SourceName: CIR_SOURCE_NAME, SourceID: 1, Name: 'First name', Data: { Value: 'A' } },
        { ANID: 77, SourceName: CIR_SOURCE_NAME, SourceID: 1, Name: 'Second name', Data: { Value: 'B' } },
      ],
    },
  };
  const uses = { Annotations: { Annotation: [] } };

  const result = mergeCirAnnotationFiles(cosmetics, uses);

  assert.equal(result.records.length, 1);
  assert.equal(result.conflictCount, 1);
  assert.equal(result.records[0].conflict, true);
  assert.deepEqual(result.records[0].sourceRows, [
    { heading: 'Cosmetics', rowNumber: 1 },
    { heading: 'Cosmetics', rowNumber: 2 },
  ]);
});

test('requires exact CIR source attribution and a valid ANID', () => {
  const good = {
    ANID: 77,
    SourceName: CIR_SOURCE_NAME,
    SourceID: 1,
    Name: 'Example ingredient',
  };
  assert.throws(
    () => mergeCirAnnotationFiles(
      { Annotations: { Annotation: [{ ...good, SourceName: 'Another source' }] } },
      { Annotations: { Annotation: [] } },
    ),
    /SourceName must be/,
  );
  assert.throws(
    () => mergeCirAnnotationFiles(
      { Annotations: { Annotation: [{ ...good, SourceName: undefined }] } },
      { Annotations: { Annotation: [] } },
    ),
    /SourceName must be/,
  );
  assert.throws(
    () => mergeCirAnnotationFiles(
      { Annotations: { Annotation: [{ ...good, ANID: undefined }] } },
      { Annotations: { Annotation: [] } },
    ),
    /invalid ANID/,
  );
});

test('pairs only by exact ANID, reports unmatched observations, and retains duplicate raw records', () => {
  const cosmeticsRecord = {
    ANID: 77,
    SourceName: CIR_SOURCE_NAME,
    SourceID: 1,
    Name: 'Example ingredient',
    Data: { Section: 'Cosmetics' },
  };
  const usesRecord = {
    ...cosmeticsRecord,
    Data: { Section: 'Uses' },
  };
  const result = mergeCirAnnotationRecords(
    [
      { record: cosmeticsRecord, provenance: { heading: 'Cosmetics', rowNumber: 1 } },
      { record: cosmeticsRecord, provenance: { heading: 'Cosmetics', rowNumber: 2 } },
      {
        record: { ...cosmeticsRecord, ANID: 78 },
        provenance: { heading: 'Cosmetics', rowNumber: 3 },
      },
    ],
    [
      { record: usesRecord, provenance: { heading: 'Uses', rowNumber: 1 } },
      {
        record: { ...usesRecord, ANID: 79 },
        provenance: { heading: 'Uses', rowNumber: 2 },
      },
    ],
  );

  assert.equal(result.records.length, 3);
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.unmatchedCosmeticsCount, 1);
  assert.equal(result.unmatchedUsesCount, 1);
  const paired = result.records.find((record) => record.anid === '77');
  assert.equal(paired?.originalRecords.length, 3);
  assert.deepEqual(paired?.sourceRows.map((row) => row.heading), [
    'Cosmetics',
    'Cosmetics',
    'Uses',
  ]);
});
